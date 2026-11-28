// Where the money went: each change to code (named by its kind of work), and each request that changed no code, most
// expensive first, with what the money bought: the row's left edge is coloured by its outcome (and says it in its
// badge). The bar is the row's whole cost, all of it spent, in one colour for every row: the dark part is the
// change being made, the light part the looking around just before or after it that is filed under it (which change
// that looking around served is Inferred; the cost itself is not in doubt).
import { useState } from 'react';
import { SPEND_OUTCOME, type CostReview, type SpendRow } from '@atv/evidence';
import { certaintyOf, OUTCOME } from '@atv/model';
import { CertaintyLabel } from '../../components/Certainty.tsx';
import { StepChip } from '../../components/StepChip.tsx';
import { useSession } from '../../lib/load.ts';
import { OUTCOME_GLYPH } from '../shared/glyphs.ts';
import { kindLabel, useChangeKinds, type ChangeKind } from '../shared/work.tsx';

const SHOWN = 12;

export const rowDomId = (key: string) => 'co-row-' + key.replace(/[^\w-]/g, '_');

export function SpendList({ r, open, setOpen }: { r: CostReview; open: string | null; setOpen: (k: string | null) => void }) {
  const [all, setAll] = useState(false);
  const openIdx = open ? r.rows.findIndex((x) => x.key === open) : -1;
  const n = all || openIdx >= SHOWN ? r.rows.length : Math.min(SHOWN, r.rows.length);
  const rest = r.rows.slice(n);
  const max = Math.max(...r.rows.map((x) => r.measure(x.total)), 1e-12);
  return (
    <section className="card co-spend" aria-labelledby="co-spend-h">
      <div className="mg-head">
        <h2 id="co-spend-h">Where the money went</h2>
        <CertaintyLabel c={r.priced ? 'Derived' : 'Recorded'} />
      </div>
      <ul className="co-spend-key small" aria-label="Each bar">
        <li>
          <span className="co-key co-key-own" aria-hidden /> Making the change
        </li>
        <li title="Reading, searching and checking just before or after the change, in the same request. Which change it served is Inferred.">
          <span className="co-key co-key-shared" aria-hidden /> Looking around it
        </li>
      </ul>
      {/* the rows scroll inside the card, so the rest of the page stays a short scroll away */}
      <div className="co-rows-scroll" tabIndex={0} role="region" aria-label="Where the money went, one row per change or request">
        <ol className="co-rows">
          {r.rows.slice(0, n).map((x, i) => (
            <Row key={x.key} x={x} rank={i + 1} r={r} max={max} open={open === x.key} onToggle={() => setOpen(open === x.key ? null : x.key)} />
          ))}
        </ol>
        {rest.length > 0 && (
          <button className="linkish co-more" onClick={() => setAll(true)}>
            Show {rest.length} smaller row{rest.length === 1 ? '' : 's'} ({r.fmt(rest.reduce((m, x) => m + r.measure(x.total), 0))} together)
          </button>
        )}
      </div>
    </section>
  );
}

function rowLabel(x: SpendRow, kinds: Map<string, ChangeKind>): string {
  if (x.kind === 'idea') {
    const k = kinds.get(x.idea!.id);
    return k ? kindLabel(k.kind) : 'Change';
  }
  if (x.kind === 'request') return `Request ${x.task!.index}`;
  if (x.kind === 'startup') return 'Start-up';
  return 'Unplaced';
}

function Row({ x, rank, r, max, open, onToggle }: { x: SpendRow; rank: number; r: CostReview; max: number; open: boolean; onToggle: () => void }) {
  const w = (s: { cost: number; tokens: number }) => `${(r.measure({ ...s, calls: 0 }) / max) * 100}%`;
  const o = SPEND_OUTCOME[x.outcome];
  const panel = rowDomId(x.key) + '-p';
  const kinds = useChangeKinds();
  return (
    // the row's outcome is its left edge (and its badge); the bar is one colour for every row
    <li className={`co-row sp-${x.outcome}${open ? ' open' : ''}`}>
      <button id={rowDomId(x.key)} className="co-row-btn" aria-expanded={open} aria-controls={panel} onClick={onToggle}>
        <span className="co-rank" aria-hidden>
          {rank}
        </span>
        <span className="co-row-main">
          <span className="co-row-top">
            <span className="co-kind">{rowLabel(x, kinds)}</span>
            <span className={`badge tone-${o.tone}`} title={o.help}>
              {x.idea && <span aria-hidden>{OUTCOME_GLYPH[x.idea.outcome]}</span>} {x.kind === 'idea' ? OUTCOME[x.idea!.outcome].label : x.kind === 'request' && x.task?.answerOnly ? 'Answered' : o.label}
            </span>
          </span>
          <span className="co-title">{x.kind === 'request' ? `“${x.label}”` : x.label}</span>
          <span className="co-track" aria-hidden title={x.leadUp.calls + x.followUp.calls ? `Making the change ${r.fmt(r.measure(x.own))} · looking around it ${r.fmt(r.measure({ cost: x.leadUp.cost + x.followUp.cost, tokens: x.leadUp.tokens + x.followUp.tokens, calls: 0 }))}` : undefined}>
            <span className="co-own" style={{ width: w(x.own) }} />
            <span className="co-shared" style={{ width: w({ cost: x.leadUp.cost + x.followUp.cost, tokens: x.leadUp.tokens + x.followUp.tokens }) }} />
          </span>
        </span>
        <span className="co-val">
          <strong>{r.fmt(r.measure(x.total))}</strong>
          <span className="muted small">{Math.round(x.share * 100)}%</span>
        </span>
      </button>
      {open && <RowDetail id={panel} x={x} r={r} />}
    </li>
  );
}

function RowDetail({ id, x, r }: { id: string; x: SpendRow; r: CostReview }) {
  const { session: s } = useSession();
  const prompt = x.task?.prompt;
  const outcomeStep = x.idea?.outcomeEventId ? s.byId.get(x.idea.outcomeEventId) : undefined;
  const shared = x.leadUp.calls + x.followUp.calls > 0;
  return (
    <div id={id} className="co-detail">
      {x.idea && (
        <p className="small">
          {x.idea.title} <CertaintyLabel c={certaintyOf(x.idea.titleSource)} /> · {OUTCOME[x.idea.outcome].long}
          {outcomeStep && (
            <>
              {' '}
              <StepChip e={outcomeStep} />
            </>
          )}
        </p>
      )}
      {prompt && (
        <p className="small co-req">
          <span className="muted">{x.kind === 'idea' ? 'Served request' : 'Request'} {x.task!.index}: </span>
          <StepChip e={prompt} />
        </p>
      )}
      {x.kind === 'startup' && <p className="small muted">Calls made before your first request: loading the session, instructions and tools.</p>}
      {x.kind === 'unplaced' && <p className="small muted">These calls carry usage but no step the log can tie them to. <CertaintyLabel c="Unknown" /></p>}
      <dl className="co-split small">
        <div>
          <dt>{x.kind === 'idea' ? 'Its own steps' : 'All of it'}</dt>
          <dd>
            {r.fmt(r.measure(x.own))} · {x.own.calls} call{x.own.calls === 1 ? '' : 's'} <CertaintyLabel c={r.priced ? 'Derived' : 'Recorded'} />
          </dd>
        </div>
        {shared && (
          <>
            <div>
              <dt>Lead-up</dt>
              <dd>
                {r.fmt(r.measure(x.leadUp))} · {x.leadUp.calls} call{x.leadUp.calls === 1 ? '' : 's'} <CertaintyLabel c="Inferred" />
              </dd>
            </div>
            <div>
              <dt>Follow-up</dt>
              <dd>
                {r.fmt(r.measure(x.followUp))} · {x.followUp.calls} call{x.followUp.calls === 1 ? '' : 's'} <CertaintyLabel c="Inferred" />
              </dd>
            </div>
          </>
        )}
        <div>
          <dt>Tokens</dt>
          <dd>{x.total.tokens.toLocaleString()}</dd>
        </div>
        {x.kind === 'idea' && (
          <div>
            <dt>Lines</dt>
            <dd>
              <span className="delta-add">+{x.added}</span>
              <span className="delta-del">−{x.removed}</span>
            </dd>
          </div>
        )}
      </dl>
      {x.top.length > 0 && (
        <>
          <h3 className="co-h3">Costliest steps</h3>
          <ul className="co-top">
            {x.top.map((t) => {
              const e = s.byId.get(t.eventId);
              return e ? (
                <li key={t.eventId}>
                  <span className="co-top-v">{r.fmt(r.priced ? t.cost : t.tokens)}</span> <StepChip e={e} />
                </li>
              ) : null;
            })}
          </ul>
        </>
      )}
    </div>
  );
}
