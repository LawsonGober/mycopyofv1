// What each kind of work cost: every priced model call filed under the kind of work Claude labelled the step it made.
// Token counts are Recorded, cost is Derived (tokens × list price), the kind of work is Inferred. Shown only when Claude
// labelled the session; calls whose step wasn't labelled (your messages, system steps) are counted apart.
import { useMemo } from 'react';
import { usd, type SessionCost } from '@atv/evidence';
import type { SweTask } from '@atv/model';
import { CertaintyLabel } from '../../components/Certainty.tsx';
import { KindKey, kindColor, kindLabel, useWork } from '../shared/work.tsx';

interface Row {
  kind: SweTask | null;
  calls: number;
  cost: number;
  tokens: number;
}

export function CostByKind({ cost }: { cost: SessionCost }) {
  const work = useWork();
  const rows = useMemo(() => {
    const by = new Map<SweTask | null, Row>();
    for (const c of cost.calls) {
      const kind = (c.eventId && work.kindOf.get(c.eventId)) || null;
      const r = by.get(kind) ?? { kind, calls: 0, cost: 0, tokens: 0 };
      r.calls++;
      r.cost += c.total ?? 0;
      r.tokens += c.prompt + c.output;
      by.set(kind, r);
    }
    return [...by.values()].sort((a, b) => (a.kind === null ? 1 : b.kind === null ? -1 : b.cost - a.cost || b.tokens - a.tokens));
  }, [cost, work]);
  if (!work.labelled || !cost.calls.length) return null;
  const priced = cost.cost.total > 0;
  const total = rows.reduce((n, r) => n + (priced ? r.cost : r.tokens), 0) || 1;
  const max = Math.max(...rows.map((r) => (priced ? r.cost : r.tokens)), 1e-9);
  const top = rows.find((r) => r.kind);
  return (
    <section className="card ck-card" aria-labelledby="ck-h">
      <div className="mg-head">
        <h2 id="ck-h">Cost by kind of work</h2>
        <CertaintyLabel c="Inferred" />
      </div>
      {top?.kind && (
        <p className="ck-lead">
          {kindLabel(top.kind)} took the most: {priced ? usd(top.cost) : `${top.tokens.toLocaleString()} tokens`} ({Math.round(((priced ? top.cost : top.tokens) / total) * 100)}%).
        </p>
      )}
      <ul className="ck-rows">
        {rows.map((r) => {
          const v = priced ? r.cost : r.tokens;
          return (
            <li key={r.kind ?? 'none'}>
              <span className="ck-name">{r.kind ? <KindKey kind={r.kind} /> : <span className="muted">Not labelled</span>}</span>
              <span className="ck-bar" aria-hidden>
                <i style={{ width: `${(v / max) * 100}%`, background: r.kind ? kindColor(r.kind) : 'var(--border-strong)' }} />
              </span>
              <span className="ck-v">{priced ? usd(r.cost) : r.tokens.toLocaleString()}</span>
              <span className="ck-share muted">{Math.round((v / total) * 100)}%</span>
            </li>
          );
        })}
      </ul>
      <p className="muted small">
        Each model call is filed under the kind of work of the step it made, as Claude labelled it. Tokens <CertaintyLabel c="Recorded" />, cost at list price <CertaintyLabel c="Derived" />.
      </p>
    </section>
  );
}
