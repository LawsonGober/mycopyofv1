// Shared UI state that is not part of the URL. The playhead lives here, not in App state, so any view (Story's time
// axis, the Tests grid, Costs) can read and move it without prop drilling or re-rendering the whole shell.
import { useSyncExternalStore } from 'react';

export interface UiState {
  /** The shared playhead, in ms since the session started; null when nothing is scrubbed. */
  playhead: number | null;
  /** "You left here" marker for the While-you-were-away layer, in ms since start. */
  leftAt: number | null;
}

type Listener = () => void;

function createStore<T extends object>(initial: T) {
  let state = initial;
  const listeners = new Set<Listener>();
  return {
    get: () => state,
    set(patch: Partial<T>) {
      state = { ...state, ...patch };
      for (const l of listeners) l();
    },
    subscribe(l: Listener) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

export const ui = createStore<UiState>({ playhead: null, leftAt: null });

export function useUi<S>(select: (s: UiState) => S): S {
  return useSyncExternalStore(ui.subscribe, () => select(ui.get()));
}

/** Clear per-session state when another session opens. */
export function resetUi() {
  ui.set({ playhead: null, leftAt: null });
}
