// The one sentence a view's `relevance` gives when Claude's task tags suggest it (LLM-HOOK 2, ../define.ts).
// Tags come from the Claude pass in lib/load.ts (LLM-HOOK 1): each request's kind of work tags its steps.
import { stepsOfKinds, type SessionSignals, type WorkMap } from '@atv/evidence';
import { SWE_TASKS, type SweTask } from '@atv/model';
import type { Relevance } from '../define.ts';

/** A tag suggests a view only when it covers a real part of the session, not a stray step or two. */
export const SUGGEST_MIN_SHARE = 0.1;

/**
 * `suggested` with a reason when any of `tags` covers at least SUGGEST_MIN_SHARE of the labelled steps (the tag covering
 * the most wins), else null.
 */
export function suggestedByTags(s: SessionSignals, tags: string[]): Relevance | null {
  const labelled = s.tasks.reduce((n, t) => n + t.steps.length, 0);
  const best = s.tasks.filter((t) => tags.includes(t.tag)).sort((a, b) => b.steps.length - a.steps.length)[0];
  if (!best || best.steps.length < labelled * SUGGEST_MIN_SHARE) return null;
  const label = (SWE_TASKS as Record<string, { label: string }>)[best.tag]?.label.toLowerCase() ?? best.tag;
  const n = best.steps.length;
  return { state: 'suggested', why: `Claude read ${n} step${n === 1 ? '' : 's'} of this session as ${label}.`, certainty: 'Inferred' };
}

const label = (tag: string) => (SWE_TASKS as Record<string, { label: string }>)[tag]?.label.toLowerCase() ?? tag;

/**
 * `empty` when Claude labelled this session's steps and none of them as any of `tags`: the work, as Claude read it,
 * isn't what this view is for. Null when Claude labelled nothing (off, failed) or some step carries one of the tags, so
 * the view's own log-based rule decides. Inferred; the sidebar keeps the view one click away under "Not needed".
 */
export function notThisWork(s: SessionSignals, tags: string[]): Relevance | null {
  if (!s.tasks.length || s.tasks.some((t) => tags.includes(t.tag) && t.steps.length)) return null;
  const top = [...s.tasks].sort((a, b) => b.steps.length - a.steps.length)[0];
  const names = tags.map(label);
  const list = names.length < 2 ? names[0] : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
  return { state: 'empty', why: `Claude labelled no step as ${list}; most of the work was ${label(top.tag)}.`, certainty: 'Inferred' };
}

export const kindLabel = (k: SweTask) => SWE_TASKS[k]?.label ?? k;

/** "testing or debugging" */
export function kindList(kinds: readonly SweTask[]): string {
  const names = kinds.map((k) => kindLabel(k).toLowerCase());
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
}

export type Fit = { show: true; why: string | null } | { show: false; why: string };

/**
 * Whether a panel for `kinds` fits this session's work (the rule in shared/work.tsx): shown when Claude labelled no
 * step (the log alone decides) or labelled some step with one of `kinds`; otherwise folded, with the reason.
 */
export function fitsWork(w: WorkMap, kinds: readonly SweTask[]): Fit {
  if (!w.labelled) return { show: true, why: null };
  const n = stepsOfKinds(w, kinds);
  if (n > 0) return { show: true, why: `Claude labelled ${n} step${n === 1 ? '' : 's'} as ${kindList(kinds)}.` };
  return { show: false, why: `Claude labelled no step as ${kindList(kinds)}, so this is folded away.` };
}
