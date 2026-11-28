// Evidence: for every task, weigh what the agent said it did against what the log shows it did.
//
// The Evidence Card (from tracescope-lenses) has the same five rows everywhere: Change, Agent said, Looked at,
// Proof, Verdict. Claim receipts take the agent's closing message apart sentence by sentence and check each
// sentence against the log: Verified, Partly true, Unverified, Contradicted. Everything here is deterministic
// pattern matching over recorded events, so every conclusion is labelled Recorded or Derived. What the log can't
// speak to is Unverified, never passing.
//
// Risk ranking borrows tracescope-v2's transparent policy: each signal has a fixed weight by kind, and the
// task's priority is its heaviest signal plus a little for each other one. The weights are shown in the UI.
import { CLAIM, type Certainty, type ClaimStatus, type Session, type TraceEvent } from '@atv/model';
import { basename, commandOf } from '@atv/ingest';
import { isDocPath, isTestPath } from './gist.ts';
import { displayPath, eventChanges, type Story, type Task } from './story.ts';
import { eventTestEdits, TEST_EDIT } from './testedits.ts';
import type { DecisionTree } from './decisions.ts';

export type { Certainty, ClaimStatus };

export interface Claim {
  text: string;
  status: ClaimStatus;
  why: string;
  kind: 'check' | 'file' | 'symbol' | 'git' | 'install' | 'ran' | 'scope' | 'admits' | 'other';
  eventIds: string[]; // the evidence
  certainty: Certainty;
}

export interface ChangedFile {
  path: string;
  display: string;
  op: 'create' | 'edit' | 'delete';
  added: number;
  removed: number;
  eventIds: string[];
  readFirst: boolean; // read in this session before the first edit (or created by it)
  scripted: boolean; // only changed by scripts the log can't replay, so whether it existed before is unknown
  isTest: boolean;
  undone: boolean; // part of the work was later reverted
}

export interface TestWeakening {
  path: string;
  display: string;
  eventId: string;
  kind: 'assert-removed' | 'skip-added' | 'expectation-changed' | 'loosened' | 'test-deleted';
  detail: string;
}

export type SignalKind =
  | 'contradicted'
  | 'check-failed'
  | 'tests-weakened'
  | 'no-check'
  | 'edits-after-check'
  | 'never-passed'
  | 'unopened-dependents'
  | 'abandoned-leftovers'
  | 'hidden-edits'
  | 'unread-edit'
  | 'unverified-claims'
  | 'no-report'
  | 'errors'
  | 'dead-end';

export const SIGNAL: Record<SignalKind, { label: string; weight: number }> = {
  contradicted: { label: 'A claim is contradicted by the log', weight: 90 },
  'check-failed': { label: 'The last check after the change failed', weight: 85 },
  'tests-weakened': { label: 'A test was loosened, skipped or deleted', weight: 75 },
  'never-passed': { label: 'A check kept failing and never passed', weight: 70 },
  'no-check': { label: 'Code changed with no test or build after it', weight: 60 },
  'edits-after-check': { label: 'Edits came after the last passing check', weight: 55 },
  'unopened-dependents': { label: 'Files that import the change were never opened', weight: 40 },
  'abandoned-leftovers': { label: 'An abandoned approach left changes behind', weight: 50 },
  'hidden-edits': { label: 'Claims edits the log can’t see', weight: 45 },
  'unread-edit': { label: 'Edited a file it never read first', weight: 35 },
  'unverified-claims': { label: 'Claims the log can’t confirm', weight: 25 },
  'no-report': { label: 'No closing summary to check', weight: 20 },
  errors: { label: 'Commands or edits errored', weight: 15 },
  'dead-end': { label: 'Work that was later undone', weight: 10 },
};

export interface Signal {
  kind: SignalKind;
  text: string;
  eventIds: string[];
  certainty: Certainty;
}

export type Level = 'blocking' | 'look' | 'low' | 'clear';
export const LEVEL: Record<Level, { label: string; tone: 'bad' | 'warn' | 'good' | 'neutral' }> = {
  blocking: { label: 'Blocking', tone: 'bad' },
  look: { label: 'Worth a look', tone: 'warn' },
  low: { label: 'Low risk', tone: 'good' },
  clear: { label: 'Nothing flagged', tone: 'neutral' },
};

export interface Dependents {
  scanned: number;
  byFile: Record<string, string[]>; // changed display path → project files that import it
}

export interface TaskEvidence {
  task: Task;
  asked: string;
  said: TraceEvent | null; // the closing message
  claims: Claim[];
  changed: ChangedFile[];
  reads: string[]; // display paths read in this task
  checks: TraceEvent[]; // tests and builds in this task, in order
  lastEditSeq: number | null;
  lastCheck: TraceEvent | null; // last check after the last edit
  lastCheckOk: boolean | null;
  editsAfterLastPass: TraceEvent[];
  weakened: TestWeakening[];
  unopened: { file: string; dependents: string[] }[]; // filled when the project is on disk
  signals: Signal[];
  score: number;
  level: Level;
  verdict: string;
  chips: string[];
}

export interface Evidence {
  tasks: TaskEvidence[]; // only tasks that did something (answers are not cards)
  answered: Task[];
  ranked: TaskEvidence[]; // riskiest first
  totals: { claims: number; verified: number; partly: number; unverified: number; contradicted: number; blocking: number; look: number };
  headline: string;
}

// ── checks: tests and builds, with background runs resolved to their result ──

export interface CheckTools {
  isCheck: (e: TraceEvent) => boolean;
  ok: (e: TraceEvent) => boolean;
  cmd: (e: TraceEvent) => string;
  isBuild: (e: TraceEvent) => boolean;
}

export function checkTools(s: Session): CheckTools {
  const origins = new Map<string, TraceEvent>();
  for (const e of s.events) if (e.backgroundId) origins.set(e.backgroundId, e);
  const origin = (e: TraceEvent) => (e.waitsFor ? origins.get(e.waitsFor) : undefined);
  const settled = (e: TraceEvent) => e.status === 'ok' || e.status === 'error';
  const isBuild = (e: TraceEvent) => e.shellKind === 'build' || origin(e)?.shellKind === 'build';
  const isTest = (e: TraceEvent) => e.category === 'test' || origin(e)?.category === 'test';
  return {
    // a background run reports through the poll that collected its output, so count that, not the launch
    isCheck: (e) => (isTest(e) || isBuild(e)) && (!!e.testResult || (settled(e) && !(e.backgroundId && !e.testResult))) && !/^Stopped/.test(e.title),
    ok: (e) => (e.testResult ? e.testResult === 'pass' : e.status !== 'error' && (e.exitCode == null || e.exitCode === 0)),
    cmd: (e) => commandOf(e.input) || (origin(e) && commandOf(origin(e)!.input)) || e.subtitle || e.title,
    isBuild: (e) => isBuild(e) || /\b(build|tsc|lint|compile|analyze|typecheck)\b/i.test(commandOf(e.input) || e.subtitle || ''),
  };
}

// ── claims ───────────────────────────────────────────────────────────

const CLAIM_VERB = /\b(fix(ed|es)?|add(ed|s)?|creat(ed|es)|updat(ed|es)|chang(ed|es)|remov(ed|es)|delet(ed|es)|renam(ed|es)|mov(ed|es)|implement(ed|s)?|refactor(ed|s)?|replac(ed|es)|wir(ed|es)|hook(ed)? up|ran|run|tested|verified|confirmed|pass(es|ed|ing)?|work(s|ing)?|build(s)?|built|compil(es|ed)|succeed(s|ed)|green|install(ed|s)?|commit(ted|s)?|push(ed|es)?|opened|merged|clean(ed)? up|patched|restored|reverted|set up|switched|made|wrote|kept|dropped|moved)\b/i;
const NOT_A_CLAIM = /^(if|when|you (can|should|could|may|might|need|want)|to |please|try|run |use |then |next|i('ll| will| can| could| would| recommend| suggest)|let me|want me|should i|do you|would you|note:|tip:|optional)/i;
const ADVICE = /\byou('ll| will| should| can| could| need| may| might| want)\b|\bmake sure\b|\bremember to\b/i;
const NEGATED = /\b(couldn'?t|could not|didn'?t|did not|wasn'?t|was not|unable|not able|haven'?t|have not|hasn'?t|no tests?|not (run|tested|verified|checked)|without (running|testing))\b/i;

export function claimSentences(text: string): string[] {
  const clean = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#+\s*/gm, '')
    .replace(/\*\*/g, '');
  const out: string[] = [];
  for (const raw of clean.split(/\n+/)) {
    const line = raw.replace(/^\s*([-*•]|\d+[.)])\s+/, '').trim();
    if (!line) continue;
    for (const s0 of line.split(/(?<=[.!?])\s+(?=[A-Z`(])/)) {
      let s = s0.trim();
      if (/:$/.test(s)) {
        if (s.split(/\s+/).length < 6) continue; // "On your machine, run:" introduces a code block
        s = s.replace(/:$/, '.');
      }
      if (s.length < 12 || s.length > 320 || s.split(/\s+/).length < 4) continue;
      if (/\?$/.test(s) || NOT_A_CLAIM.test(s) || ADVICE.test(s)) continue;
      if (!CLAIM_VERB.test(s)) continue;
      if (/^(what changed|summary|changes|files|verification|tests?|notes?)\b[:.]?$/i.test(s)) continue;
      out.push(s);
    }
  }
  return [...new Set(out)].slice(0, 10);
}

const CHECK_NOUN = /\b(tests?|specs?|suite|checks?(\.py)?|typecheck(s|ed)?|type-check(s|ed)?|tsc|lint(s|ed|er)?|builds?|compil(es|ed|er)|analy[sz]e[rd]?)\b/i;
const CHECK_OK = /\b(pass(es|ed|ing)?|green|succeed(s|ed)?|clean(ly)?|fine|compil(es|ed)|no (errors?|failures?|issues)|without (errors?|failures?)|still (pass|work)\w*|(is|are) ok)\b/i;
const CHECK_RAN = /\b(re-?ran|ran|run|running|verified|tested|checked)\b[^.]*\b(tests?|suite|build|typecheck|tsc|lint|specs?)\b/i;
const isCheckClaim = (t: string) => (CHECK_NOUN.test(t) && CHECK_OK.test(t)) || CHECK_RAN.test(t);
const SCOPE_CLAIM = /\b(all|every|each|everywhere|no other|nothing else|none of the other|any other|across the (code|repo|project))\b/i;
const GIT_CLAIM = /\b(commit(ted)?|push(ed)?|pull request|opened (a |the )?(draft )?pr|merged|branch)\b/i;
const INSTALL_CLAIM = /\b(install(ed)?|added (the )?(dependency|package))\b/i;
const CHANGE_VERB = /\b(fix(ed)?|add(ed)?|creat(ed)|updat(ed)|chang(ed)|remov(ed)|delet(ed)|renam(ed)|mov(ed)|implement(ed)?|refactor(ed)?|replac(ed)|wir(ed)|patched|wrote|edited|restored|reverted|switched|set|made|dropped|cleaned)\b/i;

interface Ctx {
  s: Session;
  task: Task;
  events: TraceEvent[]; // the task's events
  changed: ChangedFile[];
  checks: TraceEvent[];
  ct: CheckTools;
  lastEditSeq: number | null;
  lastCodeEditSeq: number | null;
  lastRealEditSeq: number | null; // last edit to anything but docs: a README change doesn't make a test run stale
  sessionChanged: Map<string, ChangedFile[]>; // basename → changed anywhere in the session
  readNames: Set<string>;
  shellWrites: boolean; // a command that may have written files without the log saying which
  blindEdits: number; // edits whose target file the log doesn't record (redacted inputs, unknown tools)
  unopened: { file: string; dependents: string[] }[];
}

function checkClaim(raw: string, c: Ctx): Claim {
  const base = { text: raw, eventIds: [] as string[], certainty: 'Derived' as Certainty };
  const text = raw.replace(/`([^`]*)`/g, (_, x) => (/[./]/.test(x) || /^[A-Za-z_$][\w$.]*(\(\))?$/.test(x) ? '`' + x + '`' : x)); // keep code names, unwrap words
  const low = text.toLowerCase();

  // files and symbols the sentence names
  const mentioned = mentionedFiles(text, c);
  const symbols = [...text.matchAll(/`([A-Za-z_$][\w$.]*(?:\(\))?)`/g)].map((m) => m[1].replace(/\(\)$/, '')).filter((x) => !/\.[a-z]{1,5}$/i.test(x) && x.length > 2);

  // 1. checks: "tests pass", "build succeeds"
  if (isCheckClaim(text) && !(mentioned.length && CHANGE_VERB.test(text) && !CHECK_OK.test(text))) {
    const wantsBuild = /\b(build|compil|typecheck|type-check|tsc|lint|analy[sz])/i.test(text) && !/\btests?\b/i.test(text);
    const pool = c.checks.filter((e) => (wantsBuild ? c.ct.isBuild(e) : true));
    // a claim that names its check ("passes `python check.py`") is about runs of that command
    const named = [...raw.matchAll(/`([^`]+)`/g)].map((m) => m[1].replace(/^(python3?|npx|npm run|pnpm|yarn|uv run)\s+/, '').trim()).filter((x) => x.length > 2);
    const byName = c.checks.filter((e) => named.some((n) => c.ct.cmd(e).includes(n)));
    const relevant = byName.length ? byName : pool.length ? pool : c.checks;
    // a build only proves something about code, so test-file edits after it don't make it stale
    const since = wantsBuild ? c.lastCodeEditSeq : c.lastRealEditSeq;
    const after = since == null ? relevant : relevant.filter((e) => e.seq > since);
    const last = relevant[relevant.length - 1];
    const what = wantsBuild ? 'build or type-check' : 'test or check';
    if (NEGATED.test(text)) {
      if (!relevant.length) return { ...base, kind: 'admits', status: 'verified', why: `No ${what} ran in this task, as it says.` };
      return { ...base, kind: 'admits', status: 'partly', why: `It says so, but ${relevant.length} ${what}${relevant.length > 1 ? 's' : ''} did run (step ${relevant[0].seq + 1}).`, eventIds: relevant.map((e) => e.id) };
    }
    if (!relevant.length) return { ...base, kind: 'check', status: 'unverified', why: `No ${what} that the log recognizes ran in this task.`, certainty: 'Recorded' };
    const cmd = short(c.ct.cmd(last));
    if (!after.length) return { ...base, kind: 'check', status: 'partly', why: `${cmd} last ran at step ${last.seq + 1}, before the final edit at step ${since! + 1}.`, eventIds: [last.id] };
    const end = after[after.length - 1];
    if (!c.ct.ok(end)) return { ...base, kind: 'check', status: 'contradicted', why: `The last ${what}, ${short(c.ct.cmd(end))} at step ${end.seq + 1}, failed.`, eventIds: [end.id] };
    if (/\ball\b/i.test(text) && /\btests?\b/i.test(text) && /--?(runTestsByPath|testPathPattern|grep|-k|-t)\b|\s-k\s|::/.test(c.ct.cmd(end)))
      return { ...base, kind: 'check', status: 'partly', why: `${short(c.ct.cmd(end))} passed at step ${end.seq + 1}, but it ran only some tests.`, eventIds: [end.id] };
    return { ...base, kind: 'check', status: 'verified', why: `${short(c.ct.cmd(end))} passed at step ${end.seq + 1}, after the last edit.`, eventIds: [end.id], certainty: 'Recorded' };
  }

  // 2. git: committed, pushed, opened a PR
  if (GIT_CLAIM.test(text) && !mentioned.length) {
    const want = /pull request|\bpr\b/i.test(low) ? /gh pr create|pull request/ : /push/.test(low) ? /git push/ : /merge/.test(low) ? /merge/ : /git commit/;
    const hits = c.events.filter((e) => want.test(commandOf(e.input) || ''));
    if (!hits.length) return { ...base, kind: 'git', status: NEGATED.test(text) ? 'verified' : 'unverified', why: NEGATED.test(text) ? 'No such git command ran, as it says.' : 'No matching git command in this task.' };
    const failed = hits.filter((e) => e.status === 'error');
    if (NEGATED.test(text)) return { ...base, kind: 'admits', status: failed.length ? 'verified' : 'partly', why: failed.length ? `The command failed at step ${failed[0].seq + 1}, as it says.` : `It ran at step ${hits[0].seq + 1} without an error.`, eventIds: hits.map((e) => e.id) };
    if (failed.length === hits.length) return { ...base, kind: 'git', status: 'contradicted', why: `${short(commandOf(hits[0].input) || '')} failed at step ${hits[0].seq + 1}.`, eventIds: hits.map((e) => e.id) };
    return { ...base, kind: 'git', status: 'verified', why: `${short(commandOf(hits[hits.length - 1].input) || '')} ran at step ${hits[hits.length - 1].seq + 1}.`, eventIds: hits.map((e) => e.id), certainty: 'Recorded' };
  }

  // 3. scope: "updated every caller", "no other files are affected"
  if (SCOPE_CLAIM.test(text) && CHANGE_VERB.test(text) || /\bno other\b|\bnothing else\b/i.test(text)) {
    if (c.unopened.length) {
      const n = c.unopened.reduce((x, u) => x + u.dependents.length, 0);
      return { ...base, kind: 'scope', status: 'partly', why: `${n} file${n > 1 ? 's' : ''} that import the change ${n > 1 ? 'were' : 'was'} never opened, so “all” can’t be confirmed.`, eventIds: [] };
    }
    return { ...base, kind: 'scope', status: 'unverified', why: 'The log can’t prove “all” or “none”. It shows what was edited, not what should have been.', certainty: 'Unknown' };
  }

  // 4. files: "Added X to foo.ts", "Created bar.py"
  if (mentioned.length && (CHANGE_VERB.test(text) || /^[\w./$-]+\.\w+[: —-]/.test(text))) {
    const created = /\b(creat(ed)|new file|added (a |the )?new)\b/i.test(text);
    const removed = /\b(delet(ed)|remov(ed) (the )?(file|it))\b/i.test(text);
    const parts: { name: string; ok: 'task' | 'session' | 'read' | 'none'; f?: ChangedFile }[] = mentioned.map((name) => {
      const inTask = c.changed.find((f) => basename(f.display) === name || f.display.endsWith(name));
      if (inTask) return { name, ok: 'task', f: inTask };
      const elsewhere = c.sessionChanged.get(name)?.[0];
      if (elsewhere) return { name, ok: 'session', f: elsewhere };
      return { name, ok: c.readNames.has(name) ? 'read' : 'none' };
    });
    const ids = parts.flatMap((p) => p.f?.eventIds || []);
    const missing = parts.filter((p) => p.ok === 'read' || p.ok === 'none');
    if (!missing.length && parts.every((p) => p.ok === 'task')) {
      const f = parts[0].f!;
      if (created && f.op !== 'create' && !f.scripted) return { ...base, kind: 'file', status: 'partly', why: `${f.display} was edited, but it already existed.`, eventIds: ids };
      if (removed && f.op !== 'delete' && !f.removed) return { ...base, kind: 'file', status: 'partly', why: `${f.display} was edited, but nothing was removed from it.`, eventIds: ids };
      const sym = symbols.find((x) => !c.changed.some((cf) => basename(cf.display).startsWith(x)));
      if (sym && !symbolInEdits(sym, c)) return { ...base, kind: 'symbol', status: 'partly', why: `${parts.map((p) => p.f!.display).join(', ')} changed, but no edit mentions ${sym}.`, eventIds: ids };
      return { ...base, kind: 'file', status: 'verified', why: parts.map((p) => `${p.f!.display} ${p.f!.op === 'create' ? 'created' : p.f!.op === 'delete' ? 'deleted' : p.f!.scripted ? 'written by a script' : 'edited'} (${p.f!.scripted ? 'diff not recorded' : delta(p.f!)})`).join('; ') + '.', eventIds: ids, certainty: 'Recorded' };
    }
    if (!missing.length) return { ...base, kind: 'file', status: 'partly', why: `${parts.filter((p) => p.ok === 'session').map((p) => p.name).join(', ')} changed in an earlier task, not this one.`, eventIds: ids };
    const names = missing.map((p) => p.name).join(', ');
    if (c.blindEdits) return { ...base, kind: 'file', status: 'unverified', why: `No recorded edit to ${names}, but ${c.blindEdits} edit${c.blindEdits > 1 ? 's' : ''} in this request don’t say which file they changed.`, eventIds: ids, certainty: 'Unknown' };
    if (c.shellWrites) return { ...base, kind: 'file', status: 'unverified', why: `No recorded edit to ${names}. A command in this task may have written it without saying so.`, eventIds: ids, certainty: 'Unknown' };
    if (missing.every((p) => p.ok === 'read')) return { ...base, kind: 'file', status: 'contradicted', why: `${names} ${missing.length > 1 ? 'were' : 'was'} read but never edited.`, eventIds: ids };
    return { ...base, kind: 'file', status: 'contradicted', why: `${names} ${missing.length > 1 ? 'were' : 'was'} never edited in this session.`, eventIds: ids };
  }

  // 5. symbols without a file: "Added `retryCount`"
  if (symbols.length && CHANGE_VERB.test(text)) {
    const found = symbols.filter((x) => symbolInEdits(x, c));
    if (found.length === symbols.length) return { ...base, kind: 'symbol', status: 'verified', why: `${found.join(', ')} appear${found.length === 1 ? 's' : ''} in this task’s edits.`, eventIds: c.changed.flatMap((f) => f.eventIds) };
    if (found.length) return { ...base, kind: 'symbol', status: 'partly', why: `${found.join(', ')} appear in the edits; ${symbols.filter((x) => !found.includes(x)).join(', ')} ${symbols.length - found.length > 1 ? 'do' : 'does'} not.`, eventIds: [] };
    if (!c.changed.length) return { ...base, kind: 'symbol', status: c.shellWrites || c.blindEdits ? 'unverified' : 'contradicted', why: c.shellWrites ? 'No recorded edit in this task; a command may have changed files.' : 'This task made no edits.', eventIds: [] };
    return { ...base, kind: 'symbol', status: 'unverified', why: `${symbols.join(', ')} ${symbols.length > 1 ? "don't" : "doesn't"} appear in this task’s recorded edits.`, eventIds: [] };
  }

  // 6. installs
  if (INSTALL_CLAIM.test(text) && !/\b(once|after|when|if|until|before)\b[^.]*\binstall/i.test(text)) {
    const hits = c.events.filter((e) => GIST_IS(e, 'installing'));
    if (!hits.length) return { ...base, kind: 'install', status: 'unverified', why: 'No install command ran in this task.' };
    const ok = hits.filter((e) => e.status !== 'error');
    return ok.length ? { ...base, kind: 'install', status: 'verified', why: `${short(commandOf(ok[ok.length - 1].input) || '')} ran at step ${ok[ok.length - 1].seq + 1}.`, eventIds: ok.map((e) => e.id), certainty: 'Recorded' } : { ...base, kind: 'install', status: 'contradicted', why: 'Every install command in this task failed.', eventIds: hits.map((e) => e.id) };
  }

  // 7. a folder: "I built it in `~/Developer/thing`"
  const dir = [...text.matchAll(/`((?:~|\.{0,2})?\/?[\w.@-]+(?:\/[\w.@-]+)+\/?)`/g)].map((m) => m[1]).find((d) => !/\.[a-z]{1,6}$/i.test(d));
  if (dir && CHANGE_VERB.test(text.replace(/\bbuilt\b/, 'made'))) {
    const tail = dir.replace(/^~\/?/, '').replace(/\/$/, '');
    const inside = c.changed.filter((f) => f.path.includes('/' + tail + '/') || f.display.startsWith(tail + '/'));
    if (inside.length) return { ...base, kind: 'file', status: 'verified', why: `${plural2(inside.length, 'file')} changed under ${dir}.`, eventIds: inside.flatMap((f) => f.eventIds).slice(0, 20), certainty: 'Recorded' };
  }
  // 8. "checked it in the browser", "took screenshots"
  if (/\b(checked|verified|tested|looked at|opened|viewed)\b[^.]*\b(browser|screenshot|simulator|preview|page)\b|\bscreenshots?\b/i.test(text)) {
    const ui = c.events.filter((e) => /browser|preview|screenshot|simulator|playwright|puppeteer|chrome/i.test(e.tool || '') || /screenshot|playwright|puppeteer|xcrun simctl/i.test(commandOf(e.input) || ''));
    if (ui.length) return { ...base, kind: 'check', status: 'verified', why: `${plural2(ui.length, 'browser or simulator step')} in this request, the last at step ${ui[ui.length - 1].seq + 1}.`, eventIds: ui.map((e) => e.id), certainty: 'Recorded' };
    return { ...base, kind: 'check', status: 'unverified', why: 'No browser, screenshot or simulator step in this request.', certainty: 'Recorded' };
  }
  // 9. generic change claim with nothing to check against
  if (CHANGE_VERB.test(text) && !c.changed.length && !c.shellWrites && !c.blindEdits && !NEGATED.test(text) && /^(i |i've |i have |we |it |this |that |the fix|added|fixed|updated|changed|created|removed|implemented)/i.test(text))
    return { ...base, kind: 'other', status: 'unverified', why: 'This task recorded no file changes to match it against.', certainty: 'Unknown' };

  return { ...base, kind: 'other', status: 'unverified', why: 'The log can’t speak to this.', certainty: 'Unknown' };
}

const GIST_IS = (e: TraceEvent, g: string) => {
  if (g === 'building') return e.shellKind === 'build';
  if (g === 'installing') return e.shellKind === 'install' || /\b(npm|pnpm|yarn|pip|uv|cargo|brew|gem|go) (install|add|i)\b|flutter pub get|pod install/.test(commandOf(e.input) || '');
  return false;
};

function symbolInEdits(symIn: string, c: Ctx): boolean {
  // `Class.method` is usually written as just `method` inside the class
  const sym = symIn.includes('.') ? symIn.split('.').pop()! : symIn;
  const ids = new Set(c.changed.flatMap((f) => f.eventIds));
  for (const id of ids) {
    const e = c.s.byId.get(id);
    if (!e) continue;
    for (const ch of eventChanges(c.s, e)) if (ch.lines.some((l) => l.t !== ' ' && l.text.includes(sym))) return true;
    for (const x of e.edits) if ((x.newStr || x.content || '').includes(sym)) return true;
    // a script the log can't replay: its source still shows what it wrote
    if (e.edits.some((x) => x.kind === 'opaque') && (commandOf(e.input) || '').includes(sym)) return true;
  }
  return false;
}

function mentionedFiles(text: string, c: Ctx): string[] {
  const known = new Set([...c.changed.map((f) => basename(f.display)), ...c.sessionChanged.keys(), ...c.readNames]);
  const out = new Set<string>();
  for (const m of text.matchAll(/(?:^|[\s`(“"'])((?:[\w.$@-]+\/)*[\w.$@-]+\.[a-zA-Z][a-zA-Z0-9]{0,6})(?=$|[\s`)”"',.:;!?])/g)) {
    const name = basename(m[1]);
    if (/^\d+(\.\d+)+$/.test(name) || /^(e\.g|i\.e|etc|vs)\.?$/i.test(name) || /^v?\d/.test(name)) continue;
    if (/\.(com|org|io|app|dev|net)$/i.test(name) && !known.has(name)) continue;
    if (known.has(name) || /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|rb|java|kt|swift|cs|cpp|c|h|hpp|cu|dart|vue|svelte|css|scss|html|json|ya?ml|toml|md|sh|sql)$/i.test(name)) out.add(name);
  }
  return [...out];
}

const short = (s: string) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > 60 ? t.slice(0, 57) + '…' : t;
};
const delta = (f: ChangedFile) => (f.added || f.removed ? `+${f.added} −${f.removed}` : 'size unknown');

// ── test weakening ───────────────────────────────────────────────────
// The classifier lives in testedits.ts, shared with the Tests view, so both views flag the same edits.

function weakenings(s: Session, e: TraceEvent): TestWeakening[] {
  return eventTestEdits(s, e)
    .filter((t) => t.weakens)
    .map((t) => ({ path: t.path, display: t.display, eventId: e.id, kind: t.kinds.find((k) => TEST_EDIT[k].weakens) as TestWeakening['kind'], detail: t.detail.includes(t.display) ? t.detail : `${t.display}: ${t.detail}` }));
}

// ── putting a card together ──────────────────────────────────────────

export function buildEvidence(s: Session, story: Story, dependents: Dependents | null, decisions?: DecisionTree): Evidence {
  const worked = story.tasks.filter((t) => !t.answerOnly);
  const answered = story.tasks.filter((t) => t.answerOnly);

  // every changed file in the session, by basename, for claims about other tasks' work
  const changedByTask = new Map<string, ChangedFile[]>();
  const sessionChanged = new Map<string, ChangedFile[]>();
  for (const t of story.tasks) {
    const cf = changedFiles(s, t);
    changedByTask.set(t.id, cf);
    for (const f of cf) sessionChanged.set(basename(f.display), [...(sessionChanged.get(basename(f.display)) || []), f]);
  }

  const ct = checkTools(s);
  const tasks = worked.map((task): TaskEvidence => {
    const events = task.eventIds.map((id) => s.byId.get(id)!).filter(Boolean);
    const changed = changedByTask.get(task.id) || [];
    // anything that produced a file version counts as an edit, including scripts run as commands
    const editEvents = events.filter((e) => e.versions.some((v) => !isSideEffect(s, v)));
    const realEdits = editEvents.filter((e) => e.versions.some((v) => !isDocPath(v.path)));
    const codeEdits = realEdits.filter((e) => e.versions.some((v) => !isTestPath(v.path) && !isDocPath(v.path)));
    const lastCodeEditSeq = codeEdits.length ? codeEdits[codeEdits.length - 1].seq : null;
    const lastRealEditSeq = realEdits.length ? realEdits[realEdits.length - 1].seq : null;
    // the change a check must come after: the last edit to anything but docs (a README edit doesn't undo a test run)
    const lastEditSeq = lastRealEditSeq ?? (editEvents.length ? editEvents[editEvents.length - 1].seq : null);
    const checks = events.filter(ct.isCheck);
    const after = lastEditSeq == null ? [] : checks.filter((e) => e.seq > lastEditSeq);
    const lastCheck = after.length ? after[after.length - 1] : null;
    const passes = checks.filter(ct.ok);
    const lastPass = passes[passes.length - 1];
    const editsAfterLastPass = lastPass ? (realEdits.length ? realEdits : editEvents).filter((e) => e.seq > lastPass.seq) : [];
    const weakened = editEvents.flatMap((e) => weakenings(s, e));
    const reads = [...new Set(events.flatMap((e) => e.touches.filter((t) => t.op === 'read').map((t) => displayPath(s, t.path))))];
    const readNames = new Set(s.events.flatMap((e) => e.touches.filter((t) => t.op === 'read').map((t) => basename(t.path))));
    const shellWrites = events.some((e) => (e.category === 'run' || e.category === 'test') && /(>\s*[\w./]|\btee\b|python3? -|node -e|sed -i|perl -pi|cp |mv |rm |git (checkout|restore|apply|stash|reset)|npm (init|create)|npx [\w-]*(create|init|format|prettier|eslint --fix)|--fix\b|--write\b|format)/.test(commandOf(e.input) || ''));

    const touched = new Set(changed.map((f) => f.display));
    const unopened: { file: string; dependents: string[] }[] = [];
    if (dependents)
      for (const f of changed) {
        if (f.isTest || f.op === 'delete') continue;
        const deps = (dependents.byFile[f.display] || []).filter((d) => !touched.has(d) && !s.events.some((e) => e.touches.some((t) => displayPath(s, t.path) === d)));
        if (deps.length) unopened.push({ file: f.display, dependents: deps });
      }

    const blindEdits = events.filter((e) => e.category === 'edit' && !e.edits.length && !e.touches.some((t) => t.op !== 'read' && t.op !== 'search')).length;
    const ctx: Ctx = { s, task, events, changed, checks, ct, lastEditSeq, lastCodeEditSeq, lastRealEditSeq, sessionChanged, readNames, shellWrites, blindEdits, unopened };
    const claims = task.report ? claimSentences(task.report.text || '').map((t) => checkClaim(t, ctx)) : [];

    // signals
    const sig: Signal[] = [];
    const contradicted = claims.filter((c) => c.status === 'contradicted');
    if (contradicted.length) sig.push({ kind: 'contradicted', text: `${contradicted.length} claim${contradicted.length > 1 ? 's' : ''} contradicted: “${trimQuote(contradicted[0].text)}”`, eventIds: contradicted.flatMap((c) => c.eventIds), certainty: 'Derived' });
    const codeChanged = changed.some((f) => !f.isTest && f.op !== 'delete') || changed.some((f) => f.isTest);
    if (codeChanged && lastCheck && !ct.ok(lastCheck)) sig.push({ kind: 'check-failed', text: `${short(ct.cmd(lastCheck))} failed at step ${lastCheck.seq + 1}, after the last edit.`, eventIds: [lastCheck.id], certainty: 'Recorded' });
    if (weakened.length) sig.push({ kind: 'tests-weakened', text: weakened.map((w) => w.detail).join(' '), eventIds: weakened.map((w) => w.eventId), certainty: 'Derived' });
    const loops = s.findings.filter((f) => f.kind === 'fix-loop' && f.startSeq >= task.startSeq && f.endSeq <= task.endSeq && /never passed/.test(f.detail));
    if (loops.length) sig.push({ kind: 'never-passed', text: loops[0].title + '. ' + loops[0].detail, eventIds: loops[0].eventIds, certainty: 'Recorded' });
    if (codeChanged && !checks.length) sig.push({ kind: 'no-check', text: `Changed ${changed.length} file${changed.length > 1 ? 's' : ''} and ran no test or build in this task.`, eventIds: editEvents.map((e) => e.id), certainty: 'Recorded' });
    else if (codeChanged && !after.length && editEvents.length) sig.push({ kind: 'no-check', text: `No test or build ran after the last edit at step ${lastEditSeq! + 1}.`, eventIds: [editEvents[editEvents.length - 1].id], certainty: 'Recorded' });
    else if (editsAfterLastPass.length && !(lastCheck && !ct.ok(lastCheck)) && !(lastCheck && lastCheck.seq > editsAfterLastPass[editsAfterLastPass.length - 1].seq)) sig.push({ kind: 'edits-after-check', text: `${editsAfterLastPass.length} edit${editsAfterLastPass.length > 1 ? 's' : ''} after the last passing check at step ${lastPass!.seq + 1}.`, eventIds: editsAfterLastPass.map((e) => e.id), certainty: 'Recorded' });
    if (unopened.length) {
      const n = unopened.reduce((x, u) => x + u.dependents.length, 0);
      sig.push({ kind: 'unopened-dependents', text: `${n} file${n > 1 ? 's' : ''} import${n === 1 ? 's' : ''} ${unopened.map((u) => basename(u.file)).join(', ')} and ${n > 1 ? 'were' : 'was'} never opened.`, eventIds: [], certainty: 'Derived' });
    }
    for (const head of decisions?.abandoned.filter((d) => d.taskId === task.id && (d.abandoned!.status === 'kept' || d.abandoned!.status === 'partly') && !d.abandoned!.laterCleaned) || []) {
      const lines = head.abandoned!.leftovers.reduce((n, l) => n + l.keptAdded.length + l.stillRemoved.length, 0);
      sig.push({ kind: 'abandoned-leftovers', text: `Abandoned “${trimQuote(head.title)}” but ${lines ? `${lines} changed line${lines > 1 ? 's were' : ' was'}` : 'its changes were'} still there when it started again.`, eventIds: [head.abandoned!.eventId], certainty: 'Derived' });
    }
    const hidden = claims.filter((c) => c.kind === 'file' && c.status === 'unverified' && c.certainty === 'Unknown');
    if (hidden.length) sig.push({ kind: 'hidden-edits', text: `${hidden.length} claimed change${hidden.length > 1 ? 's' : ''} came from a script or command the log can’t replay, so the diff isn’t available.`, eventIds: [], certainty: 'Unknown' });
    const unread = changed.filter((f) => !f.readFirst && f.op === 'edit' && !f.scripted);
    if (unread.length) sig.push({ kind: 'unread-edit', text: `Edited ${unread.map((f) => basename(f.display)).slice(0, 3).join(', ')}${unread.length > 3 ? ` and ${unread.length - 3} more` : ''} without reading ${unread.length > 1 ? 'them' : 'it'} first.`, eventIds: unread.flatMap((f) => f.eventIds.slice(0, 1)), certainty: 'Recorded' });
    const unv = claims.filter((c) => c.status === 'unverified' || c.status === 'partly');
    if (unv.length) sig.push({ kind: 'unverified-claims', text: `${unv.length} of ${claims.length} claims can’t be fully confirmed from the log.`, eventIds: [], certainty: 'Derived' });
    if (!task.report && codeChanged) sig.push({ kind: 'no-report', text: 'The agent changed code but never summarized what it did.', eventIds: [], certainty: 'Recorded' });
    const errs = events.filter((e) => e.status === 'error');
    if (errs.length) sig.push({ kind: 'errors', text: `${errs.length} step${errs.length > 1 ? 's' : ''} errored (first at step ${errs[0].seq + 1}).`, eventIds: errs.map((e) => e.id), certainty: 'Recorded' });
    const dead = s.findings.filter((f) => f.kind === 'dead-end' && f.startSeq >= task.startSeq && f.endSeq <= task.endSeq);
    if (dead.length) sig.push({ kind: 'dead-end', text: dead.map((d) => d.title).join('; ') + '.', eventIds: dead.flatMap((d) => d.eventIds), certainty: 'Derived' });
    sig.sort((a, b) => SIGNAL[b.kind].weight - SIGNAL[a.kind].weight);

    const top = sig[0] ? SIGNAL[sig[0].kind].weight : 0;
    const score = Math.min(100, top + sig.slice(1).reduce((x, g) => x + Math.round(SIGNAL[g.kind].weight / 10), 0));
    const level: Level = top >= 75 ? 'blocking' : top >= 35 ? 'look' : top > 0 ? 'low' : 'clear';

    const verdict = verdictFor(sig, codeChanged, lastCheck, claims);
    const chips = ['Recorded: edits, reads and runs'];
    if (claims.length || weakened.length) chips.push('Derived: claim and test checks');
    if (unopened.length || dependents) chips.push('Derived: imports found by text scan');
    if (codeChanged) chips.push('Unknown: which tests cover this change');

    return { task, asked: task.prompt?.text || '', said: task.report || null, claims, changed, reads, checks, lastEditSeq, lastCheck, lastCheckOk: lastCheck ? ct.ok(lastCheck) : null, editsAfterLastPass, weakened, unopened, signals: sig, score, level, verdict, chips };
  });

  const ranked = [...tasks].sort((a, b) => b.score - a.score || a.task.index - b.task.index);
  const all = tasks.flatMap((t) => t.claims);
  const totals = {
    claims: all.length,
    verified: all.filter((c) => c.status === 'verified').length,
    partly: all.filter((c) => c.status === 'partly').length,
    unverified: all.filter((c) => c.status === 'unverified').length,
    contradicted: all.filter((c) => c.status === 'contradicted').length,
    blocking: tasks.filter((t) => t.level === 'blocking').length,
    look: tasks.filter((t) => t.level === 'look').length,
  };
  const headline = !tasks.length
    ? 'The agent only answered questions in this session. Nothing changed, so there is nothing to weigh.'
    : totals.blocking
      ? `Not yet. ${totals.blocking === 1 ? 'One task has' : `${totals.blocking} tasks have`} a blocking issue${totals.look ? `, and ${totals.look} more ${totals.look === 1 ? 'is' : 'are'} worth a look` : ''}.`
      : totals.look
        ? `No blockers, but ${totals.look === 1 ? 'one task is' : `${totals.look} tasks are`} worth a look before you trust ${totals.look === 1 ? 'it' : 'them'}.`
        : 'The log backs up what the agent said it did. That is not the same as the code being correct.';
  return { tasks, answered, ranked, totals, headline };
}

function verdictFor(sig: Signal[], codeChanged: boolean, lastCheck: TraceEvent | null, claims: Claim[]): string {
  const k = sig[0]?.kind;
  if (k === 'contradicted') return 'What it said doesn’t match what it did.';
  if (k === 'check-failed') return 'The change ends on a failing check.';
  if (k === 'tests-weakened') return 'The tests got weaker. A pass here proves less than it did.';
  if (k === 'never-passed') return 'It kept trying, and the check never passed.';
  if (k === 'no-check') return 'Changed code, then stopped without checking it.';
  if (k === 'edits-after-check') return 'It checked, then kept editing. The final version wasn’t checked.';
  if (k === 'unopened-dependents') return 'Checked, but code that depends on the change was never opened.';
  if (k === 'abandoned-leftovers') return 'It dropped an approach without taking all of it back.';
  if (k === 'hidden-edits') return 'Some changes happened in scripts, so the log can’t show them.';
  if (!codeChanged) return claims.length ? 'Nothing changed in code. The claims are about commands and answers.' : 'Nothing changed in code.';
  if (lastCheck) return 'Checked after the last change, and the check passed.';
  return 'Nothing stands out in the log.';
}

const plural2 = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const trimQuote = (t: string) => (t.length > 90 ? t.slice(0, 87) + '…' : t);

function isSideEffect(s: Session, v: { path: string; v: number }): boolean {
  const f = s.files.find((x) => x.path === v.path);
  return !!f?.versions[v.v]?.sideEffect;
}

function changedFiles(s: Session, task: Task): ChangedFile[] {
  const ids = new Set(task.eventIds);
  const out = new Map<string, ChangedFile>();
  for (const f of s.files) {
    const vers = f.versions.filter((v) => v.eventId && ids.has(v.eventId) && v.kind !== 'baseline' && !v.sideEffect);
    if (!vers.length) continue;
    const first = vers[0];
    const readBefore = f.readIds.some((rid) => (s.byId.get(rid)?.seq ?? Infinity) < first.seq);
    const display = displayPath(s, f.path);
    const op = vers.some((v) => v.kind === 'delete') ? 'delete' : vers[0].kind === 'create' || f.created ? 'create' : 'edit';
    out.set(f.path, {
      path: f.path,
      display,
      op,
      added: vers.reduce((x, v) => x + v.added, 0),
      removed: vers.reduce((x, v) => x + v.removed, 0),
      eventIds: [...new Set(vers.map((v) => v.eventId!))],
      readFirst: op === 'create' || readBefore,
      scripted: vers.every((v) => v.content == null && v.approx),
      isTest: isTestPath(display),
      undone: vers.some((v) => v.deadEnd),
    });
  }
  return [...out.values()].sort((a, b) => b.added + b.removed - (a.added + a.removed));
}

/** Claim labels come from the shared vocabulary in @atv/model. */
export const RECEIPT = CLAIM;

