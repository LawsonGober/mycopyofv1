// Mounts the page the route names. No view opens the session overview, with or without Claude's task labels, and a task
// with no view its task page (tasks/); a task the session doesn't have, or a view not listed under it, drops the task
// from the route, and an unknown view id goes back to the overview. A view folded out for this session (nothing to
// show) gets a one-card explanation instead of its own empty shell. A view that throws is caught here, so one broken
// view never takes the shell down. When a period is picked, every page reads it.
import { Component, useEffect, useState, type ReactNode } from 'react';
import { CertaintyLabel } from '../components/Certainty.tsx';
import { usePeriod, useSession } from '../lib/load.ts';
import { navigate, type Route } from '../lib/router.ts';
import { CurrentView } from './define.ts';
import { useNav, useViews } from './registry.ts';
import { Overview } from '../tasks/Overview.tsx';
import { TaskPage } from '../tasks/TaskPage.tsx';
import { ViewFrame } from './ViewFrame.tsx';
import { protoPage, useProto } from '../proto/proto.ts';
import { ProtoView } from '../proto/ProtoView.tsx';

type SessionRoute = Extract<Route, { page: 'session' }>;

export function ViewHost({ route }: { route: SessionRoute }) {
  const { sessionKey } = useSession();
  const { period } = usePeriod();
  const unscoped = useViews();
  const nav = useNav();
  const task = route.task ? nav.tasks.find((t) => t.task === route.task) : undefined;
  // under a task, its views (relevance run for that task); otherwise the unscoped lists
  const shown = task ? task.views : unscoped.shown;
  const folded = task ? task.folded : unscoped.folded;
  const showing = shown.find((x) => x.view.id === route.view);
  const hidden = folded.find((x) => x.view.id === route.view);
  const [anyway, setAnyway] = useState<string | null>(null);
  const landing = !route.view && (!route.task || !!task);
  // a prototype page (#119), only while the sidebar's switch is on; off, its link falls back to the overview
  const proto = useProto() && !route.task ? protoPage(route.view) : null;

  useEffect(() => {
    if (landing || proto) return;
    if (route.task && !task) navigate({ ...route, task: null }, { replace: true });
    else if (!showing && !hidden) navigate(task && route.view ? { ...route, task: null } : { ...route, view: null }, { replace: true });
  }, [landing, proto, task, showing, hidden, route]);

  if (proto)
    return (
      <ViewBoundary key={`${sessionKey}\n${proto.id}`} title={proto.title}>
        <ProtoView id={proto.id} />
      </ViewBoundary>
    );

  if (landing) return task ? <TaskPage key={task.task} state={task} /> : <Overview route={route} />;

  // A view folded by Claude's reading of the work (Inferred) still has data: offer it. One folded by the log (Derived)
  // has nothing to show.
  const guessed = hidden?.relevance.certainty === 'Inferred';
  if (hidden && !(guessed && anyway === `${sessionKey}\n${hidden.view.id}`))
    return (
      <CurrentView.Provider value={hidden.view}>
        <ViewFrame id={hidden.view.id} placeholder={false}>
          <section className="card" aria-labelledby="vh-empty">
            <h2 id="vh-empty">{guessed ? 'Not needed for this session' : 'Nothing to show for this session'}</h2>
            <p className="muted">
              {hidden.relevance.why} <CertaintyLabel c={hidden.relevance.certainty ?? 'Derived'} />
            </p>
            {guessed && (
              <button className="btn" style={{ marginTop: 10 }} onClick={() => setAnyway(`${sessionKey}\n${hidden.view.id}`)}>
                Show it anyway
              </button>
            )}
          </section>
        </ViewFrame>
      </CurrentView.Provider>
    );
  const open = showing ?? hidden;
  if (!open) return null;
  const View = open.view.component;
  return (
    <CurrentView.Provider value={open.view}>
      <ViewBoundary key={`${sessionKey}\n${open.view.id}\n${period ? `${period.from}-${period.to}` : 'all'}`} title={open.view.title}>
        <View />
      </ViewBoundary>
    </CurrentView.Provider>
  );
}

class ViewBoundary extends Component<{ title: string; children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <section className="card" role="alert" aria-labelledby="vh-error">
        <h1 id="view-title">{this.props.title}</h1>
        <h2 id="vh-error">This view failed on this session</h2>
        <p className="muted">The other views still work. The error was:</p>
        <pre className="mono">{String(this.state.error.message || this.state.error)}</pre>
      </section>
    );
  }
}
