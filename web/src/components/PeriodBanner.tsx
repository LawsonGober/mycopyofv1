// Says which period the pages are limited to and puts the whole session back. It also says that step numbers count
// from the period's start (the analysis numbers the period's steps from 1). Shown on every page while a period is
// picked.
import { CalendarRange, X } from 'lucide-react';
import { Spinner } from './Loading.tsx';
import { duration } from '../lib/format.ts';
import { usePeriod } from '../lib/load.ts';

export function PeriodBanner() {
  const { period, full, busy, setPeriod } = usePeriod();
  if (!period || !full) return null;
  const s = full.session;
  const n = s.events.length;
  const to = Math.min(period.to, n - 1);
  const at = (i: number) => {
    const t = s.events[i]?.ts;
    return t != null && s.startedAt != null ? `+${duration(t - s.startedAt)}` : null;
  };
  const a = at(period.from);
  const b = at(to);
  return (
    <div className="banner tone-info period-banner" role="status">
      {busy ? <Spinner size={16} /> : <CalendarRange size={16} aria-hidden />}
      <span>
        {busy ? 'Limiting the pages to ' : 'This page shows only '}
        <strong>
          steps {period.from + 1}–{to + 1}
        </strong>{' '}
        of {n.toLocaleString()}
        {a && b ? ` (${a} to ${b})` : ''}.{!busy ? ` Step numbers here count from the start of that period: step 1 is step ${period.from + 1} of the session.` : ''}
      </span>
      <button className="btn period-clear" onClick={() => setPeriod(null)}>
        <X size={13} aria-hidden /> Show the whole session
      </button>
    </div>
  );
}
