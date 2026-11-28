// The Knowledge view's History grid (knowledge files × sessions), the Session card a picked column opens, and what
// the tooltips say. Sessions are columns, oldest first, under a band per day; each column's title (or your first
// request) is written at an angle above it, so the grid stays narrow while every session is named.
import { approxTokens, KNOWLEDGE_KIND, withoutGreeting, type CellMark, type KnowledgeGrid, type SessionKnowledge } from '@atv/evidence';
import type { LoadedContext } from '@atv/model';
import { Sparkles, X } from 'lucide-react';
import { CertaintyLabel } from '../../components/Certainty.tsx';
import { cx, dateTime, duration, relative } from '../../lib/format.ts';
import { useSession } from '../../lib/load.ts';
import { formatRoute } from '../../lib/router.ts';

export const MAX_COLUMNS = 40;

export const MARK: Record<CellMark, { glyph: string; label: string }> = {
  created: { glyph: '+', label: 'Created' },
  changed: { glyph: '✎', label: 'Changed' },
  deleted: { glyph: '×', label: 'Deleted' },
  loaded: { glyph: '●', label: 'Loaded at start' },
  read: { glyph: '○', label: 'Read' },
};

export interface Flags {
  gone: boolean; // not on disk now
  unindexed: boolean; // a memory MEMORY.md doesn't list
  missing: string[]; // files it names that aren't in the project
  changedSince: boolean; // differs from the copy this session loaded
}

/** What a tooltip is about: a context segment, a session column, a file row, or one cell (row × column). */
export type TipOf = { seg: LoadedContext | null } | { col: number } | { row: number } | { row: number; cell: number };

export const tokens = (chars: number) => {
  const t = approxTokens(chars);
  return t >= 1000 ? `≈${(t / 1000).toFixed(1)}k tokens` : `≈${t} tokens`;
};

const rowId = (path: string) => 'kn-row-' + path.replace(/[^\w-]/g, '_');
const day = (ts: number) => new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric', year: new Date(ts).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
const time = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
/** A session's name: Claude's one-sentence summary (Inferred), else its title, else your first request without its
 * greeting, else its time. */
export const sessionName = (c: SessionKnowledge) => c.summary || c.title?.trim() || (c.prompt ? withoutGreeting(c.prompt) : '') || `Session at ${time(c.when)}`;

/** What one session did with the project's knowledge, per mark, from the grid's cells. */
function didIn(grid: KnowledgeGrid, col: number) {
  const out: { mark: CellMark; row: number }[] = [];
  grid.rows.forEach((r, i) => {
    for (const m of r.cells[col] ?? []) out.push({ mark: m, row: i });
  });
  return out;
}

function didSummary(grid: KnowledgeGrid, col: number): string {
  const did = didIn(grid, col);
  const n = (m: CellMark) => did.filter((d) => d.mark === m).length;
  const parts = [
    n('created') && `created ${n('created')}`,
    n('changed') && `changed ${n('changed')}`,
    n('deleted') && `deleted ${n('deleted')}`,
    n('read') && `read ${n('read')}`,
  ].filter(Boolean) as string[];
  if (!parts.length) return '';
  const s = parts.join(', ');
  return s[0].toUpperCase() + s.slice(1) + (did.filter((d) => d.mark !== 'loaded').length === 1 ? ' file' : ' files');
}

/** Knowledge files × sessions. Columns are the project's sessions that loaded or touched one, oldest first. */
export function History({ grid, flags, current, onPick, col, onPickCol, summarize, summarizeError }: { grid: KnowledgeGrid; flags: Map<string, Flags>; current: string | null; onPick: (p: string) => void; col: number | null; onPickCol: (i: number) => void; summarize: { n: number; busy: boolean; run: () => void } | null; summarizeError: string | null }) {
  const from = Math.max(0, grid.columns.length - MAX_COLUMNS);
  const cols = grid.columns.slice(from);
  // a band per day over the columns
  const days: { label: string; span: number }[] = [];
  for (const c of cols) {
    const d = day(c.when);
    const last = days[days.length - 1];
    if (last && last.label === d) last.span++;
    else days.push({ label: d, span: 1 });
  }
  let lastKind = '';
  return (
    <section className="card kn-history" aria-labelledby="kn-history-h">
      <div className="mg-head">
        <h2 id="kn-history-h">History</h2>
        {from > 0 && <span className="muted">{from} earlier sessions not shown</span>}
        {summarize && (
          <button className="btn kn-summarize" onClick={summarize.run} disabled={summarize.busy} title="Asks Claude to read each one, as opening it would (one call each, then cached)">
            <Sparkles size={14} aria-hidden /> {summarize.busy ? `Summarizing ${summarize.n}…` : `Summarize ${summarize.n} session${summarize.n === 1 ? '' : 's'}`}
          </button>
        )}
      </div>
      {summarizeError && <p className="muted kn-small">{summarizeError}</p>}
      <div className="kn-scroll">
        <table className="kn-grid">
          <thead>
            <tr className="kn-days">
              <th scope="col" rowSpan={3} className="kn-file-h">
                <span className="sr-only">File</span>
              </th>
              {days.map((d, i) => (
                <th key={i} colSpan={d.span} scope="colgroup" className="kn-day">
                  <span>{d.label}</span>
                </th>
              ))}
            </tr>
            <tr className="kn-angles" aria-hidden>
              {cols.map((c, i) => (
                <th key={c.key} className={cx('kn-angle', from + i === grid.current && 'cur', from + i === col && 'kn-pick')}>
                  <div>
                    <span className={cx(c.summary && 'inf')}>
                      {sessionName(c)} <small>{time(c.when)}</small>
                    </span>
                  </div>
                </th>
              ))}
            </tr>
            <tr>
              {cols.map((c, i) => {
                const g = from + i;
                return (
                  <th key={c.key} scope="col" className={cx('kn-col', g === grid.current && 'cur', g === col && 'kn-pick')}>
                    <button className="kn-col-btn" onClick={() => onPickCol(g)} aria-pressed={g === col} data-tip={`c|${g}`}>
                      {g === grid.current ? 'This' : g + 1}
                      <span className="sr-only">
                        : {g === grid.current ? 'this session' : 'session'}, {dateTime(c.when)}, {sessionName(c)}
                      </span>
                    </button>
                    {c.loaded == null && (
                      <span className="kn-unk" aria-hidden>
                        ?
                      </span>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {grid.rows.map((r, ri) => {
              const f = flags.get(r.path);
              const head = r.kind !== lastKind && (r.kind === 'instructions' || lastKind === 'instructions' || lastKind === '');
              lastKind = r.kind;
              return (
                <tr key={r.path} className={cx(r.path === current && 'on', head && 'kn-group-start')}>
                  <th scope="row" className="kn-file">
                    <button id={rowId(r.path)} className="kn-file-btn" onClick={() => onPick(r.path)} aria-current={r.path === current ? 'true' : undefined} data-tip={`f|${ri}`}>
                      <span className={cx('kn-kind', `k-${r.kind}`)} aria-hidden />
                      <span className="mono kn-file-name">{r.name}</span>
                      {f?.gone && <span className="badge tone-neutral">Not on disk</span>}
                      {f?.unindexed && <span className="badge tone-warn">Not in index</span>}
                      {f && f.missing.length > 0 && <span className="badge tone-warn">Missing files</span>}
                    </button>
                  </th>
                  {r.cells.slice(from).map((cell, i) => {
                    const g = from + i;
                    return (
                      <td key={i} className={cx('kn-cell', g === grid.current && 'cur', g === col && 'kn-pick')} data-tip={cell.length ? `x|${ri}|${g}` : undefined}>
                        {cell.map((m) => (
                          <span key={m} className={cx('kn-m', `m-${m}`)}>
                            <span aria-hidden>{MARK[m].glyph}</span>
                            <span className="sr-only">{MARK[m].label}</span>
                          </span>
                        ))}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <ul className="kn-key" aria-label="Key">
        {(Object.keys(MARK) as CellMark[]).map((m) => (
          <li key={m}>
            <span className={cx('kn-m', `m-${m}`)} aria-hidden>
              {MARK[m].glyph}
            </span>{' '}
            {MARK[m].label}
          </li>
        ))}
        <li>
          <span className="kn-unk" aria-hidden>
            ?
          </span>{' '}
          Loading not recorded
        </li>
        {grid.columns.some((c) => c.summary) && (
          <li>
            <span className="kn-key-inf" aria-hidden>
              Aa
            </span>{' '}
            Summary by Claude <CertaintyLabel c="Inferred" />
          </li>
        )}
      </ul>
    </section>
  );
}

/** The picked session column: who, when, how long, what it did with the project's knowledge, and your first request. */
export function SessionCard({ grid, col, onPickRow, onClose }: { grid: KnowledgeGrid; col: number; onPickRow: (p: string) => void; onClose: () => void }) {
  const { project } = useSession();
  const c = grid.columns[col];
  const did = didIn(grid, col);
  const writes = did.filter((d) => d.mark !== 'loaded' && d.mark !== 'read');
  const reads = did.filter((d) => d.mark === 'read');
  const loaded = did.filter((d) => d.mark === 'loaded');
  const isThis = col === grid.current;
  const item = (d: { mark: CellMark; row: number }) => {
    const r = grid.rows[d.row];
    return (
      <li key={d.mark + r.path}>
        <span className={cx('kn-m', `m-${d.mark}`)} aria-hidden>
          {MARK[d.mark].glyph}
        </span>{' '}
        <span className="sr-only">{MARK[d.mark].label}: </span>
        <button className="linkish mono" onClick={() => onPickRow(r.path)}>
          {r.name}
        </button>
      </li>
    );
  };
  return (
    <section className="card kn-session" aria-labelledby="kn-session-h">
      <header className="kn-detail-head">
        <h2 id="kn-session-h">{isThis ? 'This session' : `Session ${col + 1}`}</h2>
        <button className="icon-btn kn-close" onClick={onClose} aria-label="Close the session">
          <X size={16} aria-hidden />
        </button>
      </header>
      <p className="kn-summary">
        {c.summary ? (
          <>
            {c.summary} <CertaintyLabel c="Inferred" />
          </>
        ) : (
          <span className="muted">{c.title?.trim() || 'Claude hasn’t summarized this session.'}</span>
        )}
      </p>
      <dl className="kn-facts">
        <dt>When</dt>
        <dd>
          {dateTime(c.when)} <span className="muted">· {relative(c.when)}</span>
        </dd>
        {(c.durationMs != null || c.steps != null) && (
          <>
            <dt>Length</dt>
            <dd>{[c.durationMs != null ? duration(c.durationMs) : null, c.steps != null ? `${c.steps.toLocaleString()} steps` : null].filter(Boolean).join(' · ')}</dd>
          </>
        )}
        {(c.agent || c.model) && (
          <>
            <dt>Agent</dt>
            <dd>{[c.agent === 'codex' ? 'Codex' : c.agent === 'claude-code' ? 'Claude Code' : c.agent, c.model].filter(Boolean).join(' · ')}</dd>
          </>
        )}
        <dt>Loaded</dt>
        <dd>
          {c.loaded == null ? (
            <>
              <span className="muted">Not recorded</span> <CertaintyLabel c="Unknown" />
            </>
          ) : loaded.length ? (
            <ul className="kn-did">{loaded.map(item)}</ul>
          ) : (
            <span className="muted">No project instructions or memory</span>
          )}
        </dd>
        {writes.length > 0 && (
          <>
            <dt>Wrote</dt>
            <dd>
              <ul className="kn-did">{writes.map(item)}</ul>
            </dd>
          </>
        )}
        {reads.length > 0 && (
          <>
            <dt>Read</dt>
            <dd>
              <ul className="kn-did">{reads.map(item)}</ul>
            </dd>
          </>
        )}
      </dl>
      {c.prompt && (
        <figure className="kn-ask">
          <figcaption>First request</figcaption>
          <blockquote className="said">{c.prompt}</blockquote>
        </figure>
      )}
      {!isThis && (
        <p className="kn-open">
          <a href={formatRoute({ page: 'session', project: project.key, session: c.key, view: null, step: null })}>Open this session</a>
        </p>
      )}
    </section>
  );
}

/** What each tooltip says. */
export function KnowledgeTip({ of, grid, flags, cwd }: { of: TipOf; grid: KnowledgeGrid | null; flags: Map<string, Flags>; cwd?: string }) {
  if ('seg' in of) {
    const c = of.seg;
    if (!c) return null;
    return (
      <>
        <span className="ct-k">{c.layer}</span>
        <span className="ct-t mono">{c.path}</span>
        <span className="ct-m muted">{tokens(c.chars)} loaded at the start</span>
      </>
    );
  }
  if (!grid) return null;
  if ('col' in of) {
    const c = grid.columns[of.col];
    if (!c) return null;
    const did = didSummary(grid, of.col);
    return (
      <>
        <span className="ct-k">
          {of.col === grid.current ? 'This session' : `Session ${of.col + 1}`}
          {c.summary && <CertaintyLabel c="Inferred" />}
        </span>
        <span className="ct-t">{sessionName(c)}</span>
        <span className="ct-m muted">{[dateTime(c.when), c.durationMs != null ? duration(c.durationMs) : null, c.steps != null ? `${c.steps.toLocaleString()} steps` : null].filter(Boolean).join(' · ')}</span>
        {did && <span className="ct-did">{did}</span>}
        {c.loaded == null && (
          <span className="ct-m muted">
            What it loaded isn’t recorded <CertaintyLabel c="Unknown" />
          </span>
        )}
        {(c.summary || c.title) && c.prompt && <q className="ct-quote">{withoutGreeting(c.prompt)}</q>}
      </>
    );
  }
  const r = grid.rows[of.row];
  if (!r) return null;
  if ('cell' in of) {
    const c = grid.columns[of.cell];
    const cell = r.cells[of.cell] ?? [];
    return (
      <>
        <span className="ct-k">{cell.map((m) => MARK[m].label).join(' · ')}</span>
        <span className="ct-t mono">{r.name}</span>
        {c && <span className="ct-m muted">{`${of.cell === grid.current ? 'This session' : `Session ${of.cell + 1}`} · ${dateTime(c.when)}`}</span>}
      </>
    );
  }
  const f = flags.get(r.path);
  const notes = [f?.gone && 'Not on disk now', f?.unindexed && 'Not in MEMORY.md', f && f.missing.length > 0 && `Names ${f.missing.length} missing file${f.missing.length === 1 ? '' : 's'}`].filter(Boolean) as string[];
  return (
    <>
      <span className="ct-k">{KNOWLEDGE_KIND[r.kind].label}</span>
      <span className="ct-t mono">{r.path.startsWith(cwd ?? '\0') ? r.name : r.path}</span>
      <span className="ct-m muted">{r.usedIn ? `Loaded or read in ${r.usedIn} of ${grid.columns.length} sessions` : 'No session loaded or read it'}</span>
      {notes.map((n) => (
        <span key={n} className="ct-flag warn">
          {n}
        </span>
      ))}
    </>
  );
}
