// What the agent did in a set of steps, by family (FAMILY in @atv/evidence: understanding, changing code, checking,
// commands …). The counts are Recorded; which steps are in the set (a task's steps) is Claude's labelling, which the
// caller labels. Each row is a bar with its number and opens to the steps behind it, each a link to the step drawer.
import { useMemo } from 'react';
import { FAMILIES, FAMILY, GIST, gistOf, type Family } from '@atv/evidence';
import type { TraceEvent } from '@atv/model';
import { StepChip } from './StepChip.tsx';
import { useSession } from '../lib/load.ts';

/** Families listed here; conversation (your messages, its replies) is left out, it is not an action. */
const ACTION_FAMILIES = FAMILIES.filter((f) => f !== 'talk');
const SHOW = 40;

export function ActionMix({ steps }: { steps: readonly string[] }) {
  const { session: s } = useSession();
  const rows = useMemo(() => {
    const by = new Map<Family, TraceEvent[]>();
    for (const id of steps) {
      const e = s.byId.get(id);
      if (!e) continue;
      const f = GIST[gistOf(e)].family;
      by.set(f, [...(by.get(f) ?? []), e]);
    }
    return ACTION_FAMILIES.map((f) => ({ f, events: by.get(f) ?? [] })).filter((r) => r.events.length);
  }, [s, steps]);
  if (!rows.length) return <p className="muted">No actions in these steps.</p>;
  const max = Math.max(...rows.map((r) => r.events.length));
  return (
    <ul className="action-mix">
      {rows.map(({ f, events }) => (
        <li key={f}>
          <details>
            <summary>
              <span className="am-label">{FAMILY[f].label}</span>
              <span className="am-track" aria-hidden>
                <span className="am-bar" style={{ width: `${(events.length / max) * 100}%`, background: FAMILY[f].color }} />
              </span>
              <span className="am-n">{events.length.toLocaleString()}</span>
            </summary>
            <ul className="am-steps">
              {events.slice(0, SHOW).map((e) => (
                <li key={e.id}>
                  <StepChip e={e} />
                </li>
              ))}
              {events.length > SHOW && <li className="muted small">{events.length - SHOW} more</li>}
            </ul>
          </details>
        </li>
      ))}
    </ul>
  );
}
