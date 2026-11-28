// The Costs view's evidence: where the money went, and what it bought (docs/MVP_PLAN.md §5.5).
//
// Every model call is filed under one row, so the rows add up to the session total:
//   • an idea: calls made while working on that idea's own chapters (Derived: the call's step is in the chapter);
//     plus the investigation in the same request just before it (lead-up) or after the request's last idea
//     (follow-up). That attribution is Inferred, and the split is always shown.
//   • a request with no code change: the calls that answered it.
//   • before your first request: session start-up.
//   • unplaced: calls the log can't tie to any step (Unknown).
// Each row carries its outcome (Verified / Failed check / Undone / Not verified, or "No code change"), so spend can
// be read as what it bought. Token counts are Recorded; cost is Derived from list prices (see cost.ts).
import type { Idea, Outcome, Session } from '@atv/model';
import type { SessionCost } from './cost.ts';
import { usd, tok } from './cost.ts';
import type { Bucket, Efficiency } from './efficiency.ts';
import type { Story, Task } from './story.ts';

export interface Spend {
  cost: number;
  tokens: number;
  calls: number;
}

export type SpendKind = 'idea' | 'request' | 'startup' | 'unplaced';
/** What a row's money bought: an idea's outcome, or no code at all. */
export type SpendOutcome = Exclude<Outcome, 'exploration'> | 'no-code' | 'unplaced';

export const SPEND_OUTCOME: Record<SpendOutcome, { label: string; help: string; tone: 'good' | 'bad' | 'warn' | 'neutral' }> = {
  verified: { label: 'Verified', help: 'Changes a check passed after', tone: 'good' },
  failed: { label: 'Failed check', help: 'Changes whose next check failed', tone: 'bad' },
  reverted: { label: 'Undone', help: 'Changes the agent later reverted: dead ends', tone: 'warn' },
  unverified: { label: 'Not verified', help: 'Changes no check ran after', tone: 'neutral' },
  'no-code': { label: 'No code change', help: 'Answering, investigating and start-up that changed no code', tone: 'neutral' },
  unplaced: { label: 'Unplaced', help: 'Calls the log can’t tie to a step', tone: 'neutral' },
};
export const SPEND_ORDER: SpendOutcome[] = ['verified', 'unverified', 'failed', 'reverted', 'no-code', 'unplaced'];

export interface SpendRow {
  key: string;
  kind: SpendKind;
  label: string;
  idea?: Idea;
  task?: Task; // the request it served
  outcome: SpendOutcome;
  own: Spend; // calls in the idea's own chapters (or every call, for rows that aren't ideas)
  leadUp: Spend; // investigation in the same request before it (Inferred)
  followUp: Spend; // checking and reporting after the request's last idea (Inferred)
  total: Spend;
  share: number; // of the session's cost (or tokens, when nothing is priced)
  startSeq: number;
  added: number;
  removed: number;
  /** The costliest steps in the row, for "show me". */
  top: { eventId: string; cost: number; tokens: number }[];
}

export interface CostReview {
  priced: boolean; // at least one call has a price; else rows rank by tokens
  measure: (x: Spend) => number; // cost when priced, else tokens
  fmt: (n: number) => string;
  total: Spend;
  rows: SpendRow[]; // most expensive first
  /** For each of cost.calls, the key of the row it was filed under. */
  rowOfCall: string[];
  byOutcome: Record<SpendOutcome, Spend>;
  /** How much of the idea spend came from lead-up and follow-up rather than the idea's own steps. */
  shared: Spend;
  effort: Efficiency['buckets'];
  verdict: { word: string; tone: 'good' | 'bad' | 'warn' | 'neutral'; line: string };
  unknowns: string[]; // what the log can't show about the money, always at least one
}

const zero = (): Spend => ({ cost: 0, tokens: 0, calls: 0 });
const add = (a: Spend, cost: number, tokens: number) => {
  a.cost += cost;
  a.tokens += tokens;
  a.calls++;
};
const sum = (...xs: Spend[]): Spend => ({ cost: xs.reduce((n, x) => n + x.cost, 0), tokens: xs.reduce((n, x) => n + x.tokens, 0), calls: xs.reduce((n, x) => n + x.calls, 0) });

export function buildCostReview(s: Session, story: Story, cost: SessionCost, eff: Efficiency): CostReview {
  const priced = cost.calls.some((c) => c.total != null && c.total > 0);
  const measure = (x: Spend) => (priced ? x.cost : x.tokens);
  const fmt = priced ? usd : (n: number) => tok(Math.round(n)) + ' tokens';
  const chapterById = new Map(s.chapters.map((c) => [c.id, c]));
  const ideaById = new Map(s.ideas.map((i) => [i.id, i]));
  const taskById = new Map(story.tasks.map((t) => [t.id, t]));

  // each request's idea chapters, in time order
  const ideaChapters = new Map<string, { ideaId: string; startSeq: number; endSeq: number }[]>();
  for (const ch of s.chapters) {
    if (!ch.ideaId || !ideaById.has(ch.ideaId)) continue;
    const e = s.byId.get(ch.eventIds[0]);
    const tid = e ? story.taskOfEvent.get(e.id) : story.tasks.find((t) => t.startSeq <= ch.startSeq && ch.startSeq <= t.endSeq)?.id;
    if (!tid) continue;
    ideaChapters.set(tid, [...(ideaChapters.get(tid) || []), { ideaId: ch.ideaId, startSeq: ch.startSeq, endSeq: ch.endSeq }]);
  }
  for (const list of ideaChapters.values()) list.sort((a, b) => a.startSeq - b.startSeq);
  const taskOfIdea = (i: Idea) => story.tasks.find((t) => t.prompt?.id === i.promptId) ?? story.tasks.find((t) => t.startSeq <= i.startSeq && i.startSeq <= t.endSeq);

  type Acc = { own: Spend; leadUp: Spend; followUp: Spend; steps: Map<string, { cost: number; tokens: number }> };
  const acc = new Map<string, Acc>();
  const accOf = (k: string) => {
    let a = acc.get(k);
    if (!a) acc.set(k, (a = { own: zero(), leadUp: zero(), followUp: zero(), steps: new Map() }));
    return a;
  };
  const rowOfCall: string[] = [];
  for (const c of cost.calls) {
    const price = c.total ?? 0;
    const tokens = c.prompt + c.output;
    const e = c.eventId ? s.byId.get(c.eventId) : undefined;
    let key: string;
    let part: 'own' | 'leadUp' | 'followUp' = 'own';
    if (!e) key = 'unplaced';
    else {
      const ch = e.chapterId ? chapterById.get(e.chapterId) : undefined;
      const tid = story.taskOfEvent.get(e.id);
      if (ch?.ideaId && ideaById.has(ch.ideaId)) key = 'idea:' + ch.ideaId;
      else if (!tid) key = 'startup';
      else {
        const list = ideaChapters.get(tid) || [];
        const next = list.find((x) => x.startSeq > e.seq);
        const prev = [...list].reverse().find((x) => x.startSeq < e.seq);
        if (next) {
          key = 'idea:' + next.ideaId;
          part = 'leadUp';
        } else if (prev) {
          key = 'idea:' + prev.ideaId;
          part = 'followUp';
        } else key = 'request:' + tid;
      }
    }
    const a = accOf(key);
    add(a[part], price, tokens);
    if (e) {
      const st = a.steps.get(e.id) || { cost: 0, tokens: 0 };
      st.cost += price;
      st.tokens += tokens;
      a.steps.set(e.id, st);
    }
    rowOfCall.push(key);
  }

  const total = sum(...[...acc.values()].flatMap((a) => [a.own, a.leadUp, a.followUp]));
  const whole = measure(total);
  const rows: SpendRow[] = [];
  // every idea gets a row, even one that cost nothing on its own steps, so the list matches the other views
  for (const i of s.ideas) accOf('idea:' + i.id);
  for (const [key, a] of acc) {
    const t = sum(a.own, a.leadUp, a.followUp);
    const top = [...a.steps].map(([eventId, v]) => ({ eventId, ...v })).sort((x, y) => (priced ? y.cost - x.cost : y.tokens - x.tokens)).slice(0, 3);
    const base = { key, own: a.own, leadUp: a.leadUp, followUp: a.followUp, total: t, share: whole ? measure(t) / whole : 0, top };
    if (key.startsWith('idea:')) {
      const idea = ideaById.get(key.slice(5))!;
      rows.push({
        ...base,
        kind: 'idea',
        label: idea.title,
        idea,
        task: taskOfIdea(idea),
        outcome: idea.outcome === 'exploration' ? 'no-code' : idea.outcome,
        startSeq: idea.startSeq,
        added: idea.files.reduce((n, f) => n + f.added, 0),
        removed: idea.files.reduce((n, f) => n + f.removed, 0),
      });
    } else if (key.startsWith('request:')) {
      const task = taskById.get(key.slice(8))!;
      rows.push({ ...base, kind: 'request', label: task.title, task, outcome: 'no-code', startSeq: task.startSeq, added: 0, removed: 0 });
    } else if (key === 'startup') {
      rows.push({ ...base, kind: 'startup', label: 'Before your first request', outcome: 'no-code', startSeq: -1, added: 0, removed: 0 });
    } else {
      rows.push({ ...base, kind: 'unplaced', label: 'Calls not tied to a step', outcome: 'unplaced', startSeq: Infinity, added: 0, removed: 0 });
    }
  }
  rows.sort((a, b) => measure(b.total) - measure(a.total) || a.startSeq - b.startSeq);

  const byOutcome = Object.fromEntries(SPEND_ORDER.map((o) => [o, zero()])) as Record<SpendOutcome, Spend>;
  for (const r of rows) byOutcome[r.outcome] = sum(byOutcome[r.outcome], r.total);
  const ideaRows = rows.filter((r) => r.kind === 'idea');
  const shared = sum(...ideaRows.flatMap((r) => [r.leadUp, r.followUp]));

  // the verdict: what the money bought, by outcome
  const share = (o: SpendOutcome) => (whole ? measure(byOutcome[o]) / whole : 0);
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  let verdict: CostReview['verdict'];
  if (!cost.calls.length) verdict = { word: 'Unknown', tone: 'neutral', line: 'The log records no token usage, so there is nothing to count or price.' };
  else {
    const parts = SPEND_ORDER.filter((o) => measure(byOutcome[o]) > 0)
      .sort((a, b) => measure(byOutcome[b]) - measure(byOutcome[a]))
      .slice(0, 3)
      .map((o) => `${fmt(measure(byOutcome[o]))} (${pct(share(o))}) ${phrase(o)}`);
    const head = `${fmt(whole)}${priced ? ' at list price' : ''}: ${parts.join(', ')}.`;
    if (share('reverted') >= 0.25) verdict = { word: 'Much undone', tone: 'bad', line: head };
    else if (share('failed') >= 0.3) verdict = { word: 'Failing work', tone: 'bad', line: head };
    else if (!ideaRows.length) verdict = { word: 'No code', tone: 'neutral', line: head };
    else if (share('verified') >= 0.5) verdict = { word: 'Mostly checked', tone: 'good', line: head };
    else if (share('unverified') + share('failed') >= 0.4) verdict = { word: 'Mostly unchecked', tone: 'warn', line: head };
    else verdict = { word: 'Mixed', tone: 'neutral', line: head };
  }

  const unknowns: string[] = [];
  if (cost.unpriced) unknowns.push(`${cost.unpriced} call${cost.unpriced === 1 ? '' : 's'} to a model with no list price ${cost.unpriced === 1 ? 'isn’t' : 'aren’t'} in the cost.`);
  if (cost.models.some((m) => m.how === 'close')) unknowns.push('A model name matched a price only after normalizing it; that price is Inferred.');
  if (cost.incomplete) unknowns.push(cost.incomplete);
  if (cost.recorded && cost.recorded.tokenGap > 0) unknowns.push(`The harness counted ${tok(cost.recorded.tokenGap)} more tokens than the transcript shows (calls it never wrote down), so per-change figures miss them.`);
  if (byOutcome.unplaced.calls) unknowns.push(`${byOutcome.unplaced.calls} call${byOutcome.unplaced.calls === 1 ? '' : 's'} can’t be tied to a step.`);
  if (whole && measure(shared) / whole >= 0.05) unknowns.push(`${pct(measure(shared) / whole)} of the total is investigation filed under the change it led to or followed; which change it really served is Inferred.`);
  unknowns.push('List price is what the same tokens would cost through the API. Subscriptions, discounts and batch rates aren’t applied.');

  return { priced, measure, fmt, total, rows, rowOfCall, byOutcome, shared, effort: eff.buckets, verdict, unknowns };
}

function phrase(o: SpendOutcome): string {
  switch (o) {
    case 'verified':
      return 'on changes a check passed';
    case 'failed':
      return 'on changes whose check failed';
    case 'reverted':
      return 'on work it undid';
    case 'unverified':
      return 'on changes nothing checked';
    case 'no-code':
      return 'on answers and looking around';
    case 'unplaced':
      return 'not tied to a step';
  }
}

/** The four effort buckets in display order. */
export const EFFORT_ORDER: Bucket[] = ['new', 'fixing', 'questions', 'abandoned'];
