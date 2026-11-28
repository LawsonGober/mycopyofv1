// Kinds of work along a session: Claude's step labels (InferredAnnotation fields 'task' and 'request', from the LLM
// pass in @atv/profile) laid back onto the session's events, in trace order. Every view that draws or gates on the kind
// of work reads this, so they all agree. Everything here is Inferred; with no labels (Claude off or failed) `labelled`
// is false and views fall back to what the log alone shows.
import { SWE_TASKS, type InferredAnnotation, type Session, type SweTask } from '@atv/model';

/** A run of consecutive labelled steps with one kind of work and one request. */
export interface WorkRun {
  kind: SweTask;
  /** The request it serves ("1b"), or null for work that serves none. */
  ask: string | null;
  /** Event ids, in trace order. */
  steps: string[];
  /** First and last step, as positions in the trace (0-based seq). */
  from: number;
  to: number;
}

export interface WorkShare {
  kind: SweTask;
  steps: number;
  /** Fraction of labelled steps, 0–1. */
  share: number;
}

export interface WorkMap {
  /** Claude labelled at least one step. False means: draw nothing Inferred, gate on the log alone. */
  labelled: boolean;
  kindOf: Map<string, SweTask>;
  askOf: Map<string, string>;
  runs: WorkRun[];
  /** Kinds by labelled-step count, most first. */
  share: WorkShare[];
  /** Labelled steps. */
  total: number;
  /** Steps in the trace (the axis every strip is drawn on). */
  span: number;
}

const isTask = (v: string): v is SweTask => v in SWE_TASKS;

export function workMap(s: Session, annotations: readonly InferredAnnotation[]): WorkMap {
  const kindOf = new Map<string, SweTask>();
  const askOf = new Map<string, string>();
  for (const a of annotations) {
    if (a.target.kind !== 'event') continue;
    if (a.field === 'task' && isTask(a.value)) kindOf.set(a.target.id, a.value);
    else if (a.field === 'request' && a.value) askOf.set(a.target.id, a.value);
  }
  const runs: WorkRun[] = [];
  let cur: WorkRun | null = null;
  for (const e of s.events) {
    const kind = kindOf.get(e.id);
    // unlabelled steps (your messages, system notes) don't break a run; they belong to no kind of work
    if (!kind) continue;
    const ask = askOf.get(e.id) ?? null;
    if (cur && cur.kind === kind && cur.ask === ask) {
      cur.steps.push(e.id);
      cur.to = e.seq;
    } else {
      cur = { kind, ask, steps: [e.id], from: e.seq, to: e.seq };
      runs.push(cur);
    }
  }
  const counts = new Map<SweTask, number>();
  for (const k of kindOf.values()) counts.set(k, (counts.get(k) ?? 0) + 1);
  const total = kindOf.size;
  const share = [...counts]
    .map(([kind, steps]) => ({ kind, steps, share: total ? steps / total : 0 }))
    .sort((a, b) => b.steps - a.steps || a.kind.localeCompare(b.kind));
  return { labelled: total > 0, kindOf, askOf, runs, share, total, span: s.events.length };
}

/** How many steps are labelled with any of `kinds`. */
export function stepsOfKinds(w: WorkMap, kinds: readonly SweTask[]): number {
  return w.share.filter((x) => kinds.includes(x.kind)).reduce((n, x) => n + x.steps, 0);
}

/**
 * The kind of work that most of `ids` were labelled with, or null when none was labelled. `weight` lets a caller count
 * some steps more: the Merge view counts the steps that changed files, so a change made after a long read is labelled
 * by what the edit was for, not by the reading before it.
 */
export function dominantKind(w: WorkMap, ids: Iterable<string>, weight: (id: string) => number = () => 1): SweTask | null {
  const n = new Map<SweTask, number>();
  for (const id of ids) {
    const k = w.kindOf.get(id);
    const by = k ? weight(id) : 0;
    if (k && by > 0) n.set(k, (n.get(k) ?? 0) + by);
  }
  let best: SweTask | null = null;
  for (const [k, v] of n) if (!best || v > n.get(best)! || (v === n.get(best)! && k < best)) best = k;
  return best;
}
