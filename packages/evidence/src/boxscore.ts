// The box score: one-glance session stats shown above every view. Each number carries its certainty (the view shows it
// only when it is Inferred or Unknown).
import type { Certainty, Session } from '@atv/model';
import { skipReport } from '@atv/ingest';
import type { SessionCost } from './cost.ts';

export interface BoxStat {
  key: 'requests' | 'time' | 'files' | 'lines' | 'problems' | 'loops' | 'cost';
  label: string;
  value: string;
  detail: string; // what the number counts, in words (shown as a tooltip and to screen readers)
  certainty: Certainty;
}

export interface BoxScore {
  stats: BoxStat[];
  /** One sentence about skipped lines, or null when the log read cleanly. */
  skipped: string | null;
}

const dur = (ms: number | null) => {
  if (ms == null) return '—';
  const m = Math.round(ms / 60000);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
};

const money = (x: number) => (x >= 100 ? `$${x.toFixed(0)}` : x >= 1 ? `$${x.toFixed(2)}` : `$${x.toFixed(3)}`);

/**
 * `issues` is the Issues view's count (projectErrorCount: failing checks, the project's code crashing, bugs you reported),
 * so the two agree. Without it (no story yet) the tile counts every step that errored, as before.
 */
export function boxScore(s: Session, cost: SessionCost | null, issues?: number): BoxScore {
  const st = s.stats;
  const requests = s.events.filter((e) => e.category === 'prompt').length;
  const stats: BoxStat[] = [
    { key: 'requests', label: 'Requests', value: String(requests), detail: 'Prompts the person typed (harness notes excluded)', certainty: 'Recorded' },
    {
      key: 'time',
      label: 'Time',
      value: dur(st.activeMs),
      detail: `Active time (gaps over 5 minutes left out); ${dur(st.durationMs)} wall clock`,
      certainty: st.activeMs == null ? 'Unknown' : 'Recorded',
    },
    {
      key: 'files',
      label: 'Files',
      value: String(st.filesChanged),
      detail: `Files the agent changed${st.filesChangedByCommands ? `, plus ${st.filesChangedByCommands} changed only as a side effect of commands` : ''}; ${st.filesRead} only read`,
      certainty: 'Derived',
    },
    { key: 'lines', label: '±Lines', value: `+${st.added.toLocaleString('en-US')} −${st.removed.toLocaleString('en-US')}`, detail: 'Lines added and removed across every version of every changed file', certainty: 'Derived' },
    issues == null
      ? {
          key: 'problems',
          label: 'Errors',
          value: String(st.errors),
          detail: `Steps that ended in an error: failed commands, edits that didn’t apply, failing checks (${st.testsFailed} failing test run${st.testsFailed === 1 ? '' : 's'})`,
          certainty: 'Recorded',
        }
      : {
          key: 'problems',
          label: 'Issues',
          value: String(issues),
          detail: `Failing checks, crashes of the project’s own code and bugs you reported; ${st.errors} step${st.errors === 1 ? '' : 's'} ended in an error in all`,
          certainty: 'Derived',
        },
  ];
  // loops only earn a tile when there were some
  if (st.loops) stats.push({ key: 'loops', label: 'Loops', value: String(st.loops), detail: `Fix loops and retries; ${st.deadEnds} dead end${st.deadEnds === 1 ? '' : 's'} (changes later undone)`, certainty: 'Derived' });
  if (!cost || !s.usage.length) stats.push({ key: 'cost', label: 'Cost', value: '—', detail: 'The log records no token usage', certainty: 'Unknown' });
  else if (cost.unpriced === cost.calls.length) stats.push({ key: 'cost', label: 'Cost', value: '—', detail: `No list price for ${cost.models.map((m) => m.model).join(', ')}`, certainty: 'Unknown' });
  else
    stats.push({
      key: 'cost',
      label: 'Cost',
      value: money(cost.cost.total),
      detail: `Token counts × list price${cost.unpriced ? `; ${cost.unpriced} call${cost.unpriced === 1 ? '' : 's'} without a price not counted` : ''}${cost.recorded ? `; the harness recorded ${money(cost.recorded.totalUSD)}` : ''}`,
      certainty: 'Derived',
    });
  return { stats, skipped: skipReport(s.health).text };
}
