// What the log could not tell us: skipped lines (with where), and other health notes. One dropdown, so the notes don't
// push the page down; its summary line is always visible and says how many notes there are, and leads with the warning
// (skipped lines) when there is one, so nothing is hidden without saying so. With `onClose` it has a close button; the
// overview's Notes section keeps the same notes, so closing the banner hides nothing for good.
import { AlertTriangle, ChevronRight, Info, X } from 'lucide-react';
import type { LogHealth } from '@atv/model';
import { skipReport } from '@atv/ingest';

export function HealthBanner({ health, compact, onClose }: { health: LogHealth; compact?: boolean; onClose?: () => void }) {
  const skip = skipReport(health);
  const skipped = skip.text;
  const notes = compact ? [] : health.notes;
  const n = (skipped ? 1 : 0) + notes.length;
  if (!n) return null;
  const Icon = skipped ? AlertTriangle : Info;
  return (
    <div role="status" aria-label="Log health" className={onClose ? 'health-wrap closable' : 'health-wrap'}>
    <details className={`health ${skipped ? 'tone-warn' : 'tone-info'}`}>
      <summary>
        <ChevronRight size={15} aria-hidden className="health-chevron" />
        <Icon size={16} aria-hidden />
        <span>
          <strong>
            {n} note{n === 1 ? '' : 's'} about this log
          </strong>
          {skipped ? ` · ${skip.total.toLocaleString('en-US')} line${skip.total === 1 ? '' : 's'} skipped` : ''}
        </span>
      </summary>
      <ul>
        {skipped && (
          <li className="tone-warn">
            <AlertTriangle size={15} aria-hidden /> <span>{skipped}. The rest of the log loaded normally.</span>
          </li>
        )}
        {notes.map((t) => (
          <li key={t}>
            <Info size={15} aria-hidden /> <span>{t}</span>
          </li>
        ))}
      </ul>
    </details>
    {onClose && (
      <button className="icon-btn health-close" onClick={onClose} aria-label="Close the log notes" title="Close">
        <X size={15} aria-hidden />
      </button>
    )}
    </div>
  );
}
