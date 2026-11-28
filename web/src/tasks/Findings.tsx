// What Claude found about one kind of work (profile.categories[].findings, Inferred): each finding a plain sentence,
// in the order it happened, with the steps it rests on. A row opens to those steps as step chips, so every sentence can
// be checked against the record. Steps Claude named that the session doesn't have leave the finding without steps.
// In a period, only the steps inside it are listed.
import { useMemo } from 'react';
import { GIST, gistOf } from '@atv/evidence';
import type { TaskFinding, TraceEvent, WorkCategory } from '@atv/model';
import { CertaintyLabel } from '../components/Certainty.tsx';
import { StepChip } from '../components/StepChip.tsx';
import { useSession } from '../lib/load.ts';

const SHOW = 40;

/** The action steps behind a finding (your messages and the agent's replies left out), in session order. */
function findingSteps(f: TaskFinding, stepEvents: Map<number, string[]>, byId: Map<string, TraceEvent>): TraceEvent[] {
  if (f.from === null || f.to === null) return [];
  const out: TraceEvent[] = [];
  for (let n = f.from; n <= f.to; n++) {
    for (const id of stepEvents.get(n) ?? []) {
      const e = byId.get(id);
      if (e && GIST[gistOf(e)].family !== 'talk') out.push(e);
    }
  }
  return out.sort((a, b) => a.seq - b.seq);
}

export function Findings({ task }: { task: WorkCategory }) {
  const { session: s, claude } = useSession();
  const rows = useMemo(() => {
    if (claude.state !== 'done') return [];
    const cat = claude.profile.categories.find((c) => c.category === task);
    return (Array.isArray(cat?.findings) ? cat.findings : []).map((f) => ({ f, steps: findingSteps(f, claude.stepEvents, s.byId) }));
  }, [claude, task, s]);
  if (!rows.length) return null;
  return (
    <section className="card tp-find" aria-labelledby="tp-find">
      <h2 id="tp-find">
        Findings <CertaintyLabel c="Inferred" />
      </h2>
      <ol className="tp-findings">
        {rows.map(({ f, steps }, i) => (
          <li key={i}>
            {steps.length ? (
              <details>
                <summary>
                  <span className="tf-text">{f.text}</span>
                  <span className="tf-steps muted small">{range(steps)}</span>
                </summary>
                <ul className="tf-chips">
                  {steps.slice(0, SHOW).map((e) => (
                    <li key={e.id}>
                      <StepChip e={e} />
                    </li>
                  ))}
                  {steps.length > SHOW && <li className="muted small">{steps.length - SHOW} more</li>}
                </ul>
              </details>
            ) : (
              <div className="tf-row">
                <span className="tf-text">{f.text}</span>
                <span className="tf-steps muted small">
                  Steps <CertaintyLabel c="Unknown" />
                </span>
              </div>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

function range(steps: TraceEvent[]): string {
  const a = steps[0].seq + 1;
  const b = steps[steps.length - 1].seq + 1;
  return a === b ? `Step ${a}` : `Steps ${a}–${b}`;
}
