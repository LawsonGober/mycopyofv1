// The contract every view meets. A view is a folder under views/ with a `view.ts` whose default export is
// `defineView({...})`. The registry finds it (views/registry.ts); nothing else needs editing to add, remove or swap a
// view. `npm run new-view -- <id> "<Question?>"` writes the folder for you.
//
//   views/<id>/view.ts        the manifest below: what the shell needs to list, route to and choose the view
//   views/<id>/<Id>View.tsx   the component; reads everything from useSession(), opens with <ViewFrame id="<id>">
//   views/<id>/<id>.css       its styles (shared panels are in views/shared/panels.css)
//
// A view must not import from another view's folder. Put anything two views share in views/shared/.
import { createContext, useContext, type ComponentType } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { SessionSignals } from '@atv/evidence';
import { SWE_TASKS, type Certainty, type SweTask } from '@atv/model';

/**
 * Whether a session gets this view.
 * - suggested: the session looks like the work this view is for; listed with a "Suggested" label.
 * - available: listed as usual.
 * - empty: nothing for this view to show; folded out of the list (when the registry's HIDE_EMPTY_VIEWS is on).
 */
export type RelevanceState = 'suggested' | 'available' | 'empty';

export interface Relevance {
  state: RelevanceState;
  /** One plain sentence: why this state, from the evidence. Shown to the person, so no jargon. */
  why: string;
  /** Derived for counts from the log; Inferred when an LLM task tag decided it. Defaults to Derived. */
  certainty?: Certainty;
}

export interface ViewModule {
  /** URL segment and folder name: lowercase letters, digits and dashes. */
  id: string;
  /** Position in the sidebar, ascending. Leave gaps (10, 20, 30 …) so a new view can slot in. */
  order: number;
  icon: LucideIcon;
  /** What the view shows within its SWE task, in a word or two: the sidebar label and the page title. Not a question. */
  title: string;
  /** The developer pain point this view addresses (CLAUDE.md: every view must state it). */
  pain: string;
  /**
   * The SWE tasks it is listed under (keys of SWE_TASKS in @atv/model), or 'cross' for a view that sits outside the task
   * list and is offered for every session (Costs). One view can sit under several tasks.
   */
  tasks: readonly SweTask[] | 'cross';
  owner?: string;
  /** Prototype pieces it is built from (paths under experiments/prototypes/mvps/). Listed while it is a placeholder. */
  builtFrom?: string[];
  component: ComponentType;
  /**
   * LLM-HOOK 2: decide from the session's signals whether this view applies. Omitted means always available.
   *
   * Read only `signals` (packages/evidence/src/signals.ts): Derived counts from the log, and `signals.tasks`, the LLM's
   * SWE task tags (Inferred). `task` is the task the view is being listed under (one of its `tasks`), or null when it
   * is listed unscoped (a cross-task view, or the flat list when Claude has no answer). When a tag decides the state, say so with `certainty: 'Inferred'`. Keep it cheap and
   * pure; it runs for every view on every load. If it throws, the view is listed as available. For example:
   *
   *   relevance: (s) =>
   *     stepsTagged(s, 'debug').length ? { state: 'suggested', why: 'Part of this session was debugging.', certainty: 'Inferred' }
   *     : s.testsFailed ? { state: 'available', why: `${s.testsFailed} failing tests.` }
   *     : { state: 'empty', why: 'Nothing failed in this session.' },
   */
  relevance?: (signals: SessionSignals, task: SweTask | null) => Relevance;
}

/** Identity at runtime; gives a manifest its type and one import to look for. */
export const defineView = (v: ViewModule): ViewModule => v;

export const ALWAYS_AVAILABLE: Relevance = { state: 'available', why: 'Shown for every session.', certainty: 'Derived' };

/** Problems with a set of manifests, as sentences. Empty when they are all fine. */
export function checkViews(views: { folder: string; view: ViewModule }[]): string[] {
  const out: string[] = [];
  const seen = new Map<string, string>();
  for (const { folder, view: v } of views) {
    if (!/^[a-z0-9-]+$/.test(v.id)) out.push(`views/${folder}: id "${v.id}" must be lowercase letters, digits and dashes.`);
    if (v.id !== folder) out.push(`views/${folder}: id "${v.id}" should match its folder name.`);
    if (v.id === 't') out.push(`views/${folder}: id "t" is the router's task segment (#/…/t/<task>); pick another.`);
    if (seen.has(v.id)) out.push(`views/${folder}: id "${v.id}" is already used by views/${seen.get(v.id)}.`);
    seen.set(v.id, folder);
    for (const k of ['title', 'pain'] as const) if (!v[k]?.trim() || /^TODO\b/.test(v[k])) out.push(`views/${folder}: fill in "${k}".`);
    if (v.tasks !== 'cross') {
      if (!Array.isArray(v.tasks) || !v.tasks.length) out.push(`views/${folder}: fill in "tasks": SWE task ids from SWE_TASKS, or 'cross'.`);
      else for (const k of v.tasks) if (!Object.prototype.hasOwnProperty.call(SWE_TASKS, k)) out.push(`views/${folder}: "${k}" in "tasks" is not a SWE task (SWE_TASKS in @atv/model).`);
    }
  }
  return out;
}

/** The view being shown, for ViewFrame. Provided by ViewHost. */
export const CurrentView = createContext<ViewModule | null>(null);

export function useCurrentView(): ViewModule {
  const v = useContext(CurrentView);
  if (!v) throw new Error('useCurrentView outside a view: render views through ViewHost');
  return v;
}
