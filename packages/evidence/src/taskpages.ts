// The models behind the prototype task pages (#119): each page opens on one picture, and these are the facts the
// pictures draw. Deterministic, built on analyses that already exist:
//
//   requirementGrid  Feature (#120): one row per request, five cells: Built, Wired in, Tested, Passing, Agent's claim
//   bugLines         Debugging (#121): one lifeline per problem the code may still have, named by its request and the
//                    agent's own words, with what each agent action did to it (introduced, missed, tried, masked, fixed)
//   requestSpend     Cost (#123): spend per request, the share spent on work that was later undone, by kind of step
//
// Code review (#122) draws the merge review as it is (buildMergeReview). Certainty: rows and runs are Recorded; cells,
// effects and "likely introduced" are Derived; claims carry the certainty claim receipts gave them. Nothing here calls
// an LLM.
import { firstSentence } from '@atv/ingest';
import type { Certainty, Session, TraceEvent } from '@atv/model';
import { CONFIRM } from './cause.ts';
import type { SessionCost } from './cost.ts';
import type { ErrorModel, ErrorThread } from './errors.ts';
import type { Claim, Evidence, TaskEvidence } from './evidence.ts';
import type { Lane } from './lanes.ts';
import { FAMILY, GIST, gistOf, isDocPath, isTestPath, type Family } from './gist.ts';
import { displayPath, eventChanges, promptTitle, type Story } from './story.ts';
import { langOf, symbolsIn } from './symbols.ts';
import { testEdits, TEST_EDIT, type TestEdit } from './testedits.ts';

/** A cell's state, shown as a glyph and a word: ✓ yes, ! weak, ✕ no, ? not checked, – does not apply. */
export type Mark = 'yes' | 'weak' | 'no' | 'unknown' | 'na';

export interface Evidenced {
  label: string;
  detail: string;
  mark?: Mark;
  eventIds: string[];
}

const base = (p: string) => p.split('/').pop() || p;
const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const names = (xs: string[], k = 3) => (xs.length <= k ? xs.join(', ') : `${xs.slice(0, k).join(', ')} and ${xs.length - k} more`);

// ── Feature: requirements × evidence ───────────────────────────────────

export type ReqColumn = 'built' | 'wired' | 'tested' | 'passing' | 'claim';
export const REQ_COLUMNS: { id: ReqColumn; label: string }[] = [
  { id: 'built', label: 'Built' },
  { id: 'wired', label: 'Wired in' },
  { id: 'tested', label: 'Tested' },
  { id: 'passing', label: 'Passing' },
  { id: 'claim', label: 'Agent’s claim' },
];

export interface ReqCell {
  mark: Mark;
  line: string; // one sentence: what the log shows
  certainty: Certainty;
  items: Evidenced[];
}

export interface ReqRow {
  taskId: string;
  index: number;
  title: string; // the request, in the person's words
  asked: string;
  cells: Record<ReqColumn, ReqCell>;
}

/** Where each name a request added is used: in other code, only in tests, or in no file the session saw. */
function wiring(s: Session, t: TaskEvidence): { name: string; file: string; eventId: string; used: 'code' | 'test' | 'unseen' }[] {
  const finals = s.files
    .map((f) => ({ display: f.display, content: [...f.versions].reverse().find((v) => v.content != null)?.content ?? null }))
    .filter((f): f is { display: string; content: string } => f.content != null);
  const out: { name: string; file: string; eventId: string; used: 'code' | 'test' | 'unseen' }[] = [];
  const seen = new Set<string>();
  for (const c of t.changed.filter((f) => !f.isTest && f.op !== 'delete' && !isDocPath(f.display))) {
    for (const id of c.eventIds) {
      const e = s.byId.get(id);
      if (!e) continue;
      for (const ch of eventChanges(s, e).filter((x) => x.display === c.display)) {
        const added = ch.lines.filter((l) => l.t === '+').map((l) => l.text).join('\n');
        for (const name of symbolsIn(added, langOf(c.path))) {
          if (seen.has(name) || name.length < 3) continue;
          seen.add(name);
          const word = new RegExp(`\\b${name.replace(/[$]/g, '\\$')}\\b`);
          const elsewhere = finals.filter((f) => f.display !== c.display && word.test(f.content));
          // used inside its own file, past its definition, counts as wired too
          const own = finals.find((f) => f.display === c.display)?.content ?? '';
          const ownUses = (own.match(new RegExp(`\\b${name.replace(/[$]/g, '\\$')}\\b`, 'g')) ?? []).length;
          const used = elsewhere.some((f) => !isTestPath(f.display)) || ownUses > 1 ? 'code' : elsewhere.length ? 'test' : 'unseen';
          out.push({ name, file: c.display, eventId: id, used });
        }
      }
    }
  }
  return out;
}

const CLAIM_MARK: Record<Claim['status'], Mark> = { verified: 'yes', partly: 'weak', unverified: 'unknown', stale: 'weak', contradicted: 'no' };

export function requirementGrid(s: Session, ev: Evidence): ReqRow[] {
  const edits = testEdits(s);
  return ev.tasks
    .filter((t) => t.changed.length)
    .map((t) => {
      const code = t.changed.filter((f) => !f.isTest && !isDocPath(f.display));
      const tests = t.changed.filter((f) => f.isTest);
      const built: ReqCell = code.length
        ? { mark: 'yes', line: `Changed ${plural(code.length, 'file')} of code.`, certainty: 'Derived', items: code.map((f) => ({ label: f.display, detail: `+${f.added} −${f.removed}${f.undone ? ', partly undone later' : ''}`, mark: f.undone ? 'weak' : 'yes', eventIds: f.eventIds })) }
        : { mark: 'no', line: tests.length ? 'Only test files changed.' : 'Only documents changed.', certainty: 'Derived', items: t.changed.map((f) => ({ label: f.display, detail: `+${f.added} −${f.removed}`, eventIds: f.eventIds })) };

      const w = wiring(s, t);
      const unseen = w.filter((x) => x.used === 'unseen');
      const testOnly = w.filter((x) => x.used === 'test');
      const wired: ReqCell = !code.length
        ? { mark: 'na', line: 'No code to wire in.', certainty: 'Derived', items: [] }
        : !w.length
          ? { mark: 'yes', line: 'It changed existing code and added no new functions.', certainty: 'Derived', items: [] }
          : {
              mark: unseen.length ? 'unknown' : testOnly.length ? 'weak' : 'yes',
              line: unseen.length
                ? `No file the session saw uses ${names(unseen.map((x) => x.name))}. Files it never opened weren’t checked.`
                : testOnly.length
                  ? `${names(testOnly.map((x) => x.name))} ${testOnly.length === 1 ? 'is' : 'are'} only used by tests.`
                  : `Every new function is used by other code.`,
              certainty: unseen.length ? 'Unknown' : 'Derived',
              items: w.map((x) => ({ label: x.name, detail: `${base(x.file)} · ${x.used === 'code' ? 'used by other code' : x.used === 'test' ? 'used only by tests' : 'no use found in files the session saw'}`, mark: x.used === 'code' ? 'yes' : x.used === 'test' ? 'weak' : 'unknown', eventIds: [x.eventId] })),
            };

      const lastEdit = t.lastEditSeq ?? -1;
      const after = t.checks.filter((c) => c.seq > lastEdit);
      const mine = edits.filter((x) => x.weakens && t.changed.some((f) => f.eventIds.includes(x.eventId)));
      const tested: ReqCell = !after.length
        ? { mark: 'no', line: 'No test or build ran after the last change.', certainty: 'Derived', items: t.checks.map((c) => ({ label: c.subtitle || c.title, detail: `Step ${c.seq + 1}, before the last change`, eventIds: [c.id] })) }
        : {
            mark: mine.length ? 'weak' : 'yes',
            line: mine.length ? `${plural(mine.length, 'test edit')} weakened a check before it passed.` : `${plural(after.length, 'check')} ran after the last change.`,
            certainty: 'Derived',
            items: [
              ...mine.map((x) => ({ label: `${TEST_EDIT[x.kind].label} in ${base(x.display)}`, detail: x.detail, mark: 'weak' as Mark, eventIds: [x.eventId] })),
              ...after.map((c) => ({ label: c.subtitle || c.title, detail: `Step ${c.seq + 1}`, mark: (c.status === 'error' || c.testResult === 'fail' ? 'no' : 'yes') as Mark, eventIds: [c.id] })),
            ],
          };

      const passing: ReqCell =
        t.lastCheck == null
          ? { mark: 'na', line: 'Nothing ran after the last change.', certainty: 'Derived', items: [] }
          : { mark: t.lastCheckOk ? (mine.length ? 'weak' : 'yes') : 'no', line: t.lastCheckOk ? (mine.length ? 'The last check passed, after its tests were weakened.' : 'The last check passed.') : 'The last check failed.', certainty: 'Recorded', items: [{ label: t.lastCheck.subtitle || t.lastCheck.title, detail: `Step ${t.lastCheck.seq + 1}`, mark: t.lastCheckOk ? 'yes' : 'no', eventIds: [t.lastCheck.id] }] };

      const worst = (['contradicted', 'partly', 'stale', 'unverified', 'verified'] as const).find((st) => t.claims.some((c) => c.status === st));
      const claim: ReqCell = !t.claims.length
        ? { mark: 'na', line: t.said ? 'Its closing message makes no claim the log can check.' : 'No closing message.', certainty: 'Derived', items: [] }
        : {
            mark: CLAIM_MARK[worst!],
            line: worst === 'contradicted' ? 'The log contradicts a claim in its closing message.' : worst === 'verified' ? 'The log backs every claim in its closing message.' : 'The log can’t confirm every claim in its closing message.',
            certainty: t.claims.some((c) => c.certainty === 'Inferred') ? 'Inferred' : 'Derived',
            items: t.claims.map((c) => ({ label: `“${c.text}”`, detail: c.why, mark: CLAIM_MARK[c.status], eventIds: c.eventIds })),
          };

      return { taskId: t.task.id, index: t.task.index, title: promptTitle(t.task.prompt?.text ?? t.asked, 60) || t.task.title, asked: t.asked, cells: { built, wired, tested, passing, claim } };
    });
}

// ── Debugging: bug lifelines ───────────────────────────────────────────
//
// Only problems the code may still have at the end of the session: a check still failing, a check that passes only
// after a test was changed, and a bug you reported that nothing later confirms is fixed. Failures the agent hit and
// fixed in code while it worked are kept apart (`fixedAlong`), so the page can leave them out. A reported bug counts
// only when its request is a debugging one (Claude's label, Inferred) or, without labels, when the report pastes an
// error: a prompt that merely mentions a problem is not a bug.
//
// Each line is named for what the developer was after and what the agent was doing: the request (your words, or
// Claude's split of them) and the agent's own words for the work (the stretch of work that likely introduced the
// error, or its first reply to your report). The command or message that failed is one layer down.

export type BugState = 'latent' | 'failing' | 'masked' | 'fixed';
export type BugEnd = 'fixed' | 'masked' | 'failing' | 'unconfirmed';
export type EffectKind = 'intro' | 'missed' | 'surfaced' | 'tried' | 'undone' | 'masked' | 'fixed' | 'claim';

export const EFFECT: Record<EffectKind, { label: string; tone: 'bad' | 'warn' | 'good' | 'neutral' }> = {
  intro: { label: 'Likely introduced it', tone: 'bad' },
  missed: { label: 'A check that didn’t catch it', tone: 'neutral' },
  surfaced: { label: 'Surfaced', tone: 'bad' },
  tried: { label: 'Tried, didn’t fix it', tone: 'neutral' },
  undone: { label: 'Tried, then undone', tone: 'neutral' },
  masked: { label: 'Masked by a test edit', tone: 'warn' },
  fixed: { label: 'Fixed by a code change', tone: 'good' },
  claim: { label: 'Said it was fine', tone: 'bad' },
};
export const BUG_END: Record<BugEnd, { label: string; mark: Mark }> = {
  failing: { label: 'Still failing', mark: 'no' },
  masked: { label: 'Passes only after a test edit', mark: 'weak' },
  unconfirmed: { label: 'Not confirmed fixed', mark: 'unknown' },
  fixed: { label: 'Fixed', mark: 'yes' },
};

export interface BugEffect {
  kind: EffectKind;
  seq: number;
  detail: string;
  why: string; // the sentence the panel leads with
  certainty: Certainty;
  eventIds: string[];
}

export interface BugLine {
  id: string;
  /** What the developer was after: the request the problem came up in. */
  request: { index: number; title: string; certainty: Certainty };
  /** What the agent said it was doing, in its own words (a stretch of work's stated aim, or its reply to a report). */
  aim: { text: string; certainty: Certainty; eventId: string | null };
  /** What failed: the check's command, the crash's message or your report. One layer down on the page. */
  error: { kind: ErrorThread['kind']; text: string; eventId: string };
  end: BugEnd;
  certainty: Certainty; // the ending: Recorded for runs, Derived for a masking edit, Unknown for an unconfirmed report
  segs: { from: number; to: number; state: BugState }[];
  effects: BugEffect[];
  summary: string;
}

export interface BugModel {
  /** Problems the code may still have, worst ending first. */
  lines: BugLine[];
  /** Failures the agent fixed with a code change while it worked (and reports you confirmed fixed). */
  fixedAlong: BugLine[];
  /** Reported bugs left out because nothing marks their request as debugging and they paste no error. */
  setAside: number;
}

/** The first step that wrote each listed version of a file in a window. */
function changeSteps(s: Session, files: { path: string; versions: number[] }[]): TraceEvent[] {
  const out: TraceEvent[] = [];
  for (const f of files) {
    const h = s.files.find((x) => x.path === f.path);
    for (const v of f.versions) {
      const e = h?.versions[v]?.eventId ? s.byId.get(h.versions[v].eventId!) : undefined;
      if (e && !out.includes(e)) out.push(e);
    }
  }
  return out.sort((a, b) => a.seq - b.seq);
}

/** The request row a step falls in; a prompt sits just before its row's first agent step, so it takes the next one. */
const laneAt = (lanes: readonly Lane[], seq: number) => {
  const real = lanes.filter((l) => l.id !== 'none');
  return real.find((l) => seq >= l.from && seq <= l.to) ?? real.filter((l) => l.from > seq).sort((a, b) => a.from - b.from)[0];
};

const clip = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t);
const quote = (t: string, n = 80) => firstSentence(t.replace(/\s+/g, ' ').trim(), n);
const INTENT = /\b(I'?ll|I will|I'?m going to|I am going to|let me|I'?m (adding|fixing|checking|wiring|updating|changing|moving|making|building|writing|running)|next,? I|now I)\b/i;
/** The sentence where the agent says what it is doing ("I'll check…", "Let me fix…"), else its first sentence. */
function stated(text: string, n = 80): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const sentences = flat.match(/[^.!?]+[.!?]?/g) ?? [flat];
  const hit = sentences.slice(0, 6).find((x) => INTENT.test(x));
  return quote(hit ?? flat, n);
}

/** The agent's words for the work: the stated aim of the stretch of work at `seq`, else the visible text before it. */
function aimAt(s: Session, e: TraceEvent | undefined): BugLine['aim'] | null {
  if (!e) return null;
  const ch = e.chapterId ? s.chapters.find((c) => c.id === e.chapterId) : undefined;
  if (ch && ch.titleSource === 'stated' && ch.title) return { text: quote(ch.title), certainty: 'Recorded', eventId: ch.statements[0] ?? e.id };
  const said = e.reasonIds.map((id) => s.byId.get(id)).find((r) => r?.category === 'message' && r.text);
  if (said?.text) return { text: stated(said.text), certainty: 'Recorded', eventId: said.id };
  if (e.purpose) return { text: quote(e.purpose), certainty: 'Recorded', eventId: e.id };
  return null;
}

/** What the agent said it would do after a prompt: the first "I'll…" in its next few messages, else its first reply. */
function replyTo(s: Session, prompt: TraceEvent): BugLine['aim'] | null {
  const replies: TraceEvent[] = [];
  for (const x of s.events) {
    if (x.seq <= prompt.seq || x.agentId !== 'main') continue;
    if (x.category === 'prompt') break;
    if (x.category === 'message' && x.text) replies.push(x);
    if (replies.length >= 4) break;
  }
  if (!replies.length) return null;
  const intent = replies.map((r) => ({ r, hit: (r.text!.replace(/\s+/g, ' ').match(/[^.!?]+[.!?]?/g) ?? []).slice(0, 6).find((x) => INTENT.test(x)) })).find((x) => x.hit);
  if (intent) return { text: quote(intent.hit!), certainty: 'Recorded', eventId: intent.r.id };
  return { text: stated(replies[0].text!), certainty: 'Recorded', eventId: replies[0].id };
}

function threadLine(s: Session, story: Story, t: ErrorThread, ev: Evidence, edits: TestEdit[], lastSeq: number, lanes: readonly Lane[]): BugLine | null {
  const occ = [...t.occurrences].sort((a, b) => a.seq - b.seq);
  const first = occ[0];
  if (!first) return null;
  const firstEv = s.byId.get(first.eventId);
  const fx: BugEffect[] = [];
  const intro = t.introduced;
  if (intro) fx.push({ kind: 'intro', seq: intro.seq, detail: `Changed ${base(displayPath(s, intro.path))}`, why: `The change the evidence points at most: ${base(displayPath(s, intro.path))}, the file the error names or the names it mentions.`, certainty: 'Derived', eventIds: [intro.eventId] });
  // checks that passed once the likely cause was in the code: one mark, at the last of them, standing for all
  const missed = intro ? t.passedInWindow.map((id) => s.byId.get(id)).filter((e): e is TraceEvent => !!e && e.seq > intro.seq && e.seq < first.seq) : [];
  if (missed.length) {
    const last = missed[missed.length - 1];
    fx.push({ kind: 'missed', seq: last.seq, detail: missed.length === 1 ? last.subtitle || last.title : `${missed.length} checks passed`, why: `${missed.length === 1 ? 'This check' : `${missed.length} checks`} passed while the likely cause was already in the code, so ${missed.length === 1 ? 'it' : 'they'} didn’t reach the problem.`, certainty: 'Derived', eventIds: missed.map((e) => e.id) });
  }
  const reported = t.kind === 'reported';
  fx.push({ kind: 'surfaced', seq: first.seq, detail: reported ? 'You reported it' : t.message || t.title, why: reported ? `You reported it: “${quote(t.message, 200)}”` : `First seen here: ${t.message || t.title}.`, certainty: 'Recorded', eventIds: [first.eventId] });
  let fixedByTest = false;
  for (const a of t.attempts) {
    const steps = changeSteps(s, a.files);
    if (!steps.length) continue;
    const ids = steps.map((e) => e.id);
    const weak = edits.filter((x) => x.weakens && ids.includes(x.eventId));
    const testOnly = a.files.every((f) => isTestPath(f.display));
    const undone = a.files.every((f) => {
      const h = s.files.find((x) => x.path === f.path);
      return f.versions.every((v) => h?.versions[v]?.deadEnd);
    });
    const files = names(a.files.map((f) => base(f.display)));
    let kind: EffectKind;
    let why: string;
    if (a.worked && (weak.length || testOnly)) {
      kind = 'masked';
      fixedByTest = true;
      why = weak.length ? `It passed after ${weak.map((x) => TEST_EDIT[x.kind].label.toLowerCase()).join(' and ')} in ${names(weak.map((x) => base(x.display)))}. The code it checks may still be wrong.` : `It passed after only test files changed (${files}). The code it checks may still be wrong.`;
    } else if (a.worked) {
      kind = 'fixed';
      why = `The check passed after this change to ${files}.`;
    } else if (undone) {
      kind = 'undone';
      why = `It changed ${files}, the problem was still there, and the change was put back.`;
    } else {
      kind = 'tried';
      why = reported ? `It changed ${files}, and you reported the problem again afterwards.` : `It changed ${files}, and the check still failed afterwards.`;
    }
    fx.push({ kind, seq: steps[0].seq, detail: `${files}${weak.length ? `: ${TEST_EDIT[weak[0].kind].label.toLowerCase()}` : ''}`, why, certainty: 'Derived', eventIds: ids });
  }
  // a report is fixed only when you say so afterwards
  const said_ok = reported ? story.tasks.filter((x) => x.prompt && x.prompt.seq > first.seq && CONFIRM.test(x.prompt.text || '')).pop() : undefined;
  const confirmed = said_ok && !occ.some((o) => o.seq > said_ok.prompt!.seq) ? said_ok : undefined;
  const end: BugEnd = reported ? (confirmed ? 'fixed' : 'unconfirmed') : t.status === 'fixed' ? (fixedByTest && !fx.some((f) => f.kind === 'fixed') ? 'masked' : 'fixed') : 'failing';
  const task = ev.tasks.find((x) => x.task.id === t.taskId);
  const said = task?.said;
  const claims = task?.claims.filter((c) => c.kind === 'check' && (c.status === 'contradicted' || end === 'masked' || end === 'failing')) ?? [];
  if (said && claims.length) fx.push({ kind: 'claim', seq: said.seq, detail: `“${claims[0].text}”`, why: end === 'failing' ? 'Its closing message says the checks pass. The last run failed.' : 'Its closing message says the checks pass. They do, but only after a test was changed.', certainty: claims[0].certainty, eventIds: [said.id] });

  const fixedAt = reported ? confirmed?.prompt?.seq : t.fixedAt?.seq;
  const segs: BugLine['segs'] = [];
  if (intro && intro.seq < first.seq) segs.push({ from: intro.seq, to: first.seq, state: 'latent' });
  segs.push({ from: first.seq, to: fixedAt ?? lastSeq, state: 'failing' });
  if (fixedAt != null) segs.push({ from: fixedAt, to: lastSeq, state: end === 'masked' ? 'masked' : 'fixed' });

  // the labels: the request it came up in, and what the agent was doing
  const lane = laneAt(lanes, first.seq);
  const storyTask = story.tasks.find((x) => x.id === t.taskId);
  const request = lane && lane.certainty === 'Inferred' ? { index: storyTask?.index ?? 0, title: lane.title, certainty: 'Inferred' as Certainty } : { index: storyTask?.index ?? 0, title: promptTitle(storyTask?.prompt?.text, 90) || storyTask?.title || 'Before the first request', certainty: 'Recorded' as Certainty };
  const lastChange = [...s.events]
    .reverse()
    .find((e) => e.seq < first.seq && story.taskOfEvent.get(e.id) === t.taskId && (e.category === 'edit' || e.edits.length > 0) && e.edits.some((x) => !isTestPath(x.path)));
  const aim = (reported && firstEv ? replyTo(s, firstEv) : null) ?? aimAt(s, intro ? s.byId.get(intro.eventId) : undefined) ?? aimAt(s, lastChange) ?? aimAt(s, firstEv) ?? { text: reported ? quote(t.message) : t.title, certainty: 'Recorded' as Certainty, eventId: first.eventId };

  const tries = fx.filter((f) => f.kind === 'tried' || f.kind === 'undone').length;
  const summary = [
    reported ? `You reported it at step ${first.seq + 1}.` : `${intro ? `It likely came from the change to ${base(displayPath(s, intro.path))}, and first` : 'It first'} failed at step ${first.seq + 1}.`,
    tries ? `${plural(tries, 'attempt')} didn’t fix it.` : '',
    end === 'fixed' ? (reported ? 'You said it works now.' : 'A code change fixed it.') : end === 'masked' ? 'It passes only because a test was changed, so the code may still produce it.' : end === 'unconfirmed' ? 'Nothing after it says it works now.' : 'The last run still failed.',
  ]
    .filter(Boolean)
    .join(' ');
  return {
    id: t.id,
    request,
    aim,
    error: { kind: t.kind, text: reported ? clip((firstEv?.text || t.message).replace(/\s+/g, ' ').trim(), 220) : t.kind === 'check' ? `${t.title}: ${t.message}` : t.message, eventId: first.eventId },
    end,
    certainty: end === 'unconfirmed' ? 'Unknown' : end === 'masked' ? 'Derived' : 'Recorded',
    segs,
    effects: fx.sort((a, b) => a.seq - b.seq),
    summary,
  };
}

const END_ORDER: BugEnd[] = ['failing', 'masked', 'unconfirmed', 'fixed'];

/** The problems the code may still have, and apart from them the ones fixed along the way. */
export function bugLines(s: Session, story: Story, errors: ErrorModel, ev: Evidence, lanes: readonly Lane[] = []): BugModel {
  const lastSeq = Math.max(0, s.events.length - 1);
  const edits = testEdits(s);
  const labelled = lanes.some((l) => l.certainty === 'Inferred' && l.kinds.length);
  let setAside = 0;
  const all: BugLine[] = [];
  for (const t of errors.threads) {
    if (t.kind === 'reported') {
      const seq = t.occurrences[0]?.seq ?? -1;
      const lane = laneAt(lanes, seq);
      const debugging = labelled ? !!lane?.kinds.some((k) => k.kind === 'debug') : t.excerpt.length > 0;
      if (!debugging) {
        setAside++;
        continue;
      }
    }
    const line = threadLine(s, story, t, ev, edits, lastSeq, lanes);
    if (line) all.push(line);
  }
  const order = (a: BugLine, b: BugLine) => END_ORDER.indexOf(a.end) - END_ORDER.indexOf(b.end) || (a.segs[0]?.from ?? 0) - (b.segs[0]?.from ?? 0);
  return { lines: all.filter((l) => l.end !== 'fixed').sort(order), fixedAlong: all.filter((l) => l.end === 'fixed').sort(order), setAside };
}

// ── Cost: spend by request ─────────────────────────────────────────────

export interface StepSpend {
  eventId: string;
  amount: number;
}

export interface RequestSpend {
  taskId: string;
  index: number;
  title: string;
  total: number;
  undone: number; // spent on steps whose changes were all undone later
  undoneSteps: StepSpend[];
  byFamily: { family: Family; label: string; amount: number; steps: StepSpend[] }[];
  startSeq: number;
  endSeq: number;
}

export interface SpendModel {
  priced: boolean; // amounts are dollars; otherwise tokens
  total: number;
  undone: number;
  requests: RequestSpend[];
  unplaced: number; // calls the log can't tie to a request
}

const undoneStep = (s: Session, e: TraceEvent) =>
  e.versions.length > 0 &&
  e.versions.every(({ path, v }) => s.files.find((f) => f.path === path)?.versions[v]?.deadEnd);

export function requestSpend(s: Session, story: Story, cost: SessionCost): SpendModel {
  const priced = cost.calls.some((c) => c.total != null);
  const amountOf = (c: SessionCost['calls'][number]) => (priced ? (c.total ?? 0) : c.prompt + c.output);
  const byTask = new Map<string, RequestSpend>();
  let unplaced = 0;
  for (const c of cost.calls) {
    const e = c.eventId ? s.byId.get(c.eventId) : undefined;
    const taskId = (e && story.taskOfEvent.get(e.id)) || c.taskId;
    const task = story.tasks.find((t) => t.id === taskId);
    const amount = amountOf(c);
    if (!task) {
      unplaced += amount;
      continue;
    }
    let r = byTask.get(task.id);
    if (!r) byTask.set(task.id, (r = { taskId: task.id, index: task.index, title: promptTitle(task.prompt?.text, 60) || task.title, total: 0, undone: 0, undoneSteps: [], byFamily: [], startSeq: task.startSeq, endSeq: task.endSeq }));
    r.total += amount;
    if (e && undoneStep(s, e)) {
      r.undone += amount;
      r.undoneSteps.push({ eventId: e.id, amount });
      continue;
    }
    const family: Family = e ? GIST[gistOf(e)].family : 'talk';
    let f = r.byFamily.find((x) => x.family === family);
    if (!f) r.byFamily.push((f = { family, label: FAMILY[family].label, amount: 0, steps: [] }));
    f.amount += amount;
    if (e) {
      const st = f.steps.find((x) => x.eventId === e.id);
      if (st) st.amount += amount;
      else f.steps.push({ eventId: e.id, amount });
    }
  }
  const requests = [...byTask.values()].sort((a, b) => a.startSeq - b.startSeq);
  for (const r of requests) {
    r.byFamily.sort((a, b) => b.amount - a.amount);
    for (const f of r.byFamily) f.steps.sort((a, b) => b.amount - a.amount);
    r.undoneSteps.sort((a, b) => b.amount - a.amount);
  }
  return { priced, total: requests.reduce((n, r) => n + r.total, 0) + unplaced, undone: requests.reduce((n, r) => n + r.undone, 0), requests, unplaced };
}
