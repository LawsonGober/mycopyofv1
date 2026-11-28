// Lawson's layout: a dark-teal sidebar, a topbar naming the session's agent, model and date, then the page. The sidebar
// lists the session's SWE tasks with their views (TaskNav, from useNav in views/registry.ts), or every view flat when
// Claude has no answer. Keys 0–9 follow the sidebar (TaskNav's navKeys); any step chip opens the drawer.
import { Moon, Sun } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { HealthBanner } from '../components/HealthBanner.tsx';
import { FileDrawer } from '../components/FileDrawer.tsx';
import { StepDrawer } from '../components/StepDrawer.tsx';
import { WorkProfileSummary } from '../components/WorkProfile.tsx';
import { kindLabel } from '../views/shared/work.tsx';
import { navKeys, TaskNav } from './TaskNav.tsx';
import { PeriodBanner } from '../components/PeriodBanner.tsx';
import { dateTime, typingIn } from '../lib/format.ts';
import { useSession } from '../lib/load.ts';
import { navigate, type Route } from '../lib/router.ts';
import { findView, useNav, useViews } from '../views/registry.ts';
import { SWE_TASKS, type LogHealth, type SweTask } from '@atv/model';
import { useTheme } from './theme.ts';
import { protoPage, setProto, useProto } from '../proto/proto.ts';
import { ProtoNav } from '../proto/ProtoNav.tsx';

type SessionRoute = Extract<Route, { page: 'session' }>;

export function Shell({ route, children }: { route: SessionRoute; children: ReactNode }) {
  const { session: s, title, claude } = useSession();
  const [theme, toggleTheme] = useTheme();
  const proto = useProto();
  const { folded } = useViews();
  const nav = useNav();
  const task = route.task && Object.prototype.hasOwnProperty.call(SWE_TASKS, route.task) ? (route.task as SweTask) : null;
  // the page shown: a view, or the overview or a task page, which have no view
  const current = findView(route.view) ?? null;
  const keys = navKeys(nav);
  // the log notes banner, once closed, stays closed for this session; a new session brings its own notes back
  const [closedHealth, setClosedHealth] = useState<LogHealth | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typingIn(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = keys.find((x) => x.key === e.key);
      if (k) {
        navigate({ ...route, task: null, view: null, ...k.go, step: null, file: null });
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [route, keys]);

  const page = current?.title ?? (proto && protoPage(route.view) ? protoPage(route.view)!.title : task ? kindLabel(task) : 'Overview');
  useEffect(() => {
    document.title = `${page} · ${title} · Agent Trace Viz`;
  }, [page, title]);

  return (
    <div className="shell">
      <a className="skip-link" href="#main" onClick={(e) => (e.preventDefault(), document.getElementById('main')?.focus())}>
        Skip to content
      </a>
      <nav className="sidebar" aria-label="Tasks and views">
        <button className="brand" onClick={() => navigate({ page: 'start' })} aria-label="Agent Trace Viz: choose another session">
          <img src="./favicon.svg" alt="" width={26} height={26} /> Agent Trace Viz
        </button>
        <TaskNav nav={nav} route={route} folded={folded} />
        {proto && <ProtoNav route={route} />}
        <WorkProfileSummary />
        <div className="sidebar-foot">
          <button className="btn" aria-pressed={proto} onClick={() => setProto(!proto)} title="Four task pages that each open on one picture (#119)">
            {proto ? 'Hide' : 'Show'} prototype pages
          </button>
          <button className="btn" onClick={toggleTheme} aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}>
            {theme === 'dark' ? <Sun size={14} aria-hidden /> : <Moon size={14} aria-hidden />} {theme === 'dark' ? 'Light' : 'Dark'} mode
          </button>
          {claude.state !== 'off' && <span className="foot-note">A short digest of each session goes to Claude; see “Sent to Claude” on the Overview.</span>}
        </div>
      </nav>
      <div className="main">
        <header className="topbar">
          <div className="topbar-right">
            <span title={`${s.events.length.toLocaleString()} steps · read by the ${s.adapter.id} adapter v${s.adapter.version}`}>
              {[s.agent === 'claude-code' ? 'Claude Code' : s.agent === 'codex' ? 'Codex' : 'Unknown agent', s.model, s.startedAt ? dateTime(s.startedAt) : null].filter(Boolean).join(' · ')}
            </span>
          </div>
        </header>
        <main className="content" id="main" tabIndex={-1} aria-labelledby="view-title">
          <PeriodBanner />
          {/* the overview folds the log notes at the bottom of the page */}
          {(current || task) && closedHealth !== s.health && <HealthBanner health={s.health} onClose={() => setClosedHealth(s.health)} />}
          {children}
        </main>
      </div>
      {route.step ? <StepDrawer key="drawer" stepId={route.step} /> : route.file ? <FileDrawer key="file" path={route.file} /> : null}
    </div>
  );
}
