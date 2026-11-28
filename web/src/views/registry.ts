// Every view, found on disk: each views/<id>/view.ts is picked up at build time. There is no list to keep.
// Which views a session shows is decided here, from each manifest's `relevance` and the session's signals; how they
// group under the session's SWE tasks is nav.ts (useNav).
import type { SessionSignals } from '@atv/evidence';
import { useSession } from '../lib/load.ts';
import { checkViews, type ViewModule } from './define.ts';
import { buildNav, HIDE_EMPTY_VIEWS, relevanceOf, type NavState, type ViewState } from './nav.ts';

export { HIDE_EMPTY_VIEWS, type NavState, type TaskState, type ViewState } from './nav.ts';

const found = import.meta.glob<{ default: ViewModule }>('./*/view.ts', { eager: true });
const entries = Object.entries(found).map(([p, m]) => ({ folder: p.split('/')[1], view: m.default }));
for (const problem of checkViews(entries)) console.error(`[views] ${problem}`);

/** Every view, in sidebar order. */
export const VIEWS: readonly ViewModule[] = entries.map((e) => e.view).sort((a, b) => a.order - b.order);

export const findView = (id: string | null | undefined): ViewModule | undefined => VIEWS.find((v) => v.id === id);

export interface ViewStates {
  /** Listed in the sidebar, in order. Keys 1–n follow this list. */
  shown: ViewState[];
  /** Not needed for this session: nothing to show (Derived), or not the work Claude read (Inferred). Only when HIDE_EMPTY_VIEWS is on. */
  folded: ViewState[];
}

const cache = new WeakMap<SessionSignals, ViewStates>();

/** Which views a session shows, unscoped. Pure apart from the cache; one result per session. */
export function viewStates(s: SessionSignals): ViewStates {
  const hit = cache.get(s);
  if (hit) return hit;
  const all = VIEWS.map((view) => ({ view, relevance: relevanceOf(view, s) }));
  const hide = (x: ViewState) => HIDE_EMPTY_VIEWS && x.relevance.state === 'empty';
  const shown = all.filter((x) => !hide(x));
  const folded = all.filter(hide);
  const r = { shown, folded };
  cache.set(s, r);
  return r;
}

export function useViews(): ViewStates {
  return viewStates(useSession().signals);
}

// keyed by signals: a fresh Claude answer (load.ts refresh) builds new signals, so the cache never serves a stale profile
const navCache = new WeakMap<SessionSignals, NavState>();

/** The session's SWE tasks and the views under each. One result per session. */
export function useNav(): NavState {
  const { signals, claude } = useSession();
  const hit = navCache.get(signals);
  if (hit) return hit;
  const r = buildNav(VIEWS, signals, claude.state === 'done' ? claude.profile : null);
  navCache.set(signals, r);
  return r;
}
