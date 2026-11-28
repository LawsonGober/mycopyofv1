// Costs. Changes ranked by what they cost, each with what the money bought (docs/MVP_PLAN.md §5.5).
//
//   ┌ Total ── the session's cost, and what it bought as one labelled bar ─────────────────────────────────────────┐
//   ┌ Money savers: what it spent that it didn't need to, each with steps, a suggestion and how it was estimated ┐
//   ┌ Where the money went ──────────────────────────────┐ ┌ Where the effort went: new / fixing / questions /   ┐
//   │ each idea (and each request that changed no code), │ │ abandoned                                           │
//   │ most expensive first, with its outcome; the bar    │ ├ What each bug cost to fix ──────────────────────────┤
//   │ splits its own steps from the lead-up and follow-up│ ├ Tokens vs cost: where the cache sits                │
//   │ filed under it; opens to its costliest steps       │ ├ The harness's own count · Plan and limits           │
//   ├ What each kind of artifact cost: the agent's words,│ ├ Prices used                                         │
//   │ tool calls, code, reasoning, what came in, and all │ └─────────────────────────────────────────────────────┘
//   │ of it read again; the costliest single artifacts   │
//   ├ Cost so far: the running total, call by call,      │
//   │ with a strip showing which row each call went to   │
//   └────────────────────────────────────────────────────┘
// Keys: j / k move through the rows, Enter opens one, Esc closes it.
import { useEffect, useMemo, useState } from 'react';
import { buildCostReview, buildEfficiency, costByArtifact, moneySavers, sessionCost, SPEND_ORDER, SPEND_OUTCOME, type ArtifactCost, type CostReview, type Efficiency, type SaverReport } from '@atv/evidence';
import type { Session } from '@atv/model';
import { CertaintyLabel } from '../../components/Certainty.tsx';
import { typingIn } from '../../lib/format.ts';
import { EMPTY_BOOK, useSession } from '../../lib/load.ts';
import { useRoute } from '../../lib/router.ts';
import { ArtifactPanel } from './Artifacts.tsx';
import { Bugs, Composition, Effort, PlanCard, Prices, Recorded } from './Panels.tsx';
import { RunningCost } from './RunningCost.tsx';
import { CostByKind } from './ByKind.tsx';
import { ForWork } from '../shared/work.tsx';
import { SaverPanel } from './Savers.tsx';
import { rowDomId, SpendList } from './Spend.tsx';
import { decisionTree, sessionErrors } from '../shared/review.ts';
import { ViewFrame } from '../ViewFrame.tsx';
import '../shared/panels.css';
import './costs.css';

export interface CostsModel {
  review: CostReview;
  eff: Efficiency;
  cost: ReturnType<typeof sessionCost>;
  artifacts: ArtifactCost;
  savers: SaverReport;
}

const models = new WeakMap<Session, CostsModel>();

export function useCosts(): CostsModel {
  const { session: s, story, cost, prices } = useSession();
  return useMemo(() => {
    const hit = models.get(s);
    if (hit) return hit;
    // no price list reached the app: still count tokens, and say nothing is priced
    const c = cost ?? sessionCost(s, story, EMPTY_BOOK);
    const eff = buildEfficiency(s, story, decisionTree(s, story), sessionErrors(s, story), c);
    const review = buildCostReview(s, story, c, eff);
    const artifacts = costByArtifact(s, c);
    const m = { review, eff, cost: c, artifacts, savers: moneySavers(s, c, artifacts, { story, review, book: prices }) };
    models.set(s, m);
    return m;
  }, [s, story, cost, prices]);
}

export function CostsView() {
  const { review: r, eff, cost, artifacts, savers } = useCosts();
  const route = useRoute();
  const drawerOpen = route.page === 'session' && (!!route.step || !!route.file);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (drawerOpen || typingIn(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'j' || e.key === 'k') {
        if (!r.rows.length) return;
        const i = open ? r.rows.findIndex((x) => x.key === open) : -1;
        const next = r.rows[Math.max(0, Math.min(r.rows.length - 1, i + (e.key === 'j' ? 1 : -1)))] ?? r.rows[0];
        setOpen(next.key);
        requestAnimationFrame(() => document.getElementById(rowDomId(next.key))?.focus());
      } else if (e.key === 'Escape' && open) setOpen(null);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <ViewFrame id="costs" placeholder={false}>
      {/* The total and what it bought, as one bar. The rest of the old summary is said where it belongs: the method under
          "Where the money went", the harness's count in its own card, prices and unpriced models under "Prices used". */}
      {r.total.calls > 0 && (
        <section className="card co-sum" aria-labelledby="co-h">
          <h2 id="co-h" className="sr-only">
            Total
          </h2>
          <p className="co-total">
            <strong>{r.fmt(r.measure(r.total))}</strong>
            <span className="muted small">
              {r.priced ? 'at list price · ' : ''}
              {r.total.calls.toLocaleString()} model call{r.total.calls === 1 ? '' : 's'}
            </span>
          </p>
          <OutcomeBar r={r} />
        </section>
      )}

      {!r.total.calls ? (
        <section className="card" aria-labelledby="co-none">
          <h2 id="co-none">Nothing to count</h2>
          <p className="muted">
            This log records no token usage for any model call, so neither tokens nor cost can be shown. <CertaintyLabel c="Unknown" />
          </p>
        </section>
      ) : (
        <div className="co-cols">
          <div className="co-main">
            <SaverPanel r={savers} />
            <SpendList r={r} open={open} setOpen={setOpen} />
            <ArtifactPanel a={artifacts} />
            <RunningCost r={r} cost={cost} open={open} />
          </div>
          <div className="co-side">
            <CostByKind cost={cost} />
            <Effort r={r} eff={eff} />
            <ForWork kinds={['debug', 'test']} has={eff.bugs.length > 0} title="Cost to fix each issue">
              <Bugs r={r} eff={eff} />
            </ForWork>
            <Composition cost={cost} />
            {cost.recorded && <Recorded cost={cost} />}
            <PlanCard />
            <Prices cost={cost} />
          </div>
        </div>
      )}
    </ViewFrame>
  );
}

/** Spend by what it bought, as one bar. Every segment is named in the legend beneath it, with its amount. */
function OutcomeBar({ r }: { r: CostReview }) {
  const whole = r.measure(r.total) || 1;
  const parts = SPEND_ORDER.filter((o) => r.measure(r.byOutcome[o]) > 0);
  return (
    <div className="co-outcomes">
      <div className="co-bar" aria-hidden>
        {parts.map((o) => (
          <span key={o} className={`co-seg sp-${o}`} style={{ flexGrow: r.measure(r.byOutcome[o]) / whole }} />
        ))}
      </div>
      <ul className="co-legend small" aria-label="Spend by what it bought">
        {parts.map((o) => (
          <li key={o} title={SPEND_OUTCOME[o].help}>
            <span className={`co-sw sp-${o}`} /> {SPEND_OUTCOME[o].label} <strong>{r.fmt(r.measure(r.byOutcome[o]))}</strong> <span className="muted">{Math.round((r.measure(r.byOutcome[o]) / whole) * 100)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
