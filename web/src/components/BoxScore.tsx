// The box score: Lawson's session-facts table with the MVP's numbers. A certainty label shows only when it is Inferred
// or Unknown; the tooltip says what each number counts.
import { useSession } from '../lib/load.ts';
import { dateTime } from '../lib/format.ts';
import { CertaintyLabel } from './Certainty.tsx';
import './boxscore.css';

export function BoxScore() {
  const { session: s, box, title } = useSession();
  const agent = s.agent === 'claude-code' ? 'Claude Code' : s.agent === 'codex' ? 'Codex' : 'Unknown agent';
  return (
    <dl className="boxscore" aria-label="Box score">
      <div className="bs-cell bs-name">
        <dt>Session</dt>
        <dd title={title}>
          {title}
          <span className="sub">
            {agent}
            {s.model ? ` · ${s.model}` : ''}
            {s.startedAt ? ` · ${dateTime(s.startedAt)}` : ''}
          </span>
        </dd>
      </div>
      {box.stats.map((b) => (
        <div className="bs-cell" key={b.key} title={b.detail}>
          <dt>{b.label}</dt>
          <dd>
            {b.value}
            <span className="sr-only">. {b.detail}</span>
          </dd>
          {(b.certainty === 'Inferred' || b.certainty === 'Unknown') && (
            <dd className="bs-cert">
              <CertaintyLabel c={b.certainty} />
            </dd>
          )}
        </div>
      ))}
    </dl>
  );
}
