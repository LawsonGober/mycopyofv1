// The prototype task pages (#119), behind a switch in the sidebar. Off by default: with it off, nothing in the
// Overview, the task pages or the sidebar changes. On, the sidebar adds a "Prototype" section with four pages, each
// routed as a view id the registry doesn't know ("proto-feature" …), which ViewHost hands to ProtoView.
import { useSyncExternalStore } from 'react';
import { Bug, Coins, Eye, Sparkles, type LucideIcon } from 'lucide-react';

export type ProtoId = 'proto-feature' | 'proto-debug' | 'proto-review' | 'proto-cost';

export const PROTO_PAGES: { id: ProtoId; title: string; icon: LucideIcon; color: string }[] = [
  { id: 'proto-feature', title: 'Feature', icon: Sparkles, color: 'var(--w-feature)' },
  { id: 'proto-debug', title: 'Debugging', icon: Bug, color: 'var(--w-debug)' },
  { id: 'proto-review', title: 'Code review', icon: Eye, color: 'var(--w-review)' },
  { id: 'proto-cost', title: 'Cost', icon: Coins, color: 'var(--w-performance)' },
];

export const protoPage = (view: string | null | undefined) => PROTO_PAGES.find((p) => p.id === view) ?? null;

const KEY = 'atv.proto';
const listeners = new Set<() => void>();
let on = (() => {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
})();

export function setProto(v: boolean) {
  on = v;
  try {
    localStorage.setItem(KEY, v ? '1' : '0');
  } catch {
    /* the choice just isn't remembered */
  }
  for (const l of listeners) l();
}

export function useProto(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => on,
  );
}
