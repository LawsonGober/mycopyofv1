// The sidebar's navigation (docs/TASK_NAV_PLAN.md): the overview, then the session's SWE tasks as Claude labelled them,
// largest share first, with the open task's views unfolded under it; then the views outside the task list
// (Costs); views no listed task carries, unscoped; and the SWE tasks not in this session, folded. Keys: 0 the overview, 1–9 the tasks in this order.
//
// When Claude has no answer (off, failed, or labelled nothing) the tasks can't be listed, so the sidebar says so
// (Unknown) and lists every view flat under the overview instead, key 0 the overview and 1–9 the views.
import { LayoutGrid } from 'lucide-react';
import type { SweTask } from '@atv/model';
import { CertaintyLabel } from '../components/Certainty.tsx';
import { useSession } from '../lib/load.ts';
import { navigate, type Route } from '../lib/router.ts';
import type { NavState, TaskState, ViewState } from '../views/nav.ts';
import { KindIcon, kindColor, kindLabel } from '../views/shared/work.tsx';

type SessionRoute = Extract<Route, { page: 'session' }>;

/** What keys 0–9 open, in sidebar order. */
export function navKeys(nav: NavState): { key: string; go: Partial<SessionRoute> }[] {
  const overview = { key: '0', go: { task: null, view: null } };
  if (nav.claude === 'unknown') return [overview, ...nav.flat.slice(0, 9).map((v, i) => ({ key: String(i + 1), go: { task: null, view: v.view.id } }))];
  return [overview, ...nav.tasks.slice(0, 9).map((t, i) => ({ key: String(i + 1), go: { task: t.task, view: null } }))];
}

const plural = (n: number, w: string) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;

export function TaskNav({ nav, route, folded }: { nav: NavState; route: SessionRoute; folded: ViewState[] }) {
  const go = (to: Partial<SessionRoute>) => navigate({ ...route, task: null, view: null, ...to, step: null, file: null });
  const here = (task: SweTask | null, view: string | null) => (route.task ?? null) === task && (route.view ?? null) === view;

  const viewItem = ({ view: v, relevance: r }: ViewState, task: SweTask | null, key?: string) => {
    const I = v.icon;
    return (
      <li key={v.id}>
        <button className="nav-item" data-view={v.id} aria-current={here(task, v.id) ? 'page' : undefined} onClick={() => go({ task, view: v.id })} aria-keyshortcuts={key} title={r.state === 'suggested' ? r.why : undefined}>
          <I size={18} aria-hidden />
          <span>
            {v.title}
            {r.state === 'suggested' && <span className="nav-suggested"> Suggested</span>}
          </span>
          {key && (
            <span className="kbd" aria-hidden>
              {key}
            </span>
          )}
        </button>
      </li>
    );
  };

  const foldedViews = folded.length > 0 && (
    <details className="nav-folded">
      <summary>Not needed for this session ({folded.length})</summary>
      <ul>
        {folded.map(({ view: v, relevance: r }) => (
          <li key={v.id}>
            <button className="nav-item" data-view={v.id} aria-current={here(null, v.id) ? 'page' : undefined} onClick={() => go({ view: v.id })}>
              <span>
                {v.title}
                <span className="nav-why">{r.why}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </details>
  );

  const overview = (
    <ul className="nav-list">
      <li>
        <button className="nav-item" aria-current={here(null, null) ? 'page' : undefined} onClick={() => go({})} aria-keyshortcuts="0">
          <LayoutGrid size={18} aria-hidden />
          <span>Overview</span>
          <span className="kbd" aria-hidden>
            0
          </span>
        </button>
      </li>
    </ul>
  );

  if (nav.claude === 'unknown')
    return (
      <>
        {overview}
        <TasksUnknown />
        <div className="nav-heading" id="nav-views">
          Views
        </div>
        <ul className="nav-list" aria-labelledby="nav-views">
          {nav.flat.map((v, i) => viewItem(v, null, i < 9 ? String(i + 1) : undefined))}
        </ul>
        {foldedViews}
      </>
    );

  const taskRow = (t: TaskState, i: number) => {
    const open = route.task === t.task;
    const key = i < 9 ? String(i + 1) : undefined;
    const pct = Math.round(t.share * 100);
    return (
      <li key={t.task} className={open ? 'nav-task open' : 'nav-task'}>
        <button className="nav-item" data-task={t.task} aria-current={here(t.task, null) ? 'page' : undefined} aria-expanded={open} onClick={() => go({ task: t.task })} aria-keyshortcuts={key}>
          <KindIcon kind={t.task} size={18} />
          <span className="nt-body">
            <span className="nt-name">
              <span>{kindLabel(t.task)}</span>
              <span className="nt-pct">{pct}%</span>
            </span>
            <span className="nt-meta">
              {t.asks.length > 0 && `${plural(t.asks.length, 'request')} · `}
              {plural(t.steps.length, 'step')}
            </span>
            <span className="nt-share" aria-hidden>
              <span style={{ width: `${pct}%`, background: kindColor(t.task) }} />
            </span>
          </span>
          {key && (
            <span className="kbd" aria-hidden>
              {key}
            </span>
          )}
        </button>
        {open && t.views.length > 0 && (
          <ul className="nav-sub" aria-label={`Views for ${kindLabel(t.task).toLowerCase()}`}>
            {t.views.map((v) => viewItem(v, t.task))}
          </ul>
        )}
      </li>
    );
  };

  // views no task in this session lists (Changes in a session that was all exploring): still one click away, unscoped
  const listed = new Set([...nav.tasks.flatMap((t) => t.views), ...nav.cross].map((v) => v.view.id));
  const others = nav.flat.filter((v) => !listed.has(v.view.id));

  return (
    <>
      {overview}
      <div className="nav-heading nav-heading-row" id="nav-tasks">
        <span>Tasks</span> <CertaintyLabel c="Inferred" />
      </div>
      <ul className="nav-list" aria-labelledby="nav-tasks">
        {nav.tasks.map(taskRow)}
      </ul>
      {nav.cross.length > 0 && (
        <>
          <div className="nav-heading" id="nav-cross">
            Whole session
          </div>
          <ul className="nav-list" aria-labelledby="nav-cross">
            {nav.cross.map((v) => viewItem(v, null))}
          </ul>
        </>
      )}
      {others.length > 0 && (
        <>
          <div className="nav-heading" id="nav-others">
            Other views
          </div>
          <ul className="nav-list" aria-labelledby="nav-others">
            {others.map((v) => viewItem(v, null))}
          </ul>
        </>
      )}
      {foldedViews}
      {nav.absent.length > 0 && (
        <details className="nav-folded">
          <summary>Not in this session ({nav.absent.length})</summary>
          <ul className="nav-absent">
            {nav.absent.map((t) => (
              <li key={t}>{kindLabel(t)}</li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

/** The sidebar's line when there are no task labels: Unknown, with the reason. */
function TasksUnknown() {
  const { claude } = useSession();
  const why =
    claude.state === 'error' ? claude.error : claude.state === 'off' ? (claude.how ?? 'Asking Claude is off.') : 'Claude labelled no step with a SWE task.';
  return (
    <div className="nav-unknown" role="note">
      <span className="nav-heading nav-heading-row">
        <span>Tasks</span> <CertaintyLabel c="Unknown" />
      </span>
      <span className="nav-why">{why}</span>
    </div>
  );
}
