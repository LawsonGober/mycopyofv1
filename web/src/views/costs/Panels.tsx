// The Costs view's side column: where the effort went, what each bug cost to fix, tokens against cost, the harness's
// own count, plan limits, and the prices used. Ported from backtrack's Efficiency view and tally's Session view.
import { BUCKET, EFFORT_ORDER, perM, tok, usd, type CostReview, type Efficiency, type SessionCost } from '@atv/evidence';
import { CertaintyLabel } from '../../components/Certainty.tsx';
import { openStep } from '../../components/StepChip.tsx';
import { dateTime, duration } from '../../lib/format.ts';
import { useSession } from '../../lib/load.ts';
import { navigate, parseHash } from '../../lib/router.ts';

const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');

/**
 * New work / fixing bugs / answering / abandoned: every model call filed by what it was for, one bar each on the
 * session's scale (like "Cost to fix each issue"), with its share and the active time it took.
 */
export function Effort({ r, eff }: { r: CostReview; eff: Efficiency }) {
  const total = EFFORT_ORDER.reduce((n, b) => n + r.measure(eff.buckets[b]), 0);
  const ms = EFFORT_ORDER.reduce((n, b) => n + eff.buckets[b].ms, 0);
  const rows = EFFORT_ORDER.filter((b) => r.measure(eff.buckets[b]) > 0 || eff.buckets[b].ms > 0);
  return (
    <section className="card" aria-labelledby="co-eff-h">
      <div className="mg-head">
        <h2 id="co-eff-h" title="Every call filed by what it was for. Fixing runs from a failure (or your report) to the fix; abandoned is work on approaches it later gave up.">
          Where the effort went
        </h2>
        <span className="muted small" title="Active time: gaps over five minutes don’t count.">
          {duration(ms)} active
        </span>
      </div>
      <ul className="co-eff">
        {rows.map((b) => {
          const v = r.measure(eff.buckets[b]);
          return (
            <li key={b} className="co-eff-row" title={BUCKET[b].help}>
              <span className="co-eff-label">
                <span className={`co-sw ef-${b}`} aria-hidden /> {BUCKET[b].label}
              </span>
              <span className="co-eff-n">{r.fmt(v)}</span>
              <span className="co-eff-bar" aria-hidden>
                <i className={`ef-${b}`} style={{ width: `${total ? (v / total) * 100 : 0}%` }} />
              </span>
              <span className="co-eff-meta small muted">
                {pct(v, total)} · {duration(eff.buckets[b].ms)}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * What each problem cost to fix, as one bar per problem on a shared scale, costliest first: its status as a word,
 * its title, and the cost. A row opens the step where it first failed or was reported; the Issues page has the rest.
 * The cost is every call from the first failure (or report) to the fix, or to the end of the request that answered it.
 * No total: two issues worked on at the same time share calls, so their costs overlap.
 */
export function Bugs({ r, eff }: { r: CostReview; eff: Efficiency }) {
  const toIssues = () => {
    const rt = parseHash(location.hash);
    if (rt.page === 'session') navigate({ ...rt, view: 'cause', step: null });
  };
  const amount = (b: Efficiency['bugs'][number]) => (r.priced ? b.costToFix : b.tokensToFix);
  const rows = [...eff.bugs].sort((a, b) => amount(b) - amount(a));
  const max = Math.max(...rows.map(amount), 0) || 1;
  const STATUS = { fixed: { word: 'Fixed', tone: 'good' }, open: { word: 'Failing', tone: 'bad' }, unknown: { word: 'Unconfirmed', tone: 'warn' } } as const;
  return (
    <section className="card" aria-labelledby="co-bugs-h">
      <div className="mg-head">
        <h2 id="co-bugs-h">Cost to fix each issue</h2>
        {rows.length > 0 && (
          <button className="co-link small" onClick={toIssues}>
            Open Issues
          </button>
        )}
      </div>
      {!rows.length ? (
        <p className="muted small">No issues in this session.</p>
      ) : (
        <ol className="co-bugs">
          {rows.map((b) => {
            const st = STATUS[b.t.status as keyof typeof STATUS] ?? STATUS.unknown;
            const title = b.t.title.replace(/\s+/g, ' ').trim();
            const detail = [b.attempts > 1 ? `${b.attempts} tries` : '', b.timeToFixMs != null ? `fixed in ${duration(b.timeToFixMs)}` : ''].filter(Boolean).join(' · ');
            return (
              <li key={b.t.id}>
                <button className="co-bug" onClick={() => openStep(b.t.occurrences[0].eventId)} title={`${title}${detail ? `\n${detail}` : ''}`}>
                  <span className={`badge tone-${st.tone}`}>{st.word}</span>
                  <span className="co-bug-t">{title}</span>
                  <span className="co-bug-bar" aria-hidden>
                    <i style={{ width: `${(amount(b) / max) * 100}%` }} />
                  </span>
                  <span className="co-bug-n">{r.fmt(amount(b))}</span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

const PARTS = [
  { k: 'fresh', label: 'Fresh input', help: 'Prompt tokens read for the first time' },
  { k: 'cacheWrite', label: 'Cache writes', help: 'Prompt tokens stored in the provider’s cache for later calls' },
  { k: 'cacheRead', label: 'Cache reads', help: 'Prompt tokens served from the cache, billed at a fraction of input' },
  { k: 'output', label: 'Output', help: 'Tokens the model wrote, including reasoning' },
] as const;

/** Where the tokens are against where the cost is: cache reads dominate tokens but rarely the bill. */
export function Composition({ cost: c }: { cost: SessionCost }) {
  const priced = c.cost.total > 0;
  const t = c.tokens;
  return (
    <section className="card" aria-labelledby="co-comp-h">
      <div className="mg-head">
        <h2 id="co-comp-h">Tokens against cost</h2>
        <CertaintyLabel c="Recorded" />
      </div>
      <div className="co-comp" aria-hidden>
        <span className="small muted">Tokens</span>
        <div className="co-bar sm">
          {PARTS.filter((p) => t[p.k] > 0).map((p) => (
            <span key={p.k} className={`co-seg tk-${p.k}`} style={{ flexGrow: t[p.k] / (t.total || 1) }} />
          ))}
        </div>
        {priced && (
          <>
            <span className="small muted">Cost</span>
            <div className="co-bar sm">
              {PARTS.filter((p) => c.cost[p.k] > 0).map((p) => (
                <span key={p.k} className={`co-seg tk-${p.k}`} style={{ flexGrow: c.cost[p.k] / c.cost.total }} />
              ))}
            </div>
          </>
        )}
      </div>
      <table className="mg-table co-table">
        <caption className="sr-only">Tokens and cost by kind of token</caption>
        <thead>
          <tr>
            <th scope="col">Kind</th>
            <th scope="col">Tokens</th>
            <th scope="col">Share</th>
            {priced && <th scope="col">Cost</th>}
            {priced && <th scope="col">Share</th>}
          </tr>
        </thead>
        <tbody>
          {PARTS.map((p) => (
            <tr key={p.k} title={p.help}>
              <th scope="row">
                <span className={`co-sw tk-${p.k}`} aria-hidden /> {p.label}
              </th>
              <td className="num">{tok(t[p.k])}</td>
              <td className="num">{pct(t[p.k], t.total)}</td>
              {priced && <td className="num">{usd(c.cost[p.k])}</td>}
              {priced && <td className="num">{pct(c.cost[p.k], c.cost.total)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted small co-note">
        Largest prompt {tok(c.peakPrompt)}
        {c.window ? ` of a ${tok(c.window)} window` : ''}
        {t.reasoning ? ` · ${tok(t.reasoning)} reasoning tokens, counted in output` : ''}.
      </p>
    </section>
  );
}

/** The harness's own running cost, beside our estimate for the same calls. */
export function Recorded({ cost: c }: { cost: SessionCost }) {
  const r = c.recorded!;
  return (
    <section className="card" aria-labelledby="co-rec-h">
      <h2 id="co-rec-h">The harness’s own count</h2>
      <dl className="co-vs">
        <div>
          <dt>It recorded</dt>
          <dd>
            {usd(r.totalUSD)} <CertaintyLabel c="Recorded" />
          </dd>
        </div>
        <div>
          <dt>Our estimate, same calls</dt>
          <dd>
            {usd(r.ours)} <CertaintyLabel c="Derived" />
          </dd>
        </div>
      </dl>
      {(r.partial || r.hidden.length > 0) && (
        <p className="small muted">
          {r.partial ? `Compared over the first ${r.atCalls} of ${c.calls.length} calls, where it last saved its count. ` : ''}
          {r.hidden.length > 0 && `It includes ${r.hidden.map((h) => `${h.model} (${usd(h.costUSD)})`).join(', ')}, which never appears in the transcript.`}
        </p>
      )}
    </section>
  );
}

export function PlanCard() {
  const { session: s } = useSession();
  const p = s.plan;
  if (!p || (!p.plan && !p.limits.length)) return null;
  const win = (m: number) => (m >= 10080 ? 'Weekly limit' : m >= 1440 ? `${Math.round(m / 1440)}-day limit` : `${Math.round(m / 60)}-hour limit`);
  return (
    <section className="card" aria-labelledby="co-plan-h">
      <div className="mg-head">
        <h2 id="co-plan-h">Plan and limits</h2>
        <CertaintyLabel c="Recorded" />
      </div>
      <p className="muted small mg-sub">{p.plan ? `This session ran on a ${p.plan} subscription: a flat fee, so the cost here is what the same tokens would cost through the API.` : 'The log records rate-limit use at its end.'}</p>
      {p.limits.map((l) => (
        <div key={l.name} className="co-meter-row small">
          <span>{win(l.windowMinutes)}</span>
          <span className="co-meter" role="meter" aria-valuenow={Math.round(l.usedPercent)} aria-valuemin={0} aria-valuemax={100} aria-label={`${win(l.windowMinutes)} used`}>
            <span style={{ width: `${Math.min(100, l.usedPercent)}%` }} />
          </span>
          <span>{Math.round(l.usedPercent)}% used</span>
        </div>
      ))}
    </section>
  );
}

/**
 * Which price each model got: one row per model with its cost and a bar of its share of the session, its four
 * prices per million tokens as small tiles, and its calls and tokens. How the name matched is the model's tooltip.
 */
export function Prices({ cost: c }: { cost: SessionCost }) {
  const { prices } = useSession();
  const total = c.models.reduce((n, m) => n + (m.cost ?? 0), 0);
  const source = prices.sources.length
    ? prices.sources.map((x) => `${x.name}${x.fetchedAt ? `, ${dateTime(Date.parse(x.fetchedAt))}` : ''}`).join('; ')
    : 'No price list';
  return (
    <section className="card" aria-labelledby="co-prices-h">
      <div className="mg-head">
        <h2 id="co-prices-h" title="Standard list prices per million tokens. Batch, priority and regional rates and discounts aren’t applied.">
          Prices used
        </h2>
        <span className="muted small" title={prices.sources.map((x) => `${x.name}${x.license ? ` (${x.license})` : ''}`).join('; ') + (prices.bundled ? ' · bundled with the app' : '')}>
          {source}
        </span>
      </div>
      {!c.models.length && <p className="muted small">No model calls to price.</p>}
      <ul className="co-models">
        {c.models.map((m) => (
          <li key={m.model} className="co-model">
            <span className="co-model-name" title={`${m.note}${m.entry && !m.firstParty ? '. The maker’s own price may differ.' : ''}`}>
              <span className="mono">{m.model}</span> <CertaintyLabel c={m.how === 'exact' ? 'Derived' : m.how === 'close' ? 'Inferred' : 'Unknown'} />
            </span>
            {m.cost == null ? <span className="badge tone-warn">Not priced</span> : <strong className="co-model-n">{usd(m.cost)}</strong>}
            {c.models.length > 1 && (
              <span className="co-model-bar" aria-hidden>
                <i style={{ width: `${total && m.cost ? (m.cost / total) * 100 : 0}%` }} />
              </span>
            )}
            {m.entry && (
              <dl className="co-rates" aria-label="Price per million tokens">
                {[
                  ['Input', m.entry.i],
                  ['Output', m.entry.o],
                  ['Cache write', m.entry.cw],
                  ['Cache read', m.entry.cr],
                ].map(([k, v]) => (
                  <div key={k as string}>
                    <dt>{k}</dt>
                    <dd>{perM(v as number | undefined)}</dd>
                  </div>
                ))}
              </dl>
            )}
            <span className="co-model-use small muted">
              {m.calls.toLocaleString()} call{m.calls === 1 ? '' : 's'} · {tok(m.tokens)} tokens
            </span>
          </li>
        ))}
      </ul>
      {c.incomplete && (
        <p className="small">
          {c.incomplete} <CertaintyLabel c="Unknown" />
        </p>
      )}
    </section>
  );
}
