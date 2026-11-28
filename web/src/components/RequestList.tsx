// The developer's requests as Claude split them (profile.asks, Inferred): the id, the words, which message they came
// from, and how many agent steps went to each. Shared by the Overview (every request) and a task
// page (`kind`: only the requests that task served, counting only its steps).
import { CATEGORY } from '@atv/profile';
import type { SweTask } from '@atv/model';
import type { Ask } from '../views/nav.ts';
import { useWork } from '../views/shared/work.tsx';

const plural = (n: number, w: string) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;

export function RequestList({ asks, kind = null, unassigned = false }: { asks: readonly Ask[]; kind?: SweTask | null; unassigned?: boolean }) {
  const work = useWork();
  const count = (ask: string | null) => {
    let n = 0;
    for (const [id, k] of work.kindOf) if ((work.askOf.get(id) ?? null) === ask && (!kind || k === kind)) n++;
    return n;
  };
  const loose = unassigned ? count(null) : 0;
  if (!asks.length && !loose) return <p className="muted">No request was matched to these steps.</p>;
  return (
    <ul className="request-list">
      {asks.map((a) => (
        <li key={a.id}>
          <span className="rq-id mono">{a.id}</span>
          <span className="rq-text">
            {a.text}
            <span className="muted small">
              {a.message === 0 ? 'Before your first message' : `Your message ${a.message}`}
              {kind ? '' : ` · ${CATEGORY[a.kind].label}`}
            </span>
          </span>
          <span className="rq-n muted small">{plural(count(a.id), 'step')}</span>
        </li>
      ))}
      {loose > 0 && (
        <li>
          <span className="rq-id mono">—</span>
          <span className="rq-text">Not for any request</span>
          <span className="rq-n muted small">{plural(loose, 'step')}</span>
        </li>
      )}
    </ul>
  );
}
