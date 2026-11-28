// Cost so far: the running total, call by call, with a strip beneath it showing which row each call was filed under
// (coloured by what it bought, named in the legend above). Opening a row in "Where the money went" lights its calls.
// Clicking the chart opens that call's step; the table under it is the keyboard and screen-reader route.
import { useEffect, useMemo, useRef, useState } from 'react';
import { SPEND_OUTCOME, tok, usd, type CostReview, type SessionCost, type SpendOutcome } from '@atv/evidence';
import { CertaintyLabel } from '../../components/Certainty.tsx';
import { openStep } from '../../components/StepChip.tsx';
import { kindLabel, useChangeKinds } from '../shared/work.tsx';

export function RunningCost({ r, cost, open }: { r: CostReview; cost: SessionCost; open: string | null }) {
  const kinds = useChangeKinds();
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(640);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const rowByKey = useMemo(() => new Map(r.rows.map((x) => [x.key, x])), [r.rows]);
  const calls = cost.calls;
  if (calls.length < 2) return null;

  const run: number[] = [];
  let acc = 0;
  for (const c of calls) run.push((acc += r.priced ? (c.total ?? 0) : c.prompt + c.output));
  const H = 170;
  const L = 52;
  const R = 12;
  const T = 10;
  const STRIP = 14;
  const B = 22 + STRIP + 6;
  const peak = Math.max(acc, 1e-12);
  const step = niceStep(peak / 4);
  const top = Math.ceil(peak / step) * step;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const x = (i: number) => L + (i / (calls.length - 1)) * (W - L - R);
  const y = (v: number) => T + (1 - v / top) * (H - T - B);
  const d = run.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const bw = (W - L - R) / calls.length;
  const stripY = H - B + 6;
  const fmtAxis = r.priced ? usd : tok;
  const pick = (clientX: number) => {
    const rect = box.current!.getBoundingClientRect();
    return Math.max(0, Math.min(calls.length - 1, Math.floor((clientX - rect.left - L) / bw)));
  };
  const hc = hover != null ? calls[hover] : null;
  const hrow = hover != null ? rowByKey.get(r.rowOfCall[hover]) : undefined;
  const label = (k: string) => {
    const row = rowByKey.get(k);
    if (!row) return '—';
    return row.kind === 'idea' ? (kinds.get(row.idea!.id) ? kindLabel(kinds.get(row.idea!.id)!.kind) : 'Change') : row.kind === 'request' ? `Request ${row.task!.index}` : row.kind === 'startup' ? 'Start-up' : 'Unplaced';
  };
  const openCount = open ? r.rowOfCall.filter((k) => k === open).length : 0;

  return (
    <section className="card" aria-labelledby="co-run-h">
      <div className="mg-head">
        <h2 id="co-run-h">{r.priced ? 'Cost so far' : 'Tokens so far'}</h2>
        <CertaintyLabel c={r.priced ? 'Derived' : 'Recorded'} />
      </div>
      <p className="muted small mg-sub">
        The running total, call by call. Steep stretches are where the money went. The strip beneath colours each call by what its row bought.
        {open ? ` Lit: the ${openCount} call${openCount === 1 ? '' : 's'} filed under ${label(open)}.` : ' Open a row above to light its calls.'} Click a call to open its step.
      </p>
      <div className="co-chart" ref={box}>
        <svg width={W} height={H} aria-hidden>
          {ticks.map((t, i) => (
            <g key={i}>
              <line className="co-grid" x1={L} x2={W - R} y1={y(t)} y2={y(t)} />
              <text className="co-tick" x={L - 8} y={y(t) + 3.5} textAnchor="end">
                {fmtAxis(t)}
              </text>
            </g>
          ))}
          <path className="co-line" d={d} />
          {calls.map((_, i) => {
            const k = r.rowOfCall[i];
            const o: SpendOutcome = rowByKey.get(k)?.outcome ?? 'unplaced';
            return <rect key={i} className={`sp-${o}${open && open !== k ? ' co-dim' : ''}`} x={L + i * bw} y={stripY} width={Math.max(1, bw - (bw > 3 ? 0.5 : 0))} height={STRIP} />;
          })}
          <text className="co-tick" x={L} y={H - 4}>
            call 1
          </text>
          <text className="co-tick" x={W - R} y={H - 4} textAnchor="end">
            {calls.length}
          </text>
          {hover != null && (
            <g>
              <line className="co-cross" x1={x(hover)} x2={x(hover)} y1={T} y2={stripY + STRIP} />
              <circle className="co-dot" cx={x(hover)} cy={y(run[hover])} r={4} />
            </g>
          )}
          <rect
            x={L}
            y={0}
            width={W - L - R}
            height={H}
            fill="transparent"
            style={{ cursor: 'pointer' }}
            onPointerMove={(e) => setHover(pick(e.clientX))}
            onPointerLeave={() => setHover(null)}
            onClick={(e) => {
              const id = calls[pick(e.clientX)].eventId;
              if (id) openStep(id);
            }}
          />
        </svg>
        {hc && (
          <div className="co-tip" style={{ left: Math.min(Math.max(x(hover!) + 12, L), W - 220) }}>
            <strong>
              Call {hover! + 1}: {r.priced ? usd(hc.total) : tok(hc.prompt + hc.output) + ' tokens'}
            </strong>
            <span>
              {label(r.rowOfCall[hover!])}
              {hrow ? ` · ${SPEND_OUTCOME[hrow.outcome].label}` : ''}
            </span>
            <span className="muted">
              {tok(hc.prompt)} in ({tok(hc.cacheRead)} from cache) · {tok(hc.output)} out · {fmtAxis(run[hover!])} so far
            </span>
          </div>
        )}
      </div>
      <CallTable r={r} cost={cost} label={label} />
    </section>
  );
}

function CallTable({ r, cost, label }: { r: CostReview; cost: SessionCost; label: (k: string) => string }) {
  const [open, setOpen] = useState(false);
  const N = 500;
  // which part of the harness made each call; a column only when some call came from outside the main thread
  const bySource = cost.calls.some((c) => c.call.source && !isMainThread(c.call.source));
  return (
    <details className="co-calls" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>Every call as a table ({cost.calls.length.toLocaleString()})</summary>
      {open && (
        <div className="table-scroll co-calls-scroll">
          <table className="mg-table co-table">
            <caption className="sr-only">Every model call, its row, tokens and cost</caption>
            <thead>
              <tr>
                <th scope="col">Call</th>
                <th scope="col">Filed under</th>
                <th scope="col">Model</th>
                {bySource && <th scope="col">Made by</th>}
                <th scope="col">Prompt</th>
                <th scope="col">From cache</th>
                <th scope="col">Output</th>
                <th scope="col">Cost</th>
                <th scope="col">Step</th>
              </tr>
            </thead>
            <tbody>
              {cost.calls.slice(0, N).map((c, i) => (
                <tr key={c.call.id + ':' + i}>
                  <td className="num">{i + 1}</td>
                  <td>{label(r.rowOfCall[i])}</td>
                  <td className="mono">{c.call.model || '—'}</td>
                  {bySource && <td>{sourceLabel(c.call.source)}</td>}
                  <td className="num">{tok(c.prompt)}</td>
                  <td className="num">{tok(c.cacheRead)}</td>
                  <td className="num">{tok(c.output)}</td>
                  <td className="num">{usd(c.total)}</td>
                  <td>
                    {c.eventId ? (
                      <button className="co-link" onClick={() => openStep(c.eventId!)}>
                        Open<span className="sr-only"> the step for call {i + 1}</span>
                      </button>
                    ) : (
                      <span className="muted">none</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {cost.calls.length > N && <p className="muted small">First {N} of {cost.calls.length.toLocaleString()} calls.</p>}
        </div>
      )}
    </details>
  );
}

const isMainThread = (s: string) => s === 'repl_main_thread' || s === 'sdk';

/** Claude Code's querySource in words: repl_main_thread and sdk are the main thread, agent:builtin:web-fetch a built-in agent. */
function sourceLabel(s: string | undefined): string {
  if (!s) return '—';
  if (isMainThread(s)) return 'Main thread';
  const agent = /^agent:(?:[^:]+:)?(.+)$/.exec(s);
  return agent ? `${agent[1]} agent` : s;
}

/** A round tick step: 1, 2, 2.5 or 5 times a power of ten. */
function niceStep(v: number): number {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
