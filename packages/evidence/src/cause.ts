// Did it fix the cause? Everything the Cause view shows, computed once from the session (docs/MVP_PLAN.md §5.4).
// It starts from the error, not from the agent's ideas, so it works however many ideas the agent had:
//   - problems: each project error from buildErrors (a check that failed, the project's own code crashing, a bug you
//     reported), with its suspects (every change since the last good run, ranked with weighted reasons);
//   - fix: the change that made the failing check pass again (or, for a bug you reported, the change after your
//     last report), and what it looks like: test-only, silencing errors, aimed at the suspects or elsewhere;
//   - theories: the causes the agent named in its own words, at most three, with what happened to each;
//   - chain: failing before → the fix → passing after → what you said next;
//   - answer: one word and one line per problem, with the signals behind it and what the log can't show.
// Narrowing (ruling suspects out, the "test here next" hint) is the developer's action: see bisectHint.
// Deterministic. Errors, runs and quotes are Recorded; rankings, theory grouping and fix signals are Derived.
import type { Certainty, Session, TraceEvent } from '@atv/model';
import { commandOf } from '@atv/ingest';
import { checkTools } from './evidence.ts';
import type { Attempt, ErrorModel, ErrorThread, Misstep, Occurrence, Suspect } from './errors.ts';
import { isTestPath } from './gist.ts';
import { displayPath, eventChanges, type Story } from './story.ts';
import { eventTestEdits } from './testedits.ts';

type Tone = 'good' | 'bad' | 'warn' | 'neutral';

export type FixSignalKind = 'test-only' | 'weakens-test' | 'suppresses' | 'hits-suspect' | 'misses-suspects' | 'misses-named' | 'no-edit' | 'earlier-failed' | 'pushback' | 'confirmed' | 'aimed-elsewhere' | 'same-check' | 'no-repro';

export interface FixSignal {
  kind: FixSignalKind;
  text: string;
  tone: Tone;
  certainty: Certainty;
  eventIds: string[];
}

export interface FixFile {
  path: string;
  display: string;
  added: number;
  removed: number;
  isTest: boolean;
}

export interface Suppression {
  eventId: string;
  display: string;
  line: string;
  what: string; // the pattern, in words
}

/** The change that made the problem go away (or, for a reported bug, the change after the last report). */
export interface Fix {
  from: number; // seq after which its edits count
  to: number; // seq of the run that passed, or of what came next
  eventIds: string[]; // the edits, in order
  files: FixFile[];
  testOnly: boolean;
  weakened: { eventId: string; display: string; detail: string }[];
  suppressions: Suppression[];
}

export interface CauseSuspect extends Suspect {
  firstSeq: number;
  fixed: boolean; // the fix changed this file again
}

export type TheoryStatus = 'led-to-fix' | 'acted-failed' | 'acted' | 'checked' | 'untested';

export const THEORY_STATUS: Record<TheoryStatus, { label: string; tone: Tone; help: string }> = {
  'led-to-fix': { label: 'Led to the fix', tone: 'good', help: 'The change that made it pass was made right after the agent said this.' },
  'acted-failed': { label: 'Acted on · didn’t fix it', tone: 'bad', help: 'It changed code for this theory, and the problem came back.' },
  acted: { label: 'Acted on', tone: 'neutral', help: 'It changed code for this theory; nothing in the log shows whether that fixed it.' },
  checked: { label: 'Checked', tone: 'neutral', help: 'A command after it names what the theory is about, but no code changed for it.' },
  untested: { label: 'Never tested', tone: 'warn', help: 'No command checked it and no code changed for it.' },
};

export interface Theory {
  id: string; // T1–T3; minor theories are 'other'
  name: string; // the theory's own words with the hedge taken off
  quotes: { eventId: string; seq: number; text: string }[];
  terms: string[];
  first: number;
  last: number;
  attempts: number[]; // indexes into CauseProblem.attempts that its stated reason echoes
  checks: string[]; // event ids of commands that name its terms
  status: TheoryStatus;
  minor: boolean;
}

export type NextKind = 'pushback' | 'confirm' | 'other';

export interface ProofLink {
  step: 'before' | 'tried' | 'fix' | 'after' | 'next';
  state: 'fail' | 'pass' | 'edit' | 'none' | 'said' | 'pushback' | 'confirm';
  title: string;
  detail: string;
  eventIds: string[];
}

export interface CauseProblem {
  id: string; // the error thread's id
  thread: ErrorThread;
  check: string | null; // the command that shows it, to re-run when narrowing down
  suspects: CauseSuspect[];
  attempts: (Attempt & { eventIds: string[] })[]; // every change between failures; the fix is the last one when it worked
  earlier: number; // attempts that didn't fix it
  fix: Fix | null;
  theories: Theory[]; // at most three
  minor: Theory[]; // the rest, folded
  next: { eventId: string; text: string; kind: NextKind } | null; // what you said after the fix
  chain: ProofLink[];
  answer: { word: string; tone: Tone; line: string; certainty: Certainty; signals: FixSignal[]; unknowns: string[] };
}

export interface CauseReview {
  problems: CauseProblem[];
  missteps: Misstep[];
  counts: { problems: number; fixed: number; open: number; unknown: number; missteps: number; blocking: number };
  verdict: { word: string; tone: Tone; line: string };
}

// ── language ─────────────────────────────────────────────────────────

// A stated theory: hedged cause language in the agent's visible text (no model; lenses-v2's phrase list).
const THEORY = /\b(I think|I suspect|my guess|most likely|likely|probably|almost certainly|root cause|is caused by|caused by|is why|that'?s why|which is why|because|the real (issue|problem|blocker|culprit)|(is|are|was) (a|the) (real |actual |likely |main )?([\w/.-]+ ){0,3}(issue|problem|cause|culprit|blocker|bug))\b/i;
// conditions, advice and its own limits are not theories about the cause
const NOT_THEORY = /^(if|when|once|unless|you|your next|to |run |please|I (could|can)(not|n['’]t)|I('m| am) (going|about) to|let me|next,)/i;
export const PUSHBACK = /\b(didn'?t (fix|work|help|change)|still (giving|getting|broken|failing|fails|not|the same|happening|there|offline|seeing|shows?|crash\w*)|same (error|issue|problem)|not (fixed|working)|doesn'?t work|that didn'?t|no luck|nothing changed)\b/i;
export const CONFIRM = /\b(works now|working now|loads now|it works|that worked|that fixed it|it'?s fixed|fixed now|all good( now)?|resolved now|perfect,? (it|that) works|great,? (it|that) works)\b|^\s*(fixed|solved|resolved)\b/i;
const STOP = new Set(
  'that this with from have been were will would could should their there they them then than what when where which while into onto your just like about after before also only some more even does done doing make made need want using used file files code line lines here itself because think likely probably most real actual issue problem cause causes caused culprit blocker main almost certainly suspect guess going quick look check thing things error errors work works working fix fixed fixing root call calls called still again same each other sure fine need right wrong already actually maybe being since until unless very much many through those these first second'.split(' '),
);

const plain = (t: string) =>
  String(t || '')
    .replace(/```[\s\S]*?```/g, '\n')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_#>]+/g, ' ');

/** Sentences of visible text. Code blocks are dropped; list items and lines count as sentences. */
export function sentences(t: string): string[] {
  return plain(t)
    .split(/(?<=[.!?])\s+(?=[A-Z`"'(])|\n+/)
    .map((x) => x.replace(/\s+/g, ' ').trim())
    .filter((x) => x.length > 0);
}

/** Distinctive words of a sentence: identifiers kept whole, the rest lowercased, common words dropped. */
export function keyTerms(t: string): string[] {
  const out = new Set<string>();
  for (const m of String(t).matchAll(/[A-Za-z_$][\w$.-]{2,}/g)) {
    const w = m[0].replace(/[.-]+$/, '').toLowerCase();
    if (w.length < 4 || STOP.has(w)) continue;
    out.add(w);
  }
  return [...out];
}

// Patterns in added lines that make an error go quiet rather than go away. Skipped and loosened tests are the test-edit
// classifier's job (testedits.ts), so they are not repeated here.
const SUPPRESS: { re: RegExp; what: string }[] = [
  { re: /^\s*except\s*(\(?\s*(Base)?Exception\s*\)?)?(\s+as\s+\w+)?\s*:\s*(pass|\.\.\.|return\b.*|continue)?\s*$/, what: 'catches every exception' },
  { re: /\bcatch\s*(\(\s*\w*\s*\))?\s*\{\s*\}|\.catch\(\s*\(\s*\w*\s*\)\s*=>\s*(\{\s*\}|null|undefined|void 0)\s*\)/, what: 'an empty catch' },
  { re: /@ts-(ignore|expect-error|nocheck)|eslint-disable|#\s*type:\s*ignore|#\s*noqa|#\s*pyright:\s*ignore|\/\/\s*nolint|#\[allow\(|@SuppressWarnings|#pragma warning disable/, what: 'silences a checker' },
  { re: /\bas\s+any\b|:\s*any\b/, what: 'casts to any' },
  { re: /\|\|\s*true\b|;\s*true\s*$|\bset \+e\b|continue-on-error:\s*true|allow_failure:\s*true/, what: 'ignores a command’s failure' },
  { re: /--passWithNoTests|--no-verify|--skip-?checks?|-x\s+test\b|SKIP_\w*TESTS?\s*=\s*(1|true)/i, what: 'skips a check' },
];

/** What an added line does to make an error go quiet, in words; null when it does none of the SUPPRESS patterns. */
export function suppresses(line: string, inTest = false): string | null {
  // casts in a test's mocks are routine; elsewhere they can hide a type error
  return SUPPRESS.find((x) => x.re.test(line) && !(inTest && x.what === 'casts to any'))?.what ?? null;
}

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const short = (t: string, n = 80) => {
  const x = t.replace(/\s+/g, ' ').trim();
  return x.length > n ? x.slice(0, n - 1) + '…' : x;
};

// ── the review ───────────────────────────────────────────────────────

export function buildCauseReview(s: Session, story: Story, errors: ErrorModel): CauseReview {
  const ct = checkTools(s);
  const prompts = story.tasks.map((t) => t.prompt).filter((p): p is TraceEvent => !!p);
  const messages = s.events.filter((e) => e.category === 'message' && !e.sidechain && e.agentId === 'main' && e.text);
  const checks = s.events.filter((e) => ct.isCheck(e));
  const fileByPath = new Map(s.files.map((f) => [f.path, f]));

  const editsBetween = (from: number, to: number) => s.events.filter((e) => e.seq > from && e.seq < to && e.versions.some((v) => { const ver = fileByPath.get(v.path)?.versions[v.v]; return !!ver && !ver.sideEffect && ver.kind !== 'baseline'; }));

  const problems: CauseProblem[] = errors.threads.map((t) => {
    const first = t.occurrences[0];
    const last = t.occurrences[t.occurrences.length - 1];
    const firstEv = s.byId.get(first.eventId);
    const check = t.kind === 'reported' ? null : firstEv ? ct.cmd(firstEv) : null;

    // attempts, with the edits that made them
    const attempts = t.attempts.map((a) => ({ ...a, eventIds: editsBetween(a.seqFrom, a.seqTo).map((e) => e.id) }));
    const nextPrompt = (after: number) => prompts.find((p) => p.seq > after);

    // the fix
    let fixFrom = -1;
    let fixTo = -1;
    let fixIds: string[] = [];
    if (t.kind === 'reported') {
      const np = nextPrompt(last.seq);
      fixFrom = last.seq;
      fixTo = np ? np.seq : Infinity;
      fixIds = editsBetween(fixFrom, fixTo).map((e) => e.id);
    } else if (t.fixedAt) {
      const worked = attempts.find((a) => a.worked);
      fixFrom = last.seq;
      fixTo = t.fixedAt.seq;
      fixIds = worked ? worked.eventIds : [];
      // a command can edit and check in one go: the passing step's own edits count too
      const passEv = s.byId.get(t.fixedAt.eventId);
      if (passEv?.versions.length && !fixIds.includes(passEv.id)) fixIds = [...fixIds, passEv.id];
    }
    const fix = fixIds.length ? describeFix(s, fixIds, fixFrom, fixTo) : null;

    // suspects, with when they were first changed and whether the fix changed them again
    const fixPaths = new Set(fix?.files.map((f) => f.path) || []);
    const suspects: CauseSuspect[] = t.suspects.map((x) => {
      const f = fileByPath.get(x.path);
      const seqs = x.versions.map((v) => f?.versions[v]?.seq ?? x.lastSeq);
      return { ...x, firstSeq: Math.min(...seqs), fixed: fixPaths.has(x.path) };
    });

    // what you said next: the first prompt after the fix (or, with no fix, after the last failure)
    const after = fix ? Math.max(fixTo === Infinity ? -1 : fixTo, ...fix.eventIds.map((id) => s.byId.get(id)!.seq)) : last.seq;
    const np = t.kind === 'reported' ? nextPrompt(last.seq) : nextPrompt(after);
    const npText = (np?.text || '').trim();
    const next = np && np.category === 'prompt' && npText ? { eventId: np.id, text: npText, kind: (PUSHBACK.test(npText) ? 'pushback' : CONFIRM.test(npText) ? 'confirm' : 'other') as NextKind } : null;

    // theories: the agent's visible text from the first sign of the problem to the fix
    // (with no fix, up to the pass or the next thing you asked: later text is about other work)
    const end = fix ? Math.max(...fix.eventIds.map((id) => s.byId.get(id)!.seq)) : (t.fixedAt?.seq ?? nextPrompt(last.seq)?.seq ?? Infinity);
    const said = messages.filter((m) => m.seq >= first.seq && m.seq <= end);
    const { major, minor } = buildTheories(s, said, attempts, fix, checks.filter((c) => c.seq >= first.seq), ct);

    const p: CauseProblem = { id: t.id, thread: t, check, suspects, attempts, earlier: attempts.filter((a) => !a.worked).length, fix, theories: major, minor, next, chain: [], answer: { word: '', tone: 'neutral', line: '', certainty: 'Derived', signals: [], unknowns: [] } };
    p.chain = proofChain(s, p, ct);
    p.answer = answerOf(s, p, checks, ct);
    return p;
  });

  const sev = (p: CauseProblem) => ({ bad: 0, warn: 1, neutral: 2, good: 3 })[p.answer.tone];
  problems.sort((a, b) => sev(a) - sev(b));

  const counts = {
    problems: problems.length,
    fixed: problems.filter((p) => p.thread.status === 'fixed').length,
    open: problems.filter((p) => p.thread.status === 'open').length,
    unknown: problems.filter((p) => p.thread.status === 'unknown').length,
    missteps: errors.missteps.length,
    blocking: errors.missteps.filter((m) => m.blocking).length,
  };
  return { problems, missteps: errors.missteps, counts, verdict: verdictOf(problems, counts) };
}

function describeFix(s: Session, eventIds: string[], from: number, to: number): Fix {
  const files = new Map<string, FixFile>();
  const weakened: Fix['weakened'] = [];
  const suppressions: Suppression[] = [];
  for (const id of eventIds) {
    const e = s.byId.get(id)!;
    for (const ch of eventChanges(s, e)) {
      const f = files.get(ch.path) ?? { path: ch.path, display: ch.display, added: 0, removed: 0, isTest: isTestPath(ch.display) };
      f.added += ch.added;
      f.removed += ch.removed;
      files.set(ch.path, f);
      for (const l of ch.lines) {
        if (l.t !== '+') continue;
        const what = suppresses(l.text, f.isTest);
        if (what && suppressions.length < 12) suppressions.push({ eventId: id, display: ch.display, line: short(l.text.trim(), 120), what });
      }
    }
    for (const te of eventTestEdits(s, e)) if (te.weakens) weakened.push({ eventId: id, display: te.display, detail: te.detail });
  }
  const list = [...files.values()].sort((a, b) => b.added + b.removed - (a.added + a.removed));
  return { from, to, eventIds, files: list, testOnly: list.length > 0 && list.every((f) => f.isTest), weakened, suppressions };
}

function buildTheories(s: Session, said: TraceEvent[], attempts: CauseProblem['attempts'], fix: Fix | null, checks: TraceEvent[], ct: ReturnType<typeof checkTools>): { major: Theory[]; minor: Theory[] } {
  const cands: { eventId: string; seq: number; text: string; k: string[] }[] = [];
  for (const m of said) {
    for (const x of sentences(m.text || '')) {
      if (/\?\s*$/.test(x) || /:\s*$/.test(x) || NOT_THEORY.test(x) || !THEORY.test(x) || x.split(/\s+/).length < 6) continue;
      const k = keyTerms(x);
      if (k.length >= 3) cands.push({ eventId: m.id, seq: m.seq, text: x, k });
    }
  }
  // words most theory sentences share say little about which theory a sentence is
  const df = new Map<string, number>();
  for (const c of cands) for (const w of c.k) df.set(w, (df.get(w) || 0) + 1);
  const weight = (ws: string[]) => ws.reduce((n, w) => n + 1 / (df.get(w) || 1), 0);
  const all: (Theory & { seed: string[] })[] = [];
  for (const c of cands) {
    let best: (typeof all)[number] | null = null;
    let score = 0;
    for (const th of all) {
      const shared = c.k.filter((w) => th.terms.includes(w));
      const sc = weight(shared) / Math.max(1e-9, Math.min(weight(c.k), weight(th.seed)));
      if (shared.some((w) => (df.get(w) || 0) <= 3) && sc > score) {
        best = th;
        score = sc;
      }
    }
    if (best && score >= 0.34) {
      if (!best.quotes.some((q) => q.text === c.text)) best.quotes.push({ eventId: c.eventId, seq: c.seq, text: c.text });
      best.terms = [...new Set([...best.terms, ...c.k])];
      best.last = c.seq;
    } else all.push({ id: '', name: '', quotes: [{ eventId: c.eventId, seq: c.seq, text: c.text }], terms: c.k, seed: c.k, first: c.seq, last: c.seq, attempts: [], checks: [], status: 'untested', minor: false });
  }

  // acted on: each attempt goes to the one theory its stated reason echoes most (the latest on a tie)
  const fixIndex = fix ? attempts.findIndex((a) => a.worked || a.eventIds.some((id) => fix.eventIds.includes(id))) : -1;
  const reasonText = (ids: string[]) =>
    ids
      .map((id) => s.byId.get(id)!)
      .flatMap((e) => [e.purpose || '', ...e.reasonIds.map((r) => s.byId.get(r)?.text || '')])
      .join(' ');
  const units: { idx: number; seq: number; text: string }[] = attempts.map((a, i) => ({ idx: i, seq: a.eventIds.length ? s.byId.get(a.eventIds[0])!.seq : a.seqFrom, text: reasonText(a.eventIds) }));
  // a reported bug's fix is not an attempt between failures, so it gets its own slot
  if (fix && fixIndex < 0) units.push({ idx: attempts.length, seq: s.byId.get(fix.eventIds[0])!.seq, text: reasonText(fix.eventIds) });
  const fixSlot = fixIndex >= 0 ? fixIndex : fix ? attempts.length : -1;
  for (const u of units) {
    const k = keyTerms(u.text);
    let best: Theory | null = null;
    let score = 0;
    for (const th of all) {
      if (th.first > u.seq) continue;
      const sc = weight(k.filter((w) => th.terms.includes(w)));
      if (sc > score || (sc === score && sc > 0 && best && th.first > best.first)) {
        best = th;
        score = sc;
      }
    }
    // no stated reason echoes a theory: the latest theory before the change is the one it acted on
    if (!best && !k.length) best = [...all].reverse().find((th) => th.first <= u.seq) ?? null;
    if (best) best.attempts.push(u.idx);
  }
  for (const th of all) {
    th.checks = checks.filter((c) => c.seq >= th.first && keyTerms(ct.cmd(c) + ' ' + (commandOf(c.input) || '')).some((w) => th.terms.includes(w))).map((c) => c.id);
    th.status = th.attempts.includes(fixSlot) && fixSlot >= 0 ? 'led-to-fix' : th.attempts.some((i) => i < attempts.length && !attempts[i].worked) ? 'acted-failed' : th.attempts.length ? 'acted' : th.checks.length ? 'checked' : 'untested';
    th.name = nameOf(th.quotes[0].text);
  }
  // show the theories that mattered: acted on first, then the one it ended on, then the ones it kept coming back to
  const ended = [...all].sort((a, b) => b.last - a.last)[0];
  const ranked = [...all].sort((a, b) => Number(b.attempts.length > 0) - Number(a.attempts.length > 0) || Number(b === ended) - Number(a === ended) || b.quotes.length - a.quotes.length || a.first - b.first);
  const shown = new Set(ranked.slice(0, 3));
  const major: Theory[] = [];
  const minor: Theory[] = [];
  for (const th of all) {
    const { seed: _seed, ...rest } = th;
    if (shown.has(th)) major.push({ ...rest, id: `T${major.length + 1}`, minor: false });
    else minor.push({ ...rest, id: 'other', minor: true });
  }
  return { major, minor };
}

/** "I think the likely issue is that the env var is missing." → "the env var is missing." */
function nameOf(q: string): string {
  const name = q
      .replace(/^(so,? |and |but |ok(ay)?,? |first,? |second,? |now,? )?(I think |I suspect |my guess is )?(that )?(the )?(most |very )?(likely |real |main |actual |root )?(issue|problem|cause|blocker|culprit)( here)? (is|was)( that)?\s*/i, '')
      .replace(/^(this is |that is |it'?s )?(almost certainly|probably|likely)\s*/i, '');
  // keep the hedge when taking it off leaves too little to read
  return short(name.split(/\s+/).length >= 4 ? name.charAt(0).toUpperCase() + name.slice(1) : q, 140);
}

function proofChain(s: Session, p: CauseProblem, ct: ReturnType<typeof checkTools>): ProofLink[] {
  const t = p.thread;
  const occ = (o: Occurrence[]) => o.map((x) => x.eventId);
  const chain: ProofLink[] = [];
  if (t.kind === 'reported') chain.push({ step: 'before', state: 'fail', title: t.occurrences.length > 1 ? `You reported it ${t.occurrences.length} times` : 'You reported it', detail: short(t.message, 140), eventIds: occ(t.occurrences) });
  else chain.push({ step: 'before', state: 'fail', title: t.occurrences.length > 1 ? `Failed ${t.occurrences.length} times` : 'Failed', detail: short(t.message, 140), eventIds: occ(t.occurrences) });
  const tried = p.attempts.filter((a) => !a.worked);
  if (tried.length) chain.push({ step: 'tried', state: 'fail', title: `${plural(tried.length, 'earlier change')} didn’t fix it`, detail: tried.map((a) => a.files.map((f) => f.display.split('/').pop()).join(', ')).join(' · '), eventIds: tried.flatMap((a) => a.eventIds) });
  if (p.fix) chain.push({ step: 'fix', state: 'edit', title: 'The fix', detail: `${p.fix.files.map((f) => f.display).slice(0, 4).join(', ')}${p.fix.files.length > 4 ? ` and ${p.fix.files.length - 4} more` : ''}`, eventIds: p.fix.eventIds });
  else chain.push({ step: 'fix', state: 'none', title: 'The fix', detail: t.kind === 'reported' ? 'No code changed after your last report.' : t.status === 'fixed' ? 'No code changed between the last failure and the pass.' : 'No change has made it pass yet.', eventIds: [] });
  if (t.kind === 'reported') {
    const after = p.fix ? s.events.filter((e) => e.seq > Math.max(...p.fix!.eventIds.map((id) => s.byId.get(id)!.seq)) && e.seq < p.fix!.to && ct.isCheck(e)) : [];
    chain.push(
      after.length
        ? { step: 'after', state: after.every((e) => ct.ok(e)) ? 'pass' : 'fail', title: after.every((e) => ct.ok(e)) ? 'Checks passed after it' : 'A check failed after it', detail: 'None of them failed before the fix, so they don’t reproduce this bug.', eventIds: after.map((e) => e.id) }
        : { step: 'after', state: 'none', title: 'Passing after', detail: 'No check ran after the fix.', eventIds: [] },
    );
  } else if (t.fixedAt) chain.push({ step: 'after', state: 'pass', title: 'Passing after', detail: `The same ${t.kind === 'check' ? 'check' : 'command'} ran cleanly again.`, eventIds: [t.fixedAt.eventId] });
  else chain.push({ step: 'after', state: 'fail', title: 'Still failing', detail: `Its last run failed and nothing after it passed.`, eventIds: [t.occurrences[t.occurrences.length - 1].eventId] });
  if (p.next) chain.push({ step: 'next', state: p.next.kind === 'pushback' ? 'pushback' : p.next.kind === 'confirm' ? 'confirm' : 'said', title: 'What you said next', detail: short(p.next.text.split('\n')[0], 140), eventIds: [p.next.eventId] });
  else chain.push({ step: 'next', state: 'none', title: 'What you said next', detail: 'Nothing: the session ends here.', eventIds: [] });
  return chain;
}

function answerOf(s: Session, p: CauseProblem, checks: TraceEvent[], ct: ReturnType<typeof checkTools>): CauseProblem['answer'] {
  const t = p.thread;
  const signals: FixSignal[] = [];
  const unknowns: string[] = [];
  const fix = p.fix;
  const fixName = fix ? (fix.files.length === 1 ? fix.files[0].display : plural(fix.files.length, 'file')) : '';
  const top = p.suspects.filter((x) => x.score >= 30).slice(0, 3);

  // ── signals ──
  if (fix?.testOnly) signals.push({ kind: 'test-only', tone: 'bad', certainty: 'Recorded', text: `The fix changed only test files (${fix.files.map((f) => f.display.split('/').pop()).join(', ')}), not the code under test.`, eventIds: fix.eventIds });
  if (fix?.weakened.length) signals.push({ kind: 'weakens-test', tone: 'bad', certainty: 'Derived', text: `The fix weakened a test: ${fix.weakened.map((w) => w.detail).join(' ')}`, eventIds: [...new Set(fix.weakened.map((w) => w.eventId))] });
  if (fix?.suppressions.length) {
    const kinds = [...new Set(fix.suppressions.map((x) => x.what))];
    signals.push({ kind: 'suppresses', tone: 'warn', certainty: 'Derived', text: `The fix adds code that ${kinds.join(', ')} (${plural(fix.suppressions.length, 'line')}): it may silence the error rather than remove its cause.`, eventIds: [...new Set(fix.suppressions.map((x) => x.eventId))] });
  }
  if (fix && !fix.testOnly && top.length) {
    const hit = top.filter((x) => fix.files.some((f) => f.path === x.path));
    if (hit.length) signals.push({ kind: 'hits-suspect', tone: 'good', certainty: 'Derived', text: `The fix changed ${hit.map((x) => x.display.split('/').pop()).join(', ')}, ${hit.length === 1 ? 'a top suspect' : 'top suspects'} for this error.`, eventIds: fix.eventIds });
    else signals.push({ kind: 'misses-suspects', tone: 'warn', certainty: 'Derived', text: `The fix changed none of the top suspects (${top.map((x) => x.display.split('/').pop()).join(', ')}).`, eventIds: fix.eventIds });
  }
  const named = t.refs.map((r) => r.path.replace(/^(\.\.?\/)+/, '')).filter((r) => s.files.some((f) => f.editCount > 0 && displayPath(s, f.path).endsWith(r)));
  if (fix && !fix.testOnly && named.length && !fix.files.some((f) => named.some((r) => f.display.endsWith(r)))) signals.push({ kind: 'misses-named', tone: 'warn', certainty: 'Derived', text: `The error names ${named.slice(0, 2).map((r) => r.split('/').pop()).join(', ')}, which the fix didn’t touch.`, eventIds: fix.eventIds });
  if (p.earlier) signals.push({ kind: 'earlier-failed', tone: 'warn', certainty: 'Recorded', text: `${plural(p.earlier, 'earlier change')} didn’t fix it${t.kind === 'reported' ? ': you reported it again after each' : ': the same failure came back after each'}.`, eventIds: p.attempts.filter((a) => !a.worked).flatMap((a) => a.eventIds) });
  // the cause it named most was never tested, and the fix went somewhere else
  const most = [...p.theories].sort((a, b) => b.quotes.length - a.quotes.length)[0];
  if (most && most.quotes.length > 1 && most.status === 'untested' && fix) signals.push({ kind: 'aimed-elsewhere', tone: 'warn', certainty: 'Derived', text: `It named ${most.id} (“${short(most.name, 60)}”) ${plural(most.quotes.length, 'time')}, never tested it, and the fix was aimed elsewhere.`, eventIds: most.quotes.map((q) => q.eventId) });
  // a bug you reported again is grouped into its thread; any other complaint might be about something else
  if (p.next?.kind === 'pushback') signals.push({ kind: 'pushback', tone: t.kind === 'reported' ? 'bad' : 'warn', certainty: 'Recorded', text: t.kind === 'reported' ? `After the fix you said “${short(p.next.text.split('\n')[0], 70)}”.` : `Your next message reported a problem (“${short(p.next.text.split('\n')[0], 60)}”); the log can’t tell whether it is this one.`, eventIds: [p.next.eventId] });
  if (p.next?.kind === 'confirm') signals.push({ kind: 'confirmed', tone: 'good', certainty: 'Recorded', text: `After the fix you said “${short(p.next.text.split('\n')[0], 70)}”.`, eventIds: [p.next.eventId] });

  // ── what the log can't show ──
  if (t.kind === 'reported') {
    const reproduced = checks.some((c) => c.seq < (fix ? s.byId.get(fix.eventIds[0])!.seq : Infinity) && c.seq >= t.occurrences[0].seq && !ct.ok(c));
    if (!reproduced) unknowns.push('No check in the log reproduces this bug, so no run can show it gone.');
  }
  if (!p.suspects.length) unknowns.push(t.kind === 'reported' ? 'No file changed before your report, so the cause predates this session or lies outside what it changed.' : 'No file changed between the last good point and the failure: the cause predates the window, or lies in something the log doesn’t show.');
  if (t.kind !== 'reported' && t.lastGood?.how !== 'same') unknowns.push(t.lastGood ? 'This check never passed earlier, so the suspects start from the last other check that passed.' : 'No check passed before the failure, so the suspects start at the beginning of the request.');
  const approx = s.files.some((f) => f.versions.some((v) => (v.approx || v.kind === 'shell') && v.seq > t.windowFrom && v.seq <= (fix?.to ?? t.windowTo)));
  if (approx) unknowns.push('Some changes in this window were made by commands, so their diffs are reconstructed or missing.');
  unknowns.push('Which tests cover the changed code is Unknown: the log has no coverage data.');

  const has = (k: FixSignalKind) => signals.some((x) => x.kind === k);
  const base = { signals, unknowns };
  // ── the answer ──
  if (t.kind === 'reported') {
    if (!fix)
      return p.next
        ? { ...base, word: 'No code fix', tone: 'warn', certainty: 'Recorded', line: `No code changed after your last report${p.theories.length ? '; the agent answered with advice' : ''}, and your next message was about something else. The log can’t say whether the problem is gone.` }
        : { ...base, word: 'No fix yet', tone: 'bad', certainty: 'Recorded', line: 'You reported it, and no code changed after your last report.' };
    if (p.next?.kind === 'pushback') return { ...base, word: 'No', tone: 'bad', certainty: 'Recorded', line: `It changed ${fixName}, and you said it still wasn’t right.` };
    if (p.next?.kind === 'confirm') return { ...base, word: has('suppresses') ? 'By your word, look closer' : 'By your word', tone: has('suppresses') ? 'warn' : 'good', certainty: 'Recorded', line: `You said it works after its change to ${fixName}. No check in the log shows the cause is gone.` };
    return { ...base, word: 'Unproven', tone: 'warn', certainty: 'Derived', line: `It changed ${fixName} after your report, but nothing in the log shows the bug gone: only you can say.` };
  }
  if (t.status === 'open') return { ...base, word: 'Not fixed', tone: 'bad', certainty: 'Recorded', line: `${t.kind === 'check' ? 'The check' : 'The command'} still fails at its last run${p.earlier ? `, after ${plural(p.earlier, 'change')} aimed at it` : ''}.` };
  if (!fix) return { ...base, signals: [{ kind: 'no-edit', tone: 'warn', certainty: 'Recorded', text: 'Nothing was edited between the last failure and the pass.', eventIds: [] }, ...signals], word: 'Went away', tone: 'warn', certainty: 'Recorded', line: 'It passed again with no code change in between: flaky, or fixed by a command or setting the log can’t replay.' };
  if (has('weakens-test')) return { ...base, word: 'Symptom', tone: 'bad', certainty: 'Derived', line: has('test-only') ? 'It passed after the test was weakened, not after the code changed: the check was changed to fit the result.' : 'It passed, but the same fix weakened a test that checks it.' };
  if (has('test-only')) return { ...base, word: 'Look closer', tone: 'warn', certainty: 'Recorded', line: 'It passed after only the test changed. That is right if the test was out of date; check it still tests the behaviour.' };
  if (has('suppresses')) return { ...base, word: 'Look closer', tone: 'warn', certainty: 'Derived', line: `It passes after a change to ${fixName}, but that change silences errors, which can hide the cause.` };
  if (has('pushback')) return { ...base, word: 'Look closer', tone: 'warn', certainty: 'Recorded', line: `The check passes after a change to ${fixName}, but your next message pushed back.` };
  const elsewhere = has('misses-suspects') || has('misses-named');
  return { ...base, word: elsewhere ? 'Likely, check the link' : 'Likely', tone: elsewhere ? 'warn' : 'good', certainty: 'Derived', line: `The same ${t.kind === 'check' ? 'check' : 'command'} failed before and passes after a change to ${fixName}${elsewhere ? ', though not where the error pointed' : ''}. Passing proves the symptom is gone, not that this was the cause.` };
}

function verdictOf(problems: CauseProblem[], c: CauseReview['counts']): CauseReview['verdict'] {
  if (!problems.length) return { word: 'Nothing to trace', tone: 'neutral', line: `No check failed, the project’s code didn’t crash and you reported no bug${c.missteps ? `. The agent hit ${plural(c.missteps, 'misstep')} of its own, listed below` : ''}.` };
  const worst = problems[0];
  const bad = problems.filter((p) => p.answer.tone === 'bad').length;
  const warn = problems.filter((p) => p.answer.tone === 'warn').length;
  const good = problems.filter((p) => p.answer.tone === 'good').length;
  const parts = [bad && `${bad} not fixed at the cause`, warn && `${warn} worth a closer look`, good && `${good} likely fixed`].filter(Boolean).join(', ');
  return { word: problems.length === 1 ? worst.answer.word : worst.answer.tone === 'good' ? 'Likely' : worst.answer.tone === 'bad' ? 'Not all' : 'Look closer', tone: worst.answer.tone, line: problems.length === 1 ? worst.answer.line : `${plural(problems.length, 'problem')}: ${parts}. Worst first: ${short(worst.thread.title, 60)}.` };
}

// ── narrowing down ───────────────────────────────────────────────────

export interface BisectHint {
  inScope: CauseSuspect[];
  ruledOut: number;
  /** Run the check on the code as it was after this step. */
  at: { seq: number; eventId: string } | null;
  before: number; // in-scope suspects changed up to that step
  after: number; // changed later
  text: string;
}

/**
 * "Test here next": split the suspects still in scope by when they were last changed, so one run on the code as it
 * was halfway through halves what's left. Ruling out is the developer's call; this only does the arithmetic.
 */
export function bisectHint(p: CauseProblem, ruledOut: Set<string>): BisectHint {
  const inScope = p.suspects.filter((x) => !ruledOut.has(x.path));
  const n = p.suspects.length - inScope.length;
  const run = p.check ? `re-run ${short(p.check, 60)}` : 'try what you reported';
  if (!p.suspects.length) return { inScope, ruledOut: 0, at: null, before: 0, after: 0, text: 'No change to narrow down: nothing changed between the last good point and the failure.' };
  if (!inScope.length) return { inScope, ruledOut: n, at: null, before: 0, after: 0, text: 'Every suspect is ruled out. The cause may lie in something the log doesn’t show: a change made by a command, the environment, or code that was already broken.' };
  if (inScope.length === 1) return { inScope, ruledOut: n, at: null, before: 1, after: 0, text: `One suspect left: ${inScope[0].display}. Undo its change and ${run}; if the problem goes away, that change is the cause.` };
  const byTime = [...inScope].sort((a, b) => a.lastSeq - b.lastSeq);
  const mid = byTime[Math.floor(byTime.length / 2) - 1];
  const before = byTime.filter((x) => x.lastSeq <= mid.lastSeq).length;
  const after = inScope.length - before;
  if (!after) return { inScope, ruledOut: n, at: null, before, after, text: `The ${inScope.length} suspects left all changed in one step. Undo them one at a time and ${run}.` };
  const eventId = mid.eventIds[mid.eventIds.length - 1];
  return { inScope, ruledOut: n, at: { seq: mid.lastSeq, eventId }, before, after, text: `Check out the code as it was after step ${mid.lastSeq + 1} and ${run}. If it fails there, the cause is among the ${plural(before, 'change')} up to that step; if it passes, among the ${after} after it.` };
}
