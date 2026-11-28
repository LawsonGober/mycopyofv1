// A SWE task's page (docs/TASK_NAV_PLAN.md, level 1 → 2): Claude's summary of the work, the timeline cut to this
// task's marks with everything Claude found about it below (each finding opening to its steps), the views built for
// this kind of work, then the requests it served and its actions by family. Views first, prose never: the
// requests are Claude's split of your own words, and the actions open to the steps behind them.
import { ActionMix } from '../components/ActionMix.tsx';
import { CertaintyLabel } from '../components/Certainty.tsx';
import { RequestList } from '../components/RequestList.tsx';
import { ViewCard } from '../components/ViewCard.tsx';
import { useSession } from '../lib/load.ts';
import { Timeline } from '../timeline/Timeline.tsx';
import type { TaskState } from '../views/nav.ts';
import { KindIcon, kindLabel, useWork } from '../views/shared/work.tsx';
import { taskCost } from './cost.ts';
import { Findings } from './Findings.tsx';
import { taskSummary } from './summary.ts';
import './tasks.css';

export function TaskPage({ state: t }: { state: TaskState }) {
  const { cost, claude } = useSession();
  const work = useWork();
  const c = taskCost(cost, work, t.task);
  const summary = claude.state === 'done' ? taskSummary(claude.profile, t.task) : '';
  return (
    <>
      <header className="view-head tp-head">
        <h1 id="view-title">
          <KindIcon kind={t.task} size={22} /> {kindLabel(t.task)}
        </h1>
        <CertaintyLabel c="Inferred" />
        {c && (
          <span className="tp-cost" title="Model calls made by this task’s steps, at list price">
            {c}
          </span>
        )}
      </header>
      {summary && <p className="tp-summary">{summary}</p>}
      <Timeline key={t.task} task={t.task} />
      <Findings task={t.task} />

      <h2 className="tp-section">Views</h2>
      {t.views.length > 0 && (
        <div className="tp-views">
          {t.views.map((v) => (
            <ViewCard key={v.view.id} state={v} task={t.task} />
          ))}
        </div>
      )}
      {t.folded.map(({ view: v, relevance: r }) => (
        <p key={v.id} className="tp-empty muted small">
          {v.title}: {r.why} <CertaintyLabel c={r.certainty ?? 'Derived'} />
        </p>
      ))}
      {!t.views.length && !t.folded.length && <p className="tp-empty muted">No view for this task yet.</p>}

      <div className="tp-grid">
        <section className="card" aria-labelledby="tp-req">
          <h2 id="tp-req">
            Requests <CertaintyLabel c="Inferred" />
          </h2>
          <RequestList asks={t.asks} kind={t.task} />
        </section>
        <section className="card" aria-labelledby="tp-act">
          <h2 id="tp-act">Actions</h2>
          <ActionMix steps={t.steps} />
        </section>
      </div>
    </>
  );
}
