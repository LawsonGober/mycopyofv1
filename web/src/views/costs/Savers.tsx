// Money savers (#82): where this session spent money it didn't need to, biggest saving first. Each is one row: what
// kind of waste, the saving, and a bar of its share of the session's cost. Opening a row shows what happened, what to
// do differently next time, the steps involved and how the saving was estimated. Savings can overlap, so they aren't
// added up. Checks that found nothing are named at the bottom, so a clean result is stated rather than silent.
import { SAVER, tok, usd, type ArtifactSpend, type Saver, type SaverReport } from '@atv/evidence';
import { CertaintyLabel } from '../../components/Certainty.tsx';
import { StepChip } from '../../components/StepChip.tsx';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { useSession } from '../../lib/load.ts';

const STEPS = 4;

export function SaverPanel({ r }: { r: SaverReport }) {
  const { cost } = useSession();
  const fmt = (x: ArtifactSpend) => (r.priced ? usd(x.cost) : `${tok(Math.round(x.tokens))} tokens`);
  // the bar's scale: the whole session, so each bar reads as a share of what it cost
  const whole = r.priced ? (cost?.cost.total ?? 0) : (cost?.tokens.total ?? 0);
  const ran = r.checks.filter((c) => c.ran);
  const quiet = ran.filter((c) => !r.savers.some((x) => x.kind === c.kind));
  const skipped = r.checks.filter((c) => !c.ran);
  return (
    <section className="card co-sv" aria-labelledby="co-sv-h">
      <div className="mg-head">
        <h2 id="co-sv-h" title="Each saving is an estimate, and they can overlap, so they aren’t added up.">
          Money savers
        </h2>
      </div>
      {r.savers.length ? (
        <ol className="co-sv-list">
          {r.savers.map((x) => (
            <SaverItem key={x.kind} x={x} fmt={fmt} share={whole > 0 ? r.measure(x.saving) / whole : null} />
          ))}
        </ol>
      ) : (
        <p className="co-sv-none">No money savers found in this session.</p>
      )}
      <details className="co-unknowns">
        <summary>What was checked</summary>
        <ul>
          {quiet.map((c) => (
            <li key={c.kind}>{SAVER[c.kind].label}: nothing found.</li>
          ))}
          {skipped.map((c) => (
            <li key={c.kind}>
              {SAVER[c.kind].label}: didn’t run. {c.why}
            </li>
          ))}
          {r.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      </details>
    </section>
  );
}

function SaverItem({ x, fmt, share }: { x: Saver; fmt: (s: ArtifactSpend) => string; share: number | null }) {
  const { session: s } = useSession();
  const [open, setOpen] = useState(false);
  const steps = x.steps.map((id) => s.byId.get(id)).filter((e) => !!e);
  const pct = share == null ? null : Math.min(1, share);
  const id = `co-sv-${x.kind}`;
  return (
    <li className={`co-sv-item${open ? ' open' : ''}`}>
      <button className="co-sv-head" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={16} aria-hidden /> : <ChevronRight size={16} aria-hidden />}
        <span className="co-sv-kind">
          {SAVER[x.kind].label} <CertaintyLabel c={x.certainty} />
        </span>
        <strong className="co-sv-amt">{fmt(x.saving)}</strong>
        <span className="co-sv-bar" aria-hidden>
          <i style={{ width: `${(pct ?? 0) * 100}%` }} />
        </span>
        <span className="co-sv-pct small muted">{pct == null ? '' : `${pct < 0.01 ? '<1' : Math.round(pct * 100)}% of the session`}</span>
      </button>
      {open && (
        <div className="co-sv-body" id={id}>
          <p className="co-sv-title">{x.title}</p>
          <p className="co-sv-tip">{x.suggestion}</p>
          {steps.length > 0 && (
            <p className="co-sv-steps small">
              {steps.slice(0, STEPS).map((e) => (
                <StepChip key={e.id} e={e} />
              ))}
              {steps.length > STEPS && <span className="muted"> +{steps.length - STEPS} more</span>}
            </p>
          )}
          <p className="co-sv-how small muted">{x.how}</p>
        </div>
      )}
    </li>
  );
}
