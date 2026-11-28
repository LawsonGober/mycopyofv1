// Cost (#123): the session total, then one bar per request; the part spent on work that was later undone is dashed.
// Layers: request → kind of step → its costliest steps → one step's record.
import { useMemo } from 'react';
import { requestSpend, tok, usd, type RequestSpend, type SpendModel } from '@atv/evidence';
import { useSession } from '../lib/load.ts';
import { useCosts } from '../views/costs/CostsView.tsx';
import { Go, Row, Section, StepRows, type PanelNode } from './Panel.tsx';

const models = new WeakMap<object, SpendModel>();

export function useSpend(): SpendModel {
  const { session: s, story } = useSession();
  const { cost } = useCosts();
  return useMemo(() => {
    let m = models.get(cost);
    if (!m) models.set(cost, (m = requestSpend(s, story, cost)));
    return m;
  }, [s, story, cost]);
}

const fmt = (m: SpendModel) => (x: number) => (m.priced ? usd(x) : `${tok(x)} tokens`);

export function CostPage({ selected, open }: { selected: string[]; open: (stack: string[]) => void }) {
  const m = useSpend();
  const f = fmt(m);
  const max = Math.max(...m.requests.map((r) => r.total), 1);
  return (
    <>
      <div className="pp-headline">
        <span className="pp-big" title={m.priced ? 'At list price' : 'No price is known for this model, so amounts are tokens'}>
          {f(m.total)}
        </span>
      </div>
      {m.requests.length ? (
        <div className="card pp-viz">
          <ol className="pp-bars" aria-label="Spend by request">
            {m.requests.map((r) => {
              const on = selected.includes(`req:${r.taskId}`);
              return (
                <li key={r.taskId}>
                  <span className="pp-bar-label" title={r.title}>
                    <span className="pp-n">{r.index}</span> {r.title}
                  </span>
                  <button className={on ? 'pp-bar-row sel' : 'pp-bar-row'} onClick={() => open([`req:${r.taskId}`])} aria-label={`Request ${r.index}, ${r.title}: ${f(r.total)}${r.undone ? `, ${f(r.undone)} of it on work that was undone` : ''}`}>
                    <span className="pp-track">
                      <span className="pp-bar" style={{ width: `${(r.total / max) * 100}%` }}>
                        <i className="kept" style={{ flexGrow: r.total - r.undone }} />
                        {r.undone > 0 && <i className="undone" style={{ flexGrow: r.undone }} />}
                      </span>
                    </span>
                    <span className="pp-amt">{f(r.total)}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      ) : (
        <p className="muted">The log records no model calls to cost.</p>
      )}
      <ul className="pp-key">
        <li>
          <i className="sw kept" /> work that stayed
        </li>
        {m.undone > 0 && (
          <li>
            <i className="sw undone" /> work that was undone
          </li>
        )}
      </ul>
    </>
  );
}

export function costNode(id: string, push: (id: string) => void, m: SpendModel): PanelNode {
  const f = fmt(m);
  const [k, taskId, fam] = id.split(':');
  const r: RequestSpend | undefined = m.requests.find((x) => x.taskId === taskId);
  if (!r) return { title: 'Not in this session', body: null };
  if (k === 'req') {
    const parts = [...r.byFamily.map((x) => ({ key: x.family, label: x.label, amount: x.amount, undone: false })), ...(r.undone ? [{ key: 'undone', label: 'Work later undone', amount: r.undone, undone: true }] : [])].sort((a, b) => b.amount - a.amount);
    const max = Math.max(...parts.map((x) => x.amount), 1);
    return {
      title: r.title,
      sub: `Request ${r.index} · steps ${r.startSeq + 1}–${r.endSeq + 1} · ${f(r.total)}`,
      body: (
        <Section title="By kind of step">
          <ul className="pp-list">
            {parts.map((p) => (
              <Go
                key={p.key}
                to={`fam:${r.taskId}:${p.key}`}
                push={push}
                title={p.label}
                detail={
                  <span className="pp-mini">
                    <span className="pp-mini-bar">
                      <i className={p.undone ? 'undone' : 'kept'} style={{ width: `${(p.amount / max) * 100}%` }} />
                    </span>
                    {f(p.amount)}
                  </span>
                }
              />
            ))}
          </ul>
        </Section>
      ),
    };
  }
  // a kind of step: its costliest steps
  const steps = fam === 'undone' ? r.undoneSteps : (r.byFamily.find((x) => x.family === fam)?.steps ?? []);
  const label = fam === 'undone' ? 'Work later undone' : (r.byFamily.find((x) => x.family === fam)?.label ?? fam);
  return {
    title: label,
    sub: f(steps.reduce((n, x) => n + x.amount, 0)),
    body: (
      <>
        {fam === 'undone' && <p>Steps whose changes were all put back later. What they cost bought nothing that stayed.</p>}
        <Section title="Costliest steps" c={m.priced ? 'Derived' : 'Recorded'}>
          <StepAmounts steps={steps} push={push} f={f} />
        </Section>
      </>
    ),
  };
}

function StepAmounts({ steps, push, f }: { steps: { eventId: string; amount: number }[]; push: (id: string) => void; f: (x: number) => string }) {
  const { session: s } = useSession();
  if (!steps.length) return <StepRows ids={[]} push={push} />;
  return (
    <ul className="pp-list">
      {steps.slice(0, 10).map((x) => {
        const e = s.byId.get(x.eventId);
        return e ? <Go key={x.eventId} to={`step:${x.eventId}`} push={push} title={e.title} detail={`Step ${e.seq + 1} · ${f(x.amount)}`} /> : null;
      })}
      {steps.length > 10 && <Row title={`And ${steps.length - 10} more steps`} />}
    </ul>
  );
}
