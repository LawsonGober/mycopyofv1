// Feature (#120): a grid with one row per request that changed files and five columns: Built, Wired in, Tested, Passing
// and Agent's claim. Layers: request (your words, then the five columns) → one cell's evidence → an item's steps →
// the step record. The model is requirementGrid (@atv/evidence taskpages.ts).
import { useMemo } from 'react';
import { REQ_COLUMNS, requirementGrid, type ReqColumn, type ReqRow } from '@atv/evidence';
import { CertaintyLabel } from '../components/Certainty.tsx';
import { useSession } from '../lib/load.ts';
import { useReview } from '../views/shared/review.ts';
import { Glyph, Go, MARK_WORD, Row, Section, StepRows, type PanelNode } from './Panel.tsx';

const grids = new WeakMap<object, ReqRow[]>();

export function useGrid(): ReqRow[] {
  const { session: s } = useSession();
  const { ev } = useReview();
  return useMemo(() => {
    let g = grids.get(ev);
    if (!g) grids.set(ev, (g = requirementGrid(s, ev)));
    return g;
  }, [s, ev]);
}

export function FeaturePage({ selected, open }: { selected: string[]; open: (stack: string[]) => void }) {
  const rows = useGrid();
  if (!rows.length) return <p className="muted">No request changed files in this session.</p>;
  const marks = new Set(rows.flatMap((r) => Object.values(r.cells).map((c) => c.mark)));
  return (
    <>
      <div className="card pp-viz">
        <div className="pp-grid" role="table" aria-label="Requests against the evidence">
          <div role="row" className="pp-grid-row head">
            <span role="columnheader">Request</span>
            {REQ_COLUMNS.map((c) => (
              <span role="columnheader" key={c.id} className="pp-ch">
                {c.label}
              </span>
            ))}
          </div>
          {rows.map((r) => (
            <div role="row" className="pp-grid-row" key={r.taskId}>
              <span role="rowheader">
                <button className={`pp-req${selected.includes(`req:${r.taskId}`) ? ' sel' : ''}`} onClick={() => open([`req:${r.taskId}`])} title={r.asked}>
                  <span className="pp-n">{r.index}</span>
                  <span className="pp-req-t">{r.title}</span>
                </button>
              </span>
              {REQ_COLUMNS.map((c) => {
                const cell = r.cells[c.id];
                const id = `cell:${r.taskId}:${c.id}`;
                return (
                  <span role="cell" key={c.id}>
                    <button className={`pp-cell${selected.includes(id) ? ' sel' : ''}`} disabled={cell.mark === 'na'} onClick={() => open([`req:${r.taskId}`, id])} aria-label={`Request ${r.index}, ${c.label}: ${MARK_WORD[cell.mark]}. ${cell.line}`} title={cell.line}>
                      <Glyph m={cell.mark} big />
                    </button>
                  </span>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <ul className="pp-key">
        {(['yes', 'weak', 'no', 'unknown'] as const)
          .filter((m) => marks.has(m))
          .map((m) => (
            <li key={m}>
              <Glyph m={m} /> {MARK_WORD[m].toLowerCase()}
            </li>
          ))}
      </ul>
    </>
  );
}

export function featureNode(id: string, push: (id: string) => void, rows: ReqRow[]): PanelNode {
  const [k, taskId, col, i] = id.split(':');
  const r = rows.find((x) => x.taskId === taskId);
  if (!r) return { title: 'Not in this session', body: null };
  if (k === 'req')
    return {
      title: r.title,
      sub: `Request ${r.index}`,
      body: (
        <>
          <Section title="You asked" c="Recorded">
            <blockquote className="said">{r.asked.slice(0, 900)}</blockquote>
          </Section>
          <ul className="pp-list">
            {REQ_COLUMNS.map((c) => {
              const cell = r.cells[c.id];
              return cell.mark === 'na' ? (
                <Row key={c.id} lead={<Glyph m="na" />} title={c.label} detail={cell.line} />
              ) : (
                <Go key={c.id} to={`cell:${r.taskId}:${c.id}`} push={push} lead={<Glyph m={cell.mark} />} title={c.label} detail={cell.line} />
              );
            })}
          </ul>
        </>
      ),
    };
  const c = REQ_COLUMNS.find((x) => x.id === col)!;
  const cell = r.cells[col as ReqColumn];
  if (k === 'cell')
    return {
      title: `${c.label}: ${MARK_WORD[cell.mark].toLowerCase()}`,
      sub: <CertaintyLabel c={cell.certainty} always />,
      body: (
        <>
          <p>{cell.line}</p>
          {cell.items.length > 0 && (
            <ul className="pp-list">
              {cell.items.map((it, j) =>
                it.eventIds.length === 1 ? (
                  <Go key={j} to={`step:${it.eventIds[0]}`} push={push} lead={it.mark && <Glyph m={it.mark} />} title={it.label} detail={it.detail} />
                ) : it.eventIds.length > 1 ? (
                  <Go key={j} to={`item:${r.taskId}:${col}:${j}`} push={push} lead={it.mark && <Glyph m={it.mark} />} title={it.label} detail={it.detail} />
                ) : (
                  <Row key={j} lead={it.mark && <Glyph m={it.mark} />} title={it.label} detail={it.detail} />
                ),
              )}
            </ul>
          )}
        </>
      ),
    };
  const it = cell.items[Number(i)];
  return { title: it?.label ?? 'Not in this session', sub: it?.detail, body: it ? <StepRows ids={it.eventIds} push={push} /> : null };
}
