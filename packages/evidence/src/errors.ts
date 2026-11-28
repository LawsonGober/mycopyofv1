// Errors, traced backwards. Two different things fail in an agent session, and they're kept apart:
//   • Project errors: your project doesn't work. A test or build fails, your own code crashes when run, or you
//     report a bug. These are traced back below.
//   • Agent missteps: the agent's own work fails. An edit doesn't apply, an ad-hoc script has a typo, a tool call
//     errors, git refuses, the network is down. These don't break your project, but each one is a point where the
//     agent may not have done what it meant to, so Backtrack records whether it recovered.
// For every project error Backtrack asks the questions you'd ask when debugging:
//   1. When did it last work? The last passing run of the same check, or the last passing check of any kind.
//   2. What changed since? Every file version between that point and the error: the suspect window.
//   3. Which change is most likely? Suspects ranked by evidence: named in the error, changed lines mention what
//      the error mentions, changed near the failure, never checked, left over from an abandoned approach.
//   4. What did the agent try, and what finally fixed it? Changes between repeated failures, and the changes
//      just before the first run that passed again.
// All of it is computed from the log (Derived). Nothing claims to know the cause; the ranking shows its reasons.
import type { FileHistory, Session, TraceEvent } from '@atv/model';
import { commandOf } from '@atv/ingest';
import { basename, firstSentence } from '@atv/ingest';
import type { DecisionTree } from './decisions.ts';
import { lineDiff } from './diff.ts';
import { checkTools } from './evidence.ts';
import { isDocPath, isTestPath } from './gist.ts';
import { displayPath, type Story } from './story.ts';

export type ErrorKind = 'check' | 'runtime' | 'reported';

export type MisstepKind = 'edit' | 'script' | 'command' | 'git' | 'tool' | 'environment';

export const MISSTEP: Record<MisstepKind, { label: string; help: string }> = {
  edit: { label: 'Edit didn’t apply', help: 'An edit tool call failed, usually because the text it meant to replace wasn’t there' },
  script: { label: 'Its own script failed', help: 'An inline script or one-liner the agent wrote errored' },
  command: { label: 'Command failed', help: 'A shell command the agent ran exited with an error' },
  git: { label: 'Git or GitHub refused', help: 'A git or gh command failed: a push, commit, checkout or pull request' },
  tool: { label: 'Tool call failed', help: 'A harness tool (browser, MCP, file tools) returned an error' },
  environment: { label: 'Environment', help: 'The machine got in the way: no network, a command not installed, a port in use, permissions' },
};

/** One failure in the agent's own work, with whether it got past it. Repeats of the same failure are grouped. */
export interface Misstep {
  id: string;
  kind: MisstepKind;
  what: string; // the command or file, short
  command?: string; // the whole command, for shell steps
  intent?: string; // what it said it was trying to do
  message: string;
  occurrences: Occurrence[];
  taskId?: string;
  recovered: { eventId: string; seq: number } | null; // the same kind of step succeeding afterwards
  blocking: boolean; // never recovered: the goal behind it may not have been met
}

export interface ErrorRef {
  path: string; // as written in the output
  line?: number;
}

export interface Occurrence {
  eventId: string;
  seq: number;
  ts: number | null;
}

export interface Reason {
  text: string;
  weight: number;
  certainty: 'Recorded' | 'Derived' | 'Inferred';
}

export interface Suspect {
  path: string;
  display: string;
  versions: number[]; // versions of this file inside the window
  eventIds: string[];
  added: number;
  removed: number;
  changedLines: string[]; // a sample of the lines the window added or removed
  matched: string[]; // terms from the error found in the change
  decisionIds: string[];
  score: number;
  reasons: Reason[];
  lastSeq: number;
}

export interface Attempt {
  afterEventId: string; // the failure it reacted to
  beforeEventId: string; // the next failure, or the pass
  seqFrom: number;
  seqTo: number;
  files: { path: string; display: string; added: number; removed: number; versions: number[] }[];
  decisionIds: string[];
  worked: boolean;
}

export interface ErrorThread {
  id: string;
  kind: ErrorKind;
  title: string; // what failed, in a few words
  signature: string;
  message: string; // the most telling line of the error
  excerpt: string[]; // a few lines around it
  refs: ErrorRef[]; // files and lines the error names
  terms: string[]; // identifiers and quoted names the error mentions
  occurrences: Occurrence[];
  taskId?: string;
  status: 'fixed' | 'open' | 'unknown';
  fixedAt?: Occurrence; // first passing run after the last failure
  lastGood: { eventId: string; seq: number; how: 'same' | 'other' } | null;
  windowFrom: number; // seq after which changes are suspects
  windowTo: number; // the first failure
  suspects: Suspect[];
  passedInWindow: string[]; // other checks that passed inside the window
  attempts: Attempt[]; // changes between failures, and the one that worked
  introduced?: { seq: number; path: string; eventId: string }; // the top suspect's last change, when the ranking is confident
}

export interface ErrorModel {
  threads: ErrorThread[]; // project errors
  byId: Map<string, ErrorThread>;
  ofEvent: Map<string, string>;
  missteps: Misstep[];
  misstepOf: Map<string, string>; // event id → misstep id
}

const ERR_LINE = /(\berror\b|Error\b|ERROR|\bFAIL(ED)?\b|\bfailed\b|Traceback|Exception|AssertionError|\bassert(ion)?\b|Expected|expected .* (to|but)|panic|undefined is not|cannot |Cannot |not found|ENOTFOUND|ECONNREFUSED|EADDRINUSE|TS\d{4}|✕|✗)/;
const ENVIRONMENT = /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|EADDRINUSE|ETIMEDOUT|command not found|not recognized as an internal|permission denied|EACCES|EPERM|No space left|network (is )?unreachable|could not resolve host|sandbox|rate.?limit|429 Too Many|SSL|certificate|offline mode/i;
const REPORT = /((doesn'?t|does not|isn'?t|won'?t|can'?t|cannot|not|no longer) (work|working|send|load|loading|connect|connecting|show|showing|start|starting|build|building|run|running|compile|save|saving|open|respond)|\bbroke\b|\bbroken\b|still (offline|failing|broken|not|giving|getting|shows?|showing|doesn|happening|there|the same)|didn'?t (fix|work|help)|\b(error|exception|crash(es|ed)?|502|500|404|failing|failed|regression|bug)\b|says offline|shows? as offline)/i;
const CONTINUES = /\b(still|again|didn'?t fix|that didn'?t|not fixed|same (error|issue|problem|thing)|keeps|anymore)\b/i;
const QUESTION_ONLY = /^(what|why|how|where|when|which|who|can you explain|do i|should i|is it|are any)\b[^.!]*\?\s*$/i;

/** The lines of an output that say what went wrong, and the files and names they point at. */
export function readError(out: string): { message: string; excerpt: string[]; refs: ErrorRef[]; terms: string[] } {
  const lines = String(out || '').split('\n').map((l) => l.replace(/\x1b\[[0-9;]*m/g, '').trimEnd());
  const hits = lines.map((l, i) => ({ l: l.trim(), i })).filter((x) => x.l && ERR_LINE.test(x.l) && !/^\s*at .*node_modules/.test(x.l) && x.l.length < 400);
  // the most specific line: a named error type or a compiler code beats a bare "FAIL"
  const best = hits.find((x) => /(\w+Error|Exception|error TS\d+|AssertionError|panic):/.test(x.l)) || hits.find((x) => /error/i.test(x.l)) || hits[0];
  const message = best ? best.l.replace(/^\(?eval\):\d+:\s*/, '').replace(/^\W+/, '').slice(0, 300) : (lines.find((l) => l.trim()) || '').trim().slice(0, 300);
  const excerpt = best ? lines.slice(Math.max(0, best.i - 2), best.i + 4).filter((l) => l.trim()).slice(0, 6) : hits.slice(0, 4).map((x) => x.l);
  const refs: ErrorRef[] = [];
  const seen = new Set<string>();
  const re = /((?:[\w@.-]+\/)*[\w@.-]+\.(?:tsx?|jsx?|mjs|cjs|py|go|rs|rb|java|kt|swift|cs|cpp|cc|c|h|hpp|cu|dart|vue|svelte|php))(?![\w-])(?:\((\d+),\d+\)|:(\d+)(?::\d+)?|", line (\d+))?/g;
  for (const l of [...hits.map((x) => x.l), ...lines.slice(0, 200)]) {
    for (const m of l.matchAll(re)) {
      if (/node_modules|site-packages|\/lib\/python|internal\//.test(m[1])) continue;
      if (/\.(h|c)$/.test(m[1]) && !m[1].includes('/') && /\d|-/.test(m[1])) continue; // hostnames like shard-00-01.h
      const k = m[1] + ':' + (m[2] || m[3] || m[4] || '');
      if (seen.has(k)) continue;
      seen.add(k);
      refs.push({ path: m[1], line: Number(m[2] || m[3] || m[4]) || undefined });
    }
  }
  const terms = new Set<string>();
  for (const x of hits.slice(0, 8)) {
    for (const m of x.l.matchAll(/['"`‘’“”]([A-Za-z_$][\w$.]{2,60})['"`‘’“”]/g)) terms.add(m[1]);
    for (const m of x.l.matchAll(/\b([a-z]+[A-Z]\w*|[A-Z][a-z]+[A-Z]\w*|[a-z]+_[a-z_]+\w*)\b/g)) if (m[1].length >= 4 && !/Error$|Exception$/.test(m[1])) terms.add(m[1]);
    for (const m of x.l.matchAll(/\b[a-z_]\w*\.([a-z_]\w{2,})\b/g)) if (!/^(py|js|ts|tsx|jsx|json|md|txt|html|css)$/.test(m[1])) terms.add(m[1]);
  }
  return { message, excerpt, refs: refs.slice(0, 12), terms: [...terms].slice(0, 12) };
}

const words = (t: string) =>
  [...new Set((t.toLowerCase().match(/[a-z][a-z0-9_]{3,}/g) || []).filter((w) => !REPORT_STOP.has(w)))];
const REPORT_STOP = new Set('none status file files json server backend frontend target section wrote looks look update updated working online version build code line lines value values data using output input result results this that with when what where there their they have does doesn work working still into from your just like about after before shows show says said thing things then than them been being also only some more even should would could being getting giving trying tried want need using used make made change changes changed version page time back know think will cant wont dont didn isnt also clearly there these those which while again same issue problem error errors broke broken happens happening right something everything anything able'.split(' '));

// Steps 1-2 of buildErrors: which failures are the project's (threads) and which are the agent's own missteps. Needs
// no decision tree, so the shell can count project errors cheaply (projectErrorCount) to decide whether Cause shows.
function detectErrors(s: Session, story: Story) {
  const ct = checkTools(s);
  const fileByPath = new Map(s.files.map((f) => [f.path, f]));
  const threads: ErrorThread[] = [];
  const bySig = new Map<string, ErrorThread>();
  const ofEvent = new Map<string, string>();
  let n = 0;

  const occ = (e: TraceEvent): Occurrence => ({ eventId: e.id, seq: e.seq, ts: e.ts });
  const sigOf = (e: TraceEvent) =>
    ct
      .cmd(e)
      .replace(/^Output of /, '')
      .replace(/^cd\s+\S+\s*&&\s*/, '')
      .replace(/\s*(2>&1|\|\s*(tail|head|tee|grep)\b.*)$/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);

  // 1. failures: project errors are traced; the agent's own missteps are recorded with whether it recovered
  const missteps: Misstep[] = [];
  const bySlip = new Map<string, Misstep>();
  const misstepOf = new Map<string, string>();
  const slip = (e: TraceEvent, kind: MisstepKind, what: string, message: string, command?: string) => {
    const tid = story.taskOfEvent.get(e.id);
    const key = `${tid}|${kind}|${what}|${message.replace(/\d+/g, '#').slice(0, 60)}`;
    let m = bySlip.get(key);
    if (!m) {
      const reason = e.reasonIds.map((id) => s.byId.get(id)).find((r) => r?.category === 'message');
      m = { id: `m${missteps.length + 1}`, kind, what, intent: e.purpose || (reason ? firstSentence(reason.text || '', 160) : undefined), message, command: command ? home(command) : undefined, occurrences: [], taskId: tid, recovered: null, blocking: false };
      bySlip.set(key, m);
      missteps.push(m);
    }
    m.occurrences.push(occ(e));
    misstepOf.set(e.id, m.id);
  };

  // a poll of a background task (Codex write_stdin, Claude BashOutput) reports for the command that started it
  const started = new Map<string, TraceEvent>();
  for (const e of s.events) {
    if (e.backgroundId && !e.waitsFor) started.set(e.backgroundId, e);
    if (e.category === 'prompt' || e.category === 'message' || e.category === 'thinking' || e.category === 'system') continue;
    const out = e.output || '';
    const origin = e.waitsFor ? started.get(e.waitsFor) : undefined;
    // an edit that didn't apply is the agent's own misstep, never a project error. A shell command that wrote a
    // file and then ran something is judged by what it ran.
    const cmd = commandOf(e.input) || (origin ? commandOf(origin.input) || '' : '');
    if (e.category === 'edit' && e.status === 'error' && (!cmd || /apply_?patch/i.test(cmd))) {
      const path = e.edits[0]?.path || e.touches[0]?.path || '';
      slip(e, 'edit', path ? home(displayPath(s, path)) : e.title, readError(out).message || 'The edit didn’t apply.');
      continue;
    }
    const isCheck = ct.isCheck(e);
    const failed = isCheck ? !ct.ok(e) : e.status === 'error';
    if (!failed) continue;
    const err = readError(out);
    const environment = ENVIRONMENT.test(out.slice(0, 4000)) || e.exitCode === 127;
    if (!isCheck) {
      if (e.category === 'explore' && !(out.trim() && ERR_LINE.test(out))) continue; // a search that found nothing
      if (/is not running|was not found in the/i.test(out)) continue; // polling a task that already ended
    }
    // project errors: a real check failing, or the project's own code crashing when run. A throwaway test the
    // agent wrote to a temp folder is its own probe, not one of your tests.
    const scratch = isCheck && /(^|[\s'"])(\/tmp|\/private\/tmp|\/var\/folders)\//.test(checkTitle(ct.cmd(e)));
    const runtime = !isCheck && !environment && runsProject(cmd, out, s);
    if ((isCheck && !environment && !scratch) || runtime) {
      const kind: ErrorKind = isCheck ? 'check' : 'runtime';
      const sig = kind === 'check' ? 'check:' + checkTitle(ct.cmd(e)) : 'runtime:' + err.message.replace(/\d+/g, '#').replace(/['"`][^'"`]*['"`]/g, '…').slice(0, 80);
      let t = bySig.get(sig);
      if (!t) {
        t = {
          id: `x${++n}`,
          kind,
          title: kind === 'check' ? checkTitle(ct.cmd(e)) : short(err.message),
          signature: sig,
          message: err.message,
          excerpt: err.excerpt,
          refs: err.refs,
          terms: err.terms,
          occurrences: [],
          taskId: story.taskOfEvent.get(e.id),
          status: 'unknown',
          lastGood: null,
          windowFrom: -1,
          windowTo: e.seq,
          suspects: [],
          passedInWindow: [],
          attempts: [],
        };
        bySig.set(sig, t);
        threads.push(t);
      }
      t.occurrences.push(occ(e));
      ofEvent.set(e.id, t.id);
      continue;
    }
    // everything else failed in the agent's own work
    const shell = !!cmd;
    const kind: MisstepKind = environment ? 'environment' : /^(git|gh)\b/.test(normCmd(cmd)) ? 'git' : !shell ? 'tool' : scratch || isScript(cmd) ? 'script' : 'command';
    const what = home(shell ? short(scratch ? checkTitle(ct.cmd(e)) : unwrapCmd(cmd), 80) : toolName(e));
    slip(e, kind, what, err.message || (e.exitCode != null ? `Exited with ${e.exitCode}` : 'It returned an error.'), cmd || undefined);
  }

  // 2. bugs you reported: a prompt after the agent changed code that says something is broken
  let lastReport: ErrorThread | null = null;
  let lastReportTask = -1;
  for (const task of story.tasks) {
    const p = task.prompt;
    const text = (p?.text || '').trim();
    const before = s.files.some((f) => f.versions.some((v) => v.kind !== 'baseline' && !v.sideEffect && v.seq < (p?.seq ?? -1)));
    const pasted = readError(text);
    const hasPaste = !!pasted.message && ERR_LINE.test(pasted.message) && text.split('\n').length > 3;
    const reported = !!p && before && (REPORT.test(text) || hasPaste) && !QUESTION_ONLY.test(text.split('\n')[0]);
    if (!reported) continue;
    const first = text.split('\n')[0].replace(/\s+/g, ' ');
    // a follow-up: "still offline", "that didn't fix it", pasted logs, or the same subject a few requests later
    if (lastReport && task.index - lastReportTask <= 4) {
      const shared = words(first).filter((w) => lastReport!.terms.includes(w)).length;
      const adjacent = task.index - lastReportTask === 1;
      if (CONTINUES.test(text) || (adjacent && (hasPaste || shared >= 1)) || shared >= 2) {
        lastReport.occurrences.push(occ(p!));
        ofEvent.set(p!.id, lastReport.id);
        for (const w of [...pasted.terms, ...words(first).slice(0, 6)]) if (!lastReport.terms.includes(w) && lastReport.terms.length < 24) lastReport.terms.push(w);
        if (!lastReport.excerpt.length && pasted.excerpt.length) lastReport.excerpt = pasted.excerpt;
        for (const r of pasted.refs) if (lastReport.refs.length < 12 && !lastReport.refs.some((x) => x.path === r.path && x.line === r.line)) lastReport.refs.push(r);
        lastReportTask = task.index;
        continue;
      }
    }
    const t: ErrorThread = {
      id: `x${++n}`,
      kind: 'reported',
      title: short(first, 90),
      signature: 'reported:' + p!.id,
      message: first.slice(0, 300),
      excerpt: pasted.excerpt.length && pasted.message !== first ? pasted.excerpt : [],
      refs: pasted.refs,
      terms: [...new Set([...pasted.terms, ...words(first).slice(0, 10)])],
      occurrences: [occ(p!)],
      taskId: task.id,
      status: 'unknown',
      lastGood: null,
      windowFrom: -1,
      windowTo: p!.seq,
      suspects: [],
      passedInWindow: [],
      attempts: [],
    };
    threads.push(t);
    ofEvent.set(p!.id, t.id);
    lastReport = t;
    lastReportTask = task.index;
  }

  return { ct, fileByPath, threads, ofEvent, missteps, misstepOf, occ, sigOf };
}

/** How many problems the Cause view traces: a check that failed, the project's own code crashing, a bug you reported. */
export function projectErrorCount(s: Session, story: Story): number {
  return detectErrors(s, story).threads.length;
}

export function buildErrors(s: Session, story: Story, tree: DecisionTree): ErrorModel {
  const { ct, fileByPath, threads, ofEvent, missteps, misstepOf, occ, sigOf } = detectErrors(s, story);

  // 3. trace each thread back
  const checks = s.events.filter((e) => ct.isCheck(e));
  const leftoverPaths = new Map<string, string>(); // path → abandoned decision title
  for (const d of tree.abandoned) for (const l of d.abandoned!.leftovers) if (l.status === 'kept' || l.status === 'partly') leftoverPaths.set(l.path, d.title);

  for (const t of threads) {
    t.occurrences.sort((a, b) => a.seq - b.seq);
    const first = t.occurrences[0];
    const last = t.occurrences[t.occurrences.length - 1];
    t.windowTo = first.seq;

    // fixed? the first passing run of the same check after the last failure
    if (t.kind === 'check') {
      const pass = checks.find((e) => e.seq > last.seq && ct.ok(e) && 'check:' + checkTitle(ct.cmd(e)) === t.signature);
      if (pass) {
        t.status = 'fixed';
        t.fixedAt = occ(pass);
      } else t.status = 'open';
    } else if (t.kind === 'reported') {
      t.status = 'unknown'; // only you can say whether it works now
    } else {
      // a crash is fixed when the same command runs cleanly again
      const again = s.events.find((e) => e.seq > last.seq && e.status === 'ok' && sigOf(e) && sigOf(e) === sigOf(s.byId.get(last.eventId)!));
      t.status = again ? 'fixed' : 'open';
      if (again) t.fixedAt = occ(again);
    }

    // last known good
    const prior = checks.filter((e) => e.seq < first.seq && ct.ok(e));
    const same = [...prior].reverse().find((e) => 'check:' + checkTitle(ct.cmd(e)) === t.signature);
    const other = prior[prior.length - 1];
    if (same) t.lastGood = { eventId: same.id, seq: same.seq, how: 'same' };
    else if (other && t.kind !== 'reported') t.lastGood = { eventId: other.id, seq: other.seq, how: 'other' };
    // only a pass of the same check proves it worked; otherwise look back to the start of the request
    const taskStart = story.tasks.find((x) => x.id === t.taskId)?.startSeq ?? 0;
    t.windowFrom = t.lastGood?.how === 'same' ? t.lastGood.seq : t.kind === 'reported' ? -1 : taskStart - 1;
    t.passedInWindow = checks.filter((e) => e.seq > t.windowFrom && e.seq < first.seq && ct.ok(e)).map((e) => e.id);

    t.suspects = rankSuspects(s, t, fileByPath, tree, leftoverPaths);
    const top = t.suspects[0];
    if (top && t.suspects.length && top.score >= 40 && (t.suspects.length === 1 || top.score >= (t.suspects[1]?.score ?? 0) + 15))
      t.introduced = { seq: top.lastSeq, path: top.path, eventId: top.eventIds[top.eventIds.length - 1] };

    // attempts: what changed between one failure and the next (or the pass)
    const stops = [...t.occurrences, ...(t.fixedAt ? [t.fixedAt] : [])];
    for (let i = 0; i < stops.length - 1; i++) {
      const a = stops[i];
      const b = stops[i + 1];
      const files = changedBetween(s, a.seq, b.seq);
      if (!files.length) continue;
      const decisionIds = [...new Set(files.flatMap((f) => f.eventIds.map((id) => tree.ofEvent.get(id)).filter(Boolean) as string[]))];
      t.attempts.push({ afterEventId: a.eventId, beforeEventId: b.eventId, seqFrom: a.seq, seqTo: b.seq, files: files.map(({ eventIds: _e, ...f }) => f), decisionIds, worked: !!t.fixedAt && b.eventId === t.fixedAt.eventId });
    }
  }

  // still failing first, then what you reported, then what got fixed
  const rank = (t: ErrorThread) => (t.status === 'open' ? 0 : t.kind === 'reported' ? 1 : 2);
  threads.sort((a, b) => rank(a) - rank(b) || b.occurrences.length - a.occurrences.length || a.windowTo - b.windowTo);

  // 4. did the agent get past each misstep? The same kind of step succeeding afterwards, in the same request
  for (const m of missteps) {
    const last = s.byId.get(m.occurrences[m.occurrences.length - 1].eventId)!;
    const lastCmd = commandOf(last.input) || '';
    const head = cmdHead(lastCmd);
    const editPath = m.kind === 'edit' ? (last.edits[0]?.path || last.touches[0]?.path) : undefined;
    const ok = s.events.find((e) => {
      if (e.seq <= last.seq || e.seq > last.seq + 60) return false;
      if (story.taskOfEvent.get(e.id) !== m.taskId) return false;
      if (e.status === 'error' || e.status === 'pending') return false;
      if (m.kind === 'edit') return e.versions.some((v) => v.path === editPath) || e.edits.some((x) => x.path === editPath);
      if (m.kind === 'tool') return e.tool === last.tool && e.status === 'ok';
      const c = commandOf(e.input) || '';
      if (!c || (ct.isCheck(e) ? !ct.ok(e) : e.status !== 'ok')) return false;
      if (cmdHead(c) === head) return true;
      return m.kind === 'script' && isScript(c);
    });
    m.recovered = ok ? { eventId: ok.id, seq: ok.seq } : null;
    m.blocking = !ok;
  }
  missteps.sort((a, b) => Number(b.blocking) - Number(a.blocking) || a.occurrences[0].seq - b.occurrences[0].seq);

  return { threads, byId: new Map(threads.map((t) => [t.id, t])), ofEvent, missteps, misstepOf };
}

const INLINE = /^\s*(cd\s+\S+\s*&&\s*)?(python3?\s+(-\s|-c\b|-\s*<<)|python3?\s*<<|node\s+(-e|-p|--eval)\b|node\s*<<|bash\s+-c|sh\s+-c|perl\s+-[pi]?e|ruby\s+-e|cat\s*>\s*\S+\s*<<)/;

/** Paths outside the project: show the home folder as ~. */
const home = (p: string) => p.replace(/^\/(Users|home)\/[^/]+/, '~');

const unwrapCmd = (c: string) => c.replace(/^\s*cd\s+\S+\s*&&\s*/, '').replace(/\s+/g, ' ').trim();

/** "cd x && KEY=1 uv run --directory y python check.py" → "python check.py"; ".venv/bin/python" → "python". */
const normCmd = (c: string) =>
  unwrapCmd(c)
    .replace(/^(export\s+)?([A-Z_][A-Z0-9_]*=\S*\s+)+/, '')
    .replace(/^(sudo|timeout \d+\w?|time)\s+/, '')
    .replace(/^(uv run|poetry run|pipenv run|npx|bunx|pnpm exec)\s+(--?[\w-]+(\s+(?!python|node)[^\s-]\S*)?\s+)*/, '')
    .replace(/^\S*\/(python3?|node|uv)\b/, '$1');

/** An inline script or one-liner the agent wrote on the spot. */
const isScript = (c: string) => {
  const n = normCmd(c);
  return INLINE.test(n) || /^(python3?|node)\s+(-c|-e)\b/.test(n);
};

/** "npm run build -- --x" → "npm run build"; "git push origin main" → "git push". */
function cmdHead(c: string): string {
  const w = normCmd(c).split(' ');
  const two = /^(npm|pnpm|yarn|bun|git|gh|cargo|go|python3?|pip3?|docker|kubectl|flutter|dart|dotnet|make)$/.test(w[0]);
  return (two ? w.slice(0, w[1] === 'run' ? 3 : 2) : w.slice(0, 1)).join(' ');
}

function toolName(e: TraceEvent): string {
  const t = e.tool || 'tool';
  const m = t.match(/^mcp__(.+?)__(.+)$/);
  return m ? m[2].replace(/_/g, ' ') : t;
}

/**
 * Did this command run the project's own code (so its failure means the project is broken)? Starting a dev server,
 * running a project script or entry point, or any failure whose stack trace points into files of the project.
 */
function runsProject(cmd: string, out: string, s: Session): boolean {
  const c = normCmd(cmd);
  if (!c || NOT_RUN.test(c)) return false;
  if (!isScript(cmd)) {
    if (/^(npm|pnpm|yarn|bun)\s+(run\s+)?(dev|start|serve|preview)\b/.test(c)) return true;
    if (/^(go run|cargo run|dotnet run|flutter run|deno run|rails s|rails server|php artisan serve|mix phx\.server)\b/.test(c)) return true;
    const script = c.match(/^(?:node|tsx|ts-node|python3?|ruby|php|bun|deno)\s+(?!-)([\w./@-]+\.(?:m?js|cjs|ts|py|rb|php))/)?.[1];
    if (script && !SCRATCH.test(script)) return true;
    if (/^python3?\s+-m\s+(?!pip|venv|http\.server|json\.tool)[\w.]+/.test(c)) return true;
  }
  // anything else (an inline script or a probe of its own) counts only when the stack trace goes through a project
  // file the agent worked on, not just through the probe itself
  const head = out.slice(0, 20000);
  if (!STACK.test(head)) return false;
  const frames = [...head.matchAll(/File "([^"]+)", line \d+|^\s+at (?:.+? \()?([^\s()]+?):\d+(?::\d+)?\)?$/gm)].map((m) => (m[1] || m[2]).split('/').pop()!.toLowerCase());
  const known = new Set(s.files.filter((f) => f.editCount > 0 && !SCRATCH.test(f.path)).map((f) => f.path.split('/').pop()!.toLowerCase()));
  return frames.some((f) => known.has(f));
}

// throwaway files: temp folders, scratch and debug folders, probes and benchmarks the agent wrote for itself
const SCRATCH = /(^|\/)(tmp|temp|scratch|dev|debug|probes?)\/|^\/(private\/)?tmp\/|^\/var\/folders\/|(^|\/)(tmp_|scratch|probe|dbg|debug|repro|try_|poc)[\w-]*\.\w+$|_(bench|probe|dbg|debug)\d*\.\w+$|bench\d*\.py$/i;

// commands that inspect, search, lint or manage things rather than run your code
const NOT_RUN = /^(git|gh|rg|grep|egrep|ag|ls|ps|pgrep|pkill|kill|stat|wc|cat|sed|awk|head|tail|find|fd|echo|printf|test|\[|which|type|file|du|df|mkdir|rm|cp|mv|chmod|touch|ln|curl|wget|ruff|eslint|prettier|black|isort|flake8|pylint|biome|pip3?|uv\s+(pip|add|sync|lock)|npm\s+(i|install|ci|uninstall|ls|outdated|audit)|pnpm\s+(i|install|add)|yarn\s+(add|install)|brew|apt|docker\s+(ps|images|logs|pull)|lsof|nvidia-smi|sleep|cd|diff|jq|open|tree|xargs)\b/;
// a real stack trace, not just an error line
const STACK = /Traceback \(most recent call last\)|^\s+File "[^"]+", line \d+|^\s+at .+[:(]\S+:\d+|panicked at|^\s*\d+:\s+0x[0-9a-f]+ - /m;

/** "python3 - <<'EOF' … && npx tsc -b" → "npx tsc -b": the part of a command that is the check. */
function checkTitle(cmd: string): string {
  const m = cmd.match(/(npx\s+tsc[^;&|]*|\btsc\b[^;&|]*|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?[\w:.-]+(?:\s+--?[^;&|]*)?|pytest[^;&|]*|python3?\s+[\w/.-]*(?:check|test)\w*\.py[^;&|]*|cargo\s+(?:test|build|check)[^;&|]*|go\s+(?:test|build|vet)[^;&|]*|(?:jest|vitest|mocha)[^;&|]*|flutter\s+(?:test|analyze|build)[^;&|]*|make\s+\w+|ruff[^;&|]*|eslint[^;&|]*)/);
  return short((m ? m[1] : cmd).replace(/\s+\d?>.*$/, '').replace(/\s+\|.*$/, '').trim(), 70);
}

const short = (t: string, n = 70) => {
  const s = t.replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};

interface Changed {
  path: string;
  display: string;
  added: number;
  removed: number;
  versions: number[];
  eventIds: string[];
}

/** Every file the agent changed between two steps (exclusive, inclusive). */
function changedBetween(s: Session, from: number, to: number, inclusive = false): Changed[] {
  const out: Changed[] = [];
  for (const f of s.files) {
    const vs = f.versions.filter((v) => v.seq > from && (inclusive ? v.seq <= to : v.seq < to) && v.kind !== 'baseline' && v.kind !== 'disk' && v.kind !== 'between' && !v.sideEffect);
    if (!vs.length) continue;
    out.push({ path: f.path, display: displayPath(s, f.path), added: vs.reduce((n, v) => n + v.added, 0), removed: vs.reduce((n, v) => n + v.removed, 0), versions: vs.map((v) => v.v), eventIds: [...new Set(vs.map((v) => v.eventId!).filter(Boolean))] });
  }
  return out.sort((a, b) => b.added + b.removed - (a.added + a.removed));
}

function windowLines(f: FileHistory, versions: number[]): string[] {
  const out: string[] = [];
  for (const v of versions) {
    const cur = f.versions[v];
    const prev = f.versions[v - 1];
    if (cur?.content != null && prev?.content != null) {
      for (const l of lineDiff(prev.content, cur.content)) if (l.t !== ' ' && l.text.trim()) out.push((l.t === '+' ? '+ ' : '- ') + l.text);
    } else if (cur?.fragment) {
      for (const l of lineDiff(cur.fragment.before, cur.fragment.after)) if (l.t !== ' ' && l.text.trim()) out.push((l.t === '+' ? '+ ' : '- ') + l.text);
    }
    if (out.length > 400) break;
  }
  return out;
}

function rankSuspects(s: Session, t: ErrorThread, fileByPath: Map<string, FileHistory>, tree: DecisionTree, leftoverPaths: Map<string, string>): Suspect[] {
  // a command can edit and then check in one go, so the failing step's own edits are suspects too
  const window = changedBetween(s, t.windowFrom, t.windowTo, true);
  // compiled output (dist/x.js) and relative paths (../src/x.ts) name the same source file
  const stemOf = (p: string) => p.toLowerCase().replace(/^(\.\.?\/)+/, '').replace(/^(dist|build|out|lib)\//, '').replace(/\.(d\.ts|tsx?|jsx?|mjs|cjs|py|go|rs|dart)$/, '');
  const named = t.refs.map((r) => stemOf(r.path));
  const namedBase = new Set(named.map((p) => basename(p)));
  const failingTest = t.kind === 'check' ? (s.byId.get(t.occurrences[0].eventId) ? commandOf(s.byId.get(t.occurrences[0].eventId)!.input) || '' : '') : '';
  const testStems = [...failingTest.matchAll(/([\w-]+)\.(test|spec)\.\w+|test_(\w+)\.py|(\w+)_test\.\w+/g)].map((m) => (m[1] || m[3] || m[4] || '').toLowerCase()).filter(Boolean);
  const termsLow = t.terms.map((x) => x.toLowerCase()).filter((x) => x.length >= 4);
  // a term found in every changed file says nothing: weigh each by how few files it appears in
  const texts = window.map((c) => (c.display + '\n' + windowLines(fileByPath.get(c.path)!, c.versions).join('\n')).toLowerCase());
  const spread = new Map(termsLow.map((w) => [w, texts.filter((x) => x.includes(w)).length / Math.max(1, texts.length)]));
  const lastSeqOverall = Math.max(...window.map((c) => Math.max(...c.versions.map((v) => fileByPath.get(c.path)!.versions[v].seq))), 0);
  const firstSeqOverall = Math.min(...window.map((c) => Math.min(...c.versions.map((v) => fileByPath.get(c.path)!.versions[v].seq))), lastSeqOverall);

  const testStemHit = (st: string) => testStems.some((ts) => ts && st && (ts.includes(st) || st.includes(ts)) && st.length >= 4);
  const testMatchShare = window.filter((c) => testStemHit(basename(c.display.toLowerCase()).replace(/\.(test|spec)?\.?\w+$/, '').replace(/controller|service|model|routes?|utils?|helpers?/g, ''))).length / Math.max(1, window.length);
  const out: Suspect[] = [];
  for (const c of window) {
    if (isDocPath(c.display)) continue;
    const f = fileByPath.get(c.path)!;
    const lines = windowLines(f, c.versions);
    const reasons: Reason[] = [];
    const low = c.display.toLowerCase();
    const base = basename(low);
    const stem = stemOf(low);
    if (named.some((p) => stem.endsWith(p) || p.endsWith(stem)) || namedBase.has(basename(stem))) reasons.push({ text: 'The error names this file', weight: 50, certainty: 'Recorded' });
    const text = lines.join('\n').toLowerCase();
    const matched = termsLow.filter((w) => text.includes(w) || low.includes(w)).sort((a, b) => (spread.get(a) || 0) - (spread.get(b) || 0));
    const distinctive = matched.reduce((n, w) => n + (1 - (spread.get(w) || 0)), 0);
    if (matched.length && (distinctive >= 0.5 || window.length <= 2)) {
      const w = Math.round((t.kind === 'reported' ? 22 : 30) * Math.min(1.6, distinctive + (window.length <= 2 ? 0.5 : 0)));
      reasons.push({ text: `${t.kind === 'reported' ? 'Your report' : 'The error'} mentions ${matched.slice(0, 3).map((m) => '“' + m + '”').join(', ')}, and so does this change`, weight: Math.max(8, w), certainty: 'Derived' });
    }
    const nameStem = base.replace(/\.(test|spec)?\.?\w+$/, '').replace(/controller|service|model|routes?|utils?|helpers?/g, '');
    if (testStemHit(nameStem)) reasons.push({ text: 'Its name matches the failing test', weight: testMatchShare > 0.5 ? 6 : 20, certainty: 'Derived' });
    if (isTestPath(c.display) && t.kind === 'check') reasons.push({ text: 'A test file changed in this window', weight: 10, certainty: 'Recorded' });
    if (leftoverPaths.has(c.path)) reasons.push({ text: `Holds changes left over from an abandoned approach (“${short(leftoverPaths.get(c.path)!, 50)}”)`, weight: 15, certainty: 'Derived' });
    const lastSeq = Math.max(...c.versions.map((v) => f.versions[v].seq));
    const recency = lastSeqOverall > firstSeqOverall ? (lastSeq - firstSeqOverall) / (lastSeqOverall - firstSeqOverall) : 1;
    const rec = Math.round(10 * recency);
    if (rec >= 7) reasons.push({ text: 'Changed close to the failure', weight: rec, certainty: 'Recorded' });
    const decisionIds = [...new Set(c.eventIds.map((id) => tree.ofEvent.get(id)).filter(Boolean) as string[])];
    const score = Math.min(100, reasons.reduce((n, r) => n + r.weight, 0) + Math.min(10, Math.round(Math.log2(1 + c.added + c.removed))));
    out.push({ path: c.path, display: c.display, versions: c.versions, eventIds: c.eventIds, added: c.added, removed: c.removed, changedLines: lines.slice(0, 80), matched, decisionIds, score, reasons: reasons.sort((a, b) => b.weight - a.weight), lastSeq });
  }
  return out.sort((a, b) => b.score - a.score || b.lastSeq - a.lastSeq);
}
