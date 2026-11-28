// What each kind of artifact cost (#81): every call's tokens shared out by what caused them. The agent's words, tool
// calls, code and reasoning; what came back from tools and your prompts; and all of it re-read on later calls. One row
// per kind: its colour and name, its cost and share, and a bar on one scale split into written / came in / read again
// (the same three shades in every row). Then the costliest single artifacts, each opening its step.
import { useState } from 'react';
import { ARTIFACT, tok, usd, type ArtifactCost, type ArtifactItem, type ArtifactSpend } from '@atv/evidence';
import type { TraceEvent } from '@atv/model';
import { CertaintyLabel } from '../../components/Certainty.tsx';
import { StepChip } from '../../components/StepChip.tsx';
import { useSession } from '../../lib/load.ts';

const TOP = 5;

export function ArtifactPanel({ a }: { a: ArtifactCost }) {
  const { session: s } = useSession();
  const [more, setMore] = useState(false);
  const fmt = (x: ArtifactSpend) => (a.priced ? usd(x.cost) : tok(Math.round(x.tokens)));
  const m = (x: ArtifactSpend) => a.measure(x);
  const whole = m(a.total) || 1;
  const max = Math.max(...a.rows.map((r) => m(r.total)), 1e-12);
  const pct = (x: ArtifactSpend) => `${Math.round((m(x) / whole) * 100)}%`;
  const top = a.top.slice(0, more ? a.top.length : TOP);
  const parts = (r: ArtifactCost['rows'][number]) =>
    [
      ['written', 'Written', r.wrote],
      ['came', 'Came in', r.arrived],
      ['again', 'Read again', r.carried],
    ] as const;
  return (
    <section className="card co-art" aria-labelledby="co-art-h">
      <div className="mg-head">
        <h2
          id="co-art-h"
          title={`Every call’s tokens, shared out by what caused them: what the agent wrote, what came in from its tools and your prompts, and everything read again on each later call until the context was compacted. Sizes are estimated from length${a.priced ? '' : '; nothing is priced, so this counts tokens'}.`}
        >
          What each kind of artifact cost
        </h2>
      </div>
      {/* the key uses the same three columns as the amounts under each bar, so each label sits over its numbers */}
      <ul className="co-ak-parts co-ak-key small" aria-label="Each bar">
        <li title="Output tokens the agent spent producing it">
          <span className="co-key co-ak-written" aria-hidden /> Written
        </li>
        <li title="The call it first appeared on">
          <span className="co-key co-ak-came" aria-hidden /> Came in
        </li>
        <li title="Read again on later calls: from cache, or sent again when the cache had expired">
          <span className="co-key co-ak-again" aria-hidden /> Read again
        </li>
      </ul>
      <ul className="co-ak">
        {a.rows.map((r) => {
          return (
            <li key={r.kind} className="co-ak-row" title={ARTIFACT[r.kind].help}>
              <span className="co-ak-name">
                <span className={`co-sw ar-${r.kind}`} aria-hidden /> {ARTIFACT[r.kind].label} <CertaintyLabel c={r.certainty} />
              </span>
              <span className="co-ak-n">
                <strong>{fmt(r.total)}</strong> <span className="muted small">{pct(r.total)}</span>
              </span>
              <span className="co-ak-bar" aria-hidden>
                {parts(r).map(([k, , x]) => (
                  <i key={k} className={`co-ak-${k}`} style={{ width: `${(m(x) / max) * 100}%` }} />
                ))}
              </span>
              {/* the three pieces of the bar, in the key's order and in the same columns on every row */}
              <span className="co-ak-parts small">
                {parts(r).map(([k, label, x]) => (
                  <span key={k}>
                    <span className={`co-key co-ak-${k}`} aria-hidden />
                    <span className="sr-only">{label} </span>
                    {x.tokens ? fmt(x) : '—'}
                  </span>
                ))}
              </span>
            </li>
          );
        })}
      </ul>

      {a.top.length > 0 && (
        <>
          <h3 className="co-h3">The costliest single artifacts</h3>
          <ol className="co-ak-top">
            {top.map((it) => (
              <TopItem key={it.key} it={it} fmt={fmt} e={s.byId.get(it.eventId)} />
            ))}
          </ol>
          {a.top.length > TOP && (
            <button className="co-more" onClick={() => setMore(!more)} aria-expanded={more}>
              {more ? 'Show fewer' : `Show ${a.top.length - TOP} more`}
            </button>
          )}
        </>
      )}

      <details className="co-unknowns">
        <summary>How this is split</summary>
        <ul>
          {a.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      </details>
    </section>
  );
}

/** One costly artifact: its cost, the step that made or brought it in, and how long it stayed in the context. */
function TopItem({ it, fmt, e }: { it: ArtifactItem; fmt: (x: ArtifactSpend) => string; e: TraceEvent | undefined }) {
  return (
    <li>
      <strong className="co-ak-top-n">{fmt(it.total)}</strong>
      <span className="co-ak-top-what">
        <span className={`co-sw ar-${it.kind}`} title={ARTIFACT[it.kind].label} aria-label={ARTIFACT[it.kind].label} role="img" />
        {e ? <StepChip e={e} label={it.label} /> : <span>{it.label}</span>}
      </span>
      <span className="muted small co-ak-top-meta">
        {tok(Math.round(it.size))} tokens{it.carriedCalls ? ` · read again ${it.carriedCalls}×` : ''}
      </span>
    </li>
  );
}
