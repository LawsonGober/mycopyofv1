// The chain of changes, coloured and cut by SWE task. Each mark takes the task Claude labelled most of its steps with
// (a Tried mark, the task of its chapter's steps), and the marks are grouped into runs of one request and one task, so a
// request that went from debugging to testing shows as two groups in two colours. Scoped to a task, only that task's
// marks stay, and each group says how many steps of other work came before it. Task labels are Inferred; the marks
// themselves stay Recorded or Derived.
import { dominantKind, type Chain, type ChainGroup, type ChainNode, type WorkMap } from '@atv/evidence';
import type { Session, SweTask } from '@atv/model';

export interface TaskGroup extends ChainGroup {
  /** The task its marks served; null when Claude labelled none of their steps. */
  task: SweTask | null;
  /** Scoped to a task: agent steps of other work between this group and the one before. `what` names that other work
   * when it isn't "other tasks" (a chain cut to some steps, cutToSteps). */
  gap: { n: number; from: number; to: number; what?: string } | null;
}

export interface TaskChain extends Chain {
  groups: TaskGroup[];
  /** The task the chain is cut to, or null for the whole session. */
  task: SweTask | null;
  /** The tasks its groups show, in order of first appearance. */
  tasks: SweTask[];
}

const cache = new WeakMap<Chain, Map<SweTask | 'all', TaskChain>>();

const isAgentStep = (c: string) => c !== 'prompt' && c !== 'message' && c !== 'thinking' && c !== 'system';

export function taskChain(s: Session, work: WorkMap, chain: Chain, task: SweTask | null): TaskChain {
  let byTask = cache.get(chain);
  if (!byTask) cache.set(chain, (byTask = new Map()));
  const hit = byTask.get(task ?? 'all');
  if (hit) return hit;

  const chapters = new Map(s.chapters.map((c) => [c.id, c.eventIds]));
  const taskOf = new Map<string, SweTask | null>();
  for (const n of chain.nodes) taskOf.set(n.id, dominantKind(work, n.kind === 'tried' ? (chapters.get(n.chapterId ?? '') ?? []) : n.eventIds));

  const nodes = task ? chain.nodes.filter((n) => taskOf.get(n.id) === task) : chain.nodes;
  const keep = new Set(nodes.map((n) => n.id));
  const groups: TaskGroup[] = [];
  let prev: ChainNode | null = null;
  for (const n of nodes) {
    const k = taskOf.get(n.id) ?? null;
    const g = groups[groups.length - 1];
    const gap = task && prev ? otherSteps(s, work, task, prev.toSeq, Math.floor(n.seq)) : null;
    if (g && g.id === n.request && g.task === k && !gap) g.nodes.push(n);
    else {
      const lane = chain.groups.find((x) => x.id === n.request)?.lane ?? null;
      groups.push({ id: n.request, lane, task: k, gap, nodes: [n] });
    }
    if (n.kind !== 'tried') prev = n;
  }

  const shown = nodes.filter((n) => n.kind !== 'tried');
  const code = shown.filter((n) => n.lane === 'code' && n.kind !== 'failed-edit');
  const visible = new Set(shown.flatMap((n) => n.eventIds));
  const out: TaskChain = {
    ...chain,
    nodes,
    groups,
    task,
    tasks: [...new Set(groups.map((g) => g.task).filter((k): k is SweTask => !!k))],
    checks: task ? chain.checks.map((c) => ({ ...c, nodeIds: c.nodeIds.filter((id) => keep.has(id)) })).filter((c) => c.nodeIds.length) : chain.checks,
    counts: task
      ? {
          changes: new Set(code.flatMap((n) => n.eventIds)).size,
          files: new Set(code.flatMap((n) => n.files)).size,
          runs: shown.filter((n) => n.kind === 'run').length,
          git: shown.filter((n) => n.lane === 'git').length,
          tried: nodes.length - shown.length,
          hidden: s.events.filter((e) => e.agentId === 'main' && !visible.has(e.id) && isAgentStep(e.category) && work.kindOf.get(e.id) === task).length,
        }
      : chain.counts,
  };
  byTask.set(task ?? 'all', out);
  return out;
}

/** Agent steps labelled with another task strictly between two step numbers (0-based seq), or null if none. */
function otherSteps(s: Session, work: WorkMap, task: SweTask, after: number, before: number) {
  let n = 0;
  let from = -1;
  let to = -1;
  // a period keeps the steps' own numbers, so read seq rather than the index
  for (const e of s.events) {
    if (e.seq <= after) continue;
    if (e.seq >= before) break;
    const k = work.kindOf.get(e.id);
    if (!k || k === task) continue;
    n++;
    if (from < 0) from = e.seq;
    to = e.seq;
  }
  return n ? { n, from: from + 1, to: to + 1 } : null;
}

const stepCache = new WeakMap<TaskChain, Map<string, TaskChain>>();

/**
 * The chain cut to the marks holding some steps (a view's own subject: the Memory edits view's changes to knowledge
 * files). Like a task cut: only those marks stay, grouped by request, and each group says how many agent steps of other
 * work came before it. `key` names the cut for the cache; `what` names the other work in the gap ("other work").
 */
export function cutToSteps(s: Session, chain: TaskChain, ids: ReadonlySet<string>, key: string, what = 'other work'): TaskChain {
  let byKey = stepCache.get(chain);
  if (!byKey) stepCache.set(chain, (byKey = new Map()));
  const hit = byKey.get(key);
  if (hit) return hit;
  const nodes = chain.nodes.filter((n) => n.kind !== 'tried' && n.eventIds.some((id) => ids.has(id)));
  const keep = new Set(nodes.map((n) => n.id));
  const groupOf = new Map(chain.groups.flatMap((g) => g.nodes.map((n) => [n.id, g] as const)));
  const groups: TaskGroup[] = [];
  let prev: ChainNode | null = null;
  for (const n of nodes) {
    const src = groupOf.get(n.id);
    const g = groups[groups.length - 1];
    const gap = prev ? agentStepsBetween(s, prev.toSeq, Math.floor(n.seq), what) : null;
    if (g && g.id === n.request && g.task === (src?.task ?? null) && !gap) g.nodes.push(n);
    else groups.push({ id: n.request, lane: src?.lane ?? null, task: src?.task ?? null, gap, nodes: [n] });
    prev = n;
  }
  const code = nodes.filter((n) => n.lane === 'code' && n.kind !== 'failed-edit');
  const visible = new Set(nodes.flatMap((n) => n.eventIds));
  const out: TaskChain = {
    ...chain,
    nodes,
    groups,
    tasks: [...new Set(groups.map((g) => g.task).filter((k): k is SweTask => !!k))],
    checks: chain.checks.map((c) => ({ ...c, nodeIds: c.nodeIds.filter((id) => keep.has(id)) })).filter((c) => c.nodeIds.length),
    counts: {
      changes: new Set(code.flatMap((n) => n.eventIds)).size,
      files: new Set(code.flatMap((n) => n.files)).size,
      runs: nodes.filter((n) => n.kind === 'run').length,
      git: nodes.filter((n) => n.lane === 'git').length,
      tried: 0,
      hidden: [...ids].filter((id) => !visible.has(id)).length,
    },
  };
  byKey.set(key, out);
  return out;
}

/** Agent steps strictly between two step numbers (0-based seq), or null if none. */
function agentStepsBetween(s: Session, after: number, before: number, what: string) {
  let n = 0;
  let from = -1;
  let to = -1;
  for (const e of s.events) {
    if (e.seq <= after) continue;
    if (e.seq >= before) break;
    if (e.agentId !== 'main' || !isAgentStep(e.category)) continue;
    n++;
    if (from < 0) from = e.seq;
    to = e.seq;
  }
  return n ? { n, from: from + 1, to: to + 1, what } : null;
}
