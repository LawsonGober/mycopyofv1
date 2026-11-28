// The sidebar foot for Claude's labels: which model labelled the session and how much of it, and Refresh insights.
// Claude's reading itself (goal, kinds of work, requests, the digest sent) is on the Overview page (tasks/Overview.tsx).
// Shown only when the server has Claude turned on (ATV_CLAUDE=1); with it off, the app makes no call and this stays
// out of the way.
import { RefreshCw } from 'lucide-react';
import { Spinner, useElapsed } from './Loading.tsx';
import { useClaudeControl, useSession } from '../lib/load.ts';

const MODEL_NAME: Record<string, string> = { 'claude-haiku-5-5': 'Claude Haiku 5.5', 'claude-sonnet-5-5': 'Claude Sonnet 5.5', 'claude-opus-5-5': 'Claude Opus 5.5' };
export const modelName = (m?: string) => (m ? MODEL_NAME[m] || m : 'Claude');

/**
 * "Refresh insights": skips the saved answer and asks for a new one. The session stays on screen with the old answer
 * until the new one arrives; while it is coming, the button becomes a spinner with a seconds count.
 */
function RefreshInsights() {
  const { claude } = useSession();
  const { asking, askAgain } = useClaudeControl();
  const secs = useElapsed(asking);
  if (claude.state === 'off') return null;
  if (asking)
    return (
      <div className="wp-asking wp-asking-sidebar" role="status">
        <Spinner size={14} /> Refreshing insights… {secs}s
        <span className="wp-asking-bar" aria-hidden />
      </div>
    );
  return (
    <button
      className="btn wp-again wp-again-sidebar"
      onClick={askAgain}
      title="Makes a new API call (a fraction of a cent) and replaces the saved answer for this session."
    >
      <RefreshCw size={13} aria-hidden /> {claude.state === 'error' ? 'Try again' : 'Refresh insights'}
    </button>
  );
}

/**
 * The sidebar foot: who labelled the session's tasks and how much of it, and Refresh insights. The tasks themselves
 * are the sidebar's rows (shell/TaskNav.tsx); when there are none, TaskNav says why.
 */
export function WorkProfileSummary() {
  const { claude } = useSession();
  const { asking } = useClaudeControl();
  if (claude.state === 'off') return null;
  const p = claude.state === 'done' ? claude.profile : null;
  return (
    <section className="work-profile" aria-label="Claude’s labels" aria-busy={asking || undefined}>
      {p && (
        <div className="wp-by">
          By {modelName(p.source.model)}
          {claude.state === 'done' && claude.cached ? ', cached' : ''}
          {p.coverage.labelled < p.coverage.total ? ` · ${Math.round((p.coverage.labelled / Math.max(1, p.coverage.total)) * 100)}% of steps labelled` : ''}
          {p.confidence !== 'high' ? ` · ${p.confidence} confidence` : ''}
        </div>
      )}
      <RefreshInsights />
    </section>
  );
}
