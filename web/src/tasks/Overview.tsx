// The session overview, where every session opens (docs/TASK_NAV_PLAN.md, level 1). Claude's one-line goal, the
// timeline of the whole session coloured by task, what is worth checking, one card per task (its share, Claude's
// summary of the work, its requests, the views built for it), the views outside the task list (Costs), Claude's
// goals and requests and, folded at the bottom, the log notes and exactly what was sent to Claude. Everything from
// Claude is labelled Inferred. Each card opens its task page. Without task labels the timeline is grey and the task
// sections are left out; the sidebar says why (Unknown).
import { useMemo, useState } from 'react';
import { changeChain, type CheckId } from '@atv/evidence';
import { CATEGORY, renderDigest } from '@atv/profile';
import { CertaintyLabel } from '../components/Certainty.tsx';
import { RequestList } from '../components/RequestList.tsx';
import { ViewCard } from '../components/ViewCard.tsx';
import { modelName } from '../components/WorkProfile.tsx';
import { useSession } from '../lib/load.ts';
import { useLanes } from '../timeline/lanes.ts';
import { LogNotes, WorthChecking } from '../timeline/Notes.tsx';
import { Timeline } from '../timeline/Timeline.tsx';
import { navigate, type Route } from '../lib/router.ts';
import { useNav } from '../views/registry.ts';
import { KindIcon, kindLabel } from '../views/shared/work.tsx';
import { taskSummary } from './summary.ts';
import './tasks.css';

type SessionRoute = Extract<Route, { page: 'session' }>;

export function Overview({ route }: { route: SessionRoute }) {
  const { session: s, claude } = useSession();
  const lanes = useLanes();
  const [sel, setSel] = useState<string | null>(null);
  const [hl, setHl] = useState<CheckId | null>(null);
  // the checks are read at the coarsest detail, so they name the same changes whatever the timeline shows
  const checks = useMemo(() => changeChain(s, lanes, 1).checks, [s, lanes]);
  const nav = useNav();
  const prof = claude.state === 'done' ? claude.profile : null;
  const summary = new Map(prof?.categories.map((c) => [c.category, taskSummary(prof, c.category)]) ?? []);
  return (
    <>
      <header className="view-head">
        <h1 id="view-title">Overview</h1>
      </header>
      {prof?.goal && (
        <p className="ov-goal">
          {prof.goal} <CertaintyLabel c="Inferred" />
        </p>
      )}
      <Timeline selected={sel} onSelect={setSel} hl={hl} />
      {checks.length > 0 && <WorthChecking checks={checks} hl={hl} setHl={setHl} onPick={setSel} />}

      {nav.tasks.length > 0 && (
        <h2 className="tp-section">
          Tasks <CertaintyLabel c="Inferred" />
        </h2>
      )}
      <ul className="ov-tasks">
        {nav.tasks.map((t) => {
          return (
            <li key={t.task}>
              <button className="card ov-task" onClick={() => navigate({ ...route, task: t.task, view: null, step: null, file: null })}>
                <span className="ov-name" title={CATEGORY[t.task].definition}>
                  <KindIcon kind={t.task} size={18} /> {kindLabel(t.task)}
                </span>
                <span className="ov-facts">
                  <span>
                    <strong>{Math.round(t.share * 100)}%</strong> of steps
                  </span>
                </span>
                {summary.get(t.task) && <span className="ov-summary small">{summary.get(t.task)}</span>}
                {t.asks.length > 0 && <span className="muted small">Requests {t.asks.map((a) => a.id).join(', ')}</span>}
                {t.views.length > 0 && <span className="ov-views small">{t.views.map((v) => v.view.title).join(' · ')}</span>}
              </button>
            </li>
          );
        })}
      </ul>

      {nav.cross.length > 0 && (
        <>
          <h2 className="tp-section">Whole session</h2>
          <div className="tp-views">
            {nav.cross.map((v) => (
              <ViewCard key={v.view.id} state={v} task={null} />
            ))}
          </div>
        </>
      )}

      {prof && prof.goals.length > 0 && (
        <>
          <h2 className="tp-section">
            Goals <CertaintyLabel c="Inferred" />
          </h2>
          <ul className="card ov-goals">
            {prof.goals.map((g) => (
              <li key={g.id}>
                <strong>{g.title}</strong> <span className="muted small mono">{g.asks.join(', ')}</span>
                {g.did && <span className="ov-did">{g.did}</span>}
              </li>
            ))}
          </ul>
        </>
      )}

      {prof && prof.asks.length > 0 && (
        <>
          <h2 className="tp-section">
            Requests <CertaintyLabel c="Inferred" />
          </h2>
          <section className="card" aria-label="Requests">
            <RequestList asks={prof.asks} unassigned />
          </section>
        </>
      )}

      <LogNotes />
      {claude.state !== 'off' && <SentToClaude />}
    </>
  );
}

/** The exact digest sent to Claude, with the call's model and tokens; folded, for checking what left the machine. */
function SentToClaude() {
  const { claude } = useSession();
  if (claude.state === 'off') return null;
  const sent = renderDigest(claude.digest);
  const prof = claude.state === 'done' ? claude.profile : null;
  const usage = claude.state === 'done' ? claude.usage : undefined;
  return (
    <details className="card ov-sent">
      <summary>Sent to Claude ({sent.length.toLocaleString()} characters)</summary>
      <p className="muted small">
        {prof ? modelName(prof.source.model) : 'Claude'}
        {claude.state === 'done' && claude.cached ? ', cached answer' : ''}
        {usage ? ` · ${(usage.input + usage.cacheRead + usage.cacheWrite).toLocaleString()} tokens in, ${usage.output.toLocaleString()} out` : ''}
        {' · '}No file contents, diffs or full command output; home folders as ~, secrets, email addresses and user@host removed.
      </p>
      <pre>{sent}</pre>
    </details>
  );
}
