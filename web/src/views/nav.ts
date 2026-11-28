// The task frame over the views (docs/TASK_NAV_PLAN.md): which SWE tasks a session holds, by share of its labelled
// steps, and which views sit under each one. Pure: it takes the views as an argument, so it runs in node tests without
// the registry's build-time glob. registry.ts wraps it with the real views and a per-session cache.
import type { SessionSignals } from '@atv/evidence';
import { SWE_TASKS, type SweTask, type WorkProfile } from '@atv/model';
import { ALWAYS_AVAILABLE, type Relevance, type ViewModule } from './define.ts';

/**
 * The display policy. While false, every view is listed for every session, whatever its `relevance` says. When true,
 * views whose relevance is 'empty' are folded out of the sidebar.
 */
export const HIDE_EMPTY_VIEWS = true;

export interface ViewState {
  view: ViewModule;
  relevance: Relevance;
}

/** A view's relevance, listed under `task` (null: unscoped). A predicate that throws leaves the view available. */
export function relevanceOf(v: ViewModule, s: SessionSignals, task: SweTask | null = null): Relevance {
  if (!v.relevance) return ALWAYS_AVAILABLE;
  try {
    return v.relevance(s, task);
  } catch (e) {
    console.error(`[views] ${v.id}: relevance threw`, e);
    return { state: 'available', why: 'Couldn’t tell whether this view applies, so it is shown.', certainty: 'Unknown' };
  }
}

export type Ask = WorkProfile['asks'][number];

export interface TaskState {
  task: SweTask;
  /** Event ids Claude labelled with this task, in trace order. Inferred. */
  steps: string[];
  /** steps / every labelled step, 0–1. Inferred. */
  share: number;
  /** The developer's requests this task served: asks of this kind, or asks whose labelled steps include this kind. Inferred. */
  asks: Ask[];
  /** Views listed under this task, in `order`, relevance run with this task. Empty ones are dropped when HIDE_EMPTY_VIEWS is on. */
  views: ViewState[];
  /** Views under this task with nothing to show for it (only when HIDE_EMPTY_VIEWS is on). */
  folded: ViewState[];
}

export interface NavState {
  /** 'unknown': Claude gave no labels (off, failed, or labelled nothing). The sidebar then lists `flat`, not tasks. */
  claude: 'done' | 'unknown';
  /** Tasks with at least one labelled step, largest share first. */
  tasks: TaskState[];
  /** The other SWE tasks, in SWE_TASKS order, for "Not in this session". */
  absent: SweTask[];
  /** Views outside the task list (`tasks: 'cross'`), unscoped. */
  cross: ViewState[];
  /** Every view, unscoped, empty ones dropped: the list shown when `claude` is 'unknown'. */
  flat: ViewState[];
}

const SWE_ORDER = Object.keys(SWE_TASKS) as SweTask[];
const isSweTask = (t: string): t is SweTask => Object.prototype.hasOwnProperty.call(SWE_TASKS, t);

function split(xs: ViewState[]): { shown: ViewState[]; folded: ViewState[] } {
  const hide = (x: ViewState) => HIDE_EMPTY_VIEWS && x.relevance.state === 'empty';
  return { shown: xs.filter((x) => !hide(x)), folded: xs.filter(hide) };
}

/** `views` in sidebar order; `profile` is Claude's reading of the session, null when there is none. */
export function buildNav(views: readonly ViewModule[], s: SessionSignals, profile: WorkProfile | null): NavState {
  const tags = s.tasks.filter((t) => isSweTask(t.tag) && t.steps.length);
  const labelled = new Set(tags.flatMap((t) => t.steps)).size;
  const cross = split(views.filter((v) => v.tasks === 'cross').map((view) => ({ view, relevance: relevanceOf(view, s) }))).shown;
  const flat = split(views.map((view) => ({ view, relevance: relevanceOf(view, s) }))).shown;

  const tasks: TaskState[] = tags
    .map((t) => {
      const task = t.tag as SweTask;
      const servedBy = new Set((profile?.steps ?? []).filter((r) => r.kind === task && r.ask).map((r) => r.ask));
      const asks = (profile?.asks ?? []).filter((a) => a.kind === task || servedBy.has(a.id));
      const under = views.filter((v) => v.tasks !== 'cross' && v.tasks.includes(task)).map((view) => ({ view, relevance: relevanceOf(view, s, task) }));
      const { shown, folded } = split(under);
      return { task, steps: t.steps, share: labelled ? t.steps.length / labelled : 0, asks, views: shown, folded };
    })
    .sort((a, b) => b.steps.length - a.steps.length || SWE_ORDER.indexOf(a.task) - SWE_ORDER.indexOf(b.task));

  const present = new Set(tasks.map((t) => t.task));
  return {
    claude: profile && tasks.length ? 'done' : 'unknown',
    tasks,
    absent: SWE_ORDER.filter((t) => !present.has(t)),
    cross,
    flat,
  };
}
