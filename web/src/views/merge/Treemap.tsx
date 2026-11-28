// The codebase as a squarified treemap: one box per file the session changed or read, nested by folder.
//   fill    = colorBy 'risk': the worst severity of a risk that names the file, written on the box as a word;
//             colorBy 'change': kind of change (Added / Modified / Deleted / Only read); deleted files are also hatched
//   outline = (change mode) outcome of the idea that last changed it, with a matching dash pattern and glyph
//   area    = the file's length at the end of the session, or lines changed when the length is unknown
// Picking an idea or a queue item lights its files and dims the rest. One tab stop: arrow keys move between files,
// Enter opens the file. Every box carries its status as words in its accessible name, and the List view shows the
// same facts as a table.
import { useEffect, useMemo, useRef, useState } from 'react';
import { CHANGE, layoutTreemap, SEVERITY, TREEMAP, type MergeFile } from '@atv/evidence';
import { OUTCOME } from '@atv/model';
import { OUTCOME_GLYPH } from '../shared/glyphs.ts';

export type ColorBy = 'risk' | 'change';

export const valueOf = (f: MergeFile) => f.lines ?? f.added + f.removed;

export function describe(f: MergeFile, ideaIndex: (id: string) => string | undefined): string {
  const bits = [f.severity ? `${SEVERITY[f.severity].label} risk` : f.change === 'read' ? '' : 'no risk named', CHANGE[f.change].label].filter(Boolean);
  if (f.temporary) bits.push('temporary: created and deleted again');
  if (f.change !== 'read') bits.push(`+${f.added} −${f.removed}`);
  if (f.scripted) bits.push('changed by a command');
  if (f.ideaId) bits.push(`last changed while ${ideaIndex(f.ideaId) ?? 'working'}: ${OUTCOME[f.outcome!].label}`);
  if (f.undone) bits.push('partly undone');
  if (f.queueIds.length) bits.push(`${f.queueIds.length} review item${f.queueIds.length > 1 ? 's' : ''}`);
  return bits.join(' · ');
}

export function Treemap({ files, lit, colorBy = 'risk', current, onOpen, onHover, ideaIndex }: { files: MergeFile[]; lit: Set<string> | null; colorBy?: ColorBy; current: string | null; onOpen: (path: string) => void; onHover: (f: MergeFile | null) => void; ideaIndex: (id: string) => string | undefined }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const height = Math.round(Math.max(320, Math.min(640, width * (width < 600 ? 0.95 : 0.8))));
  const rects = useMemo(() => (width ? layoutTreemap(files, (f) => f.display, valueOf, width, height) : []), [files, width, height]);
  const fileRects = rects.filter((r) => r.kind === 'file');
  const [focusPath, setFocusPath] = useState<string | null>(null);
  const tabPath = focusPath && fileRects.some((r) => r.path === focusPath) ? focusPath : (fileRects[0]?.path ?? null);
  const refs = useRef(new Map<string, SVGGElement>());

  const move = (from: string, key: string) => {
    const a = fileRects.find((r) => r.path === from);
    if (!a) return null;
    const cx = a.x + a.w / 2;
    const cy = a.y + a.h / 2;
    let best: (typeof fileRects)[number] | null = null;
    let bestD = Infinity;
    for (const b of fileRects) {
      if (b === a) continue;
      const dx = b.x + b.w / 2 - cx;
      const dy = b.y + b.h / 2 - cy;
      const ok = key === 'ArrowRight' ? dx > 1 : key === 'ArrowLeft' ? dx < -1 : key === 'ArrowDown' ? dy > 1 : dy < -1;
      if (!ok) continue;
      const along = key === 'ArrowRight' || key === 'ArrowLeft' ? Math.abs(dx) : Math.abs(dy);
      const across = key === 'ArrowRight' || key === 'ArrowLeft' ? Math.abs(dy) : Math.abs(dx);
      const d = along + across * 2;
      if (d < bestD) [best, bestD] = [b, d];
    }
    return best?.path ?? null;
  };

  const onKey = (e: React.KeyboardEvent, path: string) => {
    if (e.key === 'Enter' || e.key === ' ') {
      onOpen(path);
      e.preventDefault();
      return;
    }
    const next = e.key === 'Home' ? fileRects[0]?.path : e.key === 'End' ? fileRects[fileRects.length - 1]?.path : /^Arrow/.test(e.key) ? move(path, e.key) : null;
    if (/^(Arrow|Home|End)/.test(e.key)) e.preventDefault();
    if (next) {
      setFocusPath(next);
      refs.current.get(next)?.focus();
    }
  };

  return (
    <div ref={box} className="tm-box" onMouseLeave={() => onHover(null)}>
      {width > 0 && (
        <svg className="tm" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="group" aria-label={`Codebase map: ${fileRects.length} files. Arrow keys move between files, Enter opens one.`}>
          <defs>
            <pattern id="tm-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <line x1="0" y1="0" x2="0" y2="6" className="tm-hatch-line" />
            </pattern>
          </defs>
          {rects.map((r) => {
            if (r.kind === 'dir') {
              const roomy = r.w > 40 && r.h > TREEMAP.header + 14;
              return (
                <g key={'d:' + r.path} aria-hidden>
                  <rect className="tm-dir" x={r.x + 0.5} y={r.y + 0.5} width={Math.max(0, r.w - 1)} height={Math.max(0, r.h - 1)} rx={3} />
                  {roomy && (
                    <text className="tm-dir-name" x={r.x + 5} y={r.y + 13}>
                      {fit(r.name + '/', r.w - 10, 7)}
                    </text>
                  )}
                </g>
              );
            }
            const f = r.file!;
            const dim = lit && !lit.has(f.path);
            const o = colorBy === 'change' ? (f.outcome ?? 'none') : 'none';
            const fill = colorBy === 'change' ? `chg-${f.change}` : f.change === 'read' ? 'chg-read' : `tm-sev-${f.severity ?? 'none'}`;
            const inset = 1.5;
            return (
              <g
                key={'f:' + r.path}
                ref={(el) => {
                  if (el) refs.current.set(r.path, el);
                  else refs.current.delete(r.path);
                }}
                className={`tm-file${dim ? ' dim' : ''}${lit?.has(f.path) ? ' lit' : ''}${current === f.path ? ' current' : ''}`}
                role="button"
                tabIndex={r.path === tabPath ? 0 : -1}
                aria-label={`${f.display}: ${describe(f, ideaIndex)}`}
                onClick={() => onOpen(f.path)}
                onKeyDown={(e) => onKey(e, r.path)}
                onFocus={() => {
                  setFocusPath(r.path);
                  onHover(f);
                }}
                onMouseEnter={() => onHover(f)}
              >
                <rect className={`tm-fill ${fill}`} x={r.x + inset} y={r.y + inset} width={Math.max(0, r.w - inset * 2)} height={Math.max(0, r.h - inset * 2)} rx={2} />
                {f.change === 'deleted' && <rect className="tm-hatch" x={r.x + inset} y={r.y + inset} width={Math.max(0, r.w - inset * 2)} height={Math.max(0, r.h - inset * 2)} rx={2} />}
                <rect className={`tm-outline out-${o}`} x={r.x + inset + 0.75} y={r.y + inset + 0.75} width={Math.max(0, r.w - inset * 2 - 1.5)} height={Math.max(0, r.h - inset * 2 - 1.5)} rx={2} />
              </g>
            );
          })}
          {/* labels sit in their own layer: each button's name is its full aria-label, not a clipped label */}
          <g aria-hidden className={lit ? 'tm-labels has-lit' : 'tm-labels'}>
            {fileRects.map((r) => {
              const f = r.file!;
              const dim = lit && !lit.has(f.path);
              return (
                <g key={'l:' + r.path} className={dim ? 'dim' : undefined}>
                  {r.w > 34 && r.h > 16 && (
                    <text className="tm-name" x={r.x + 5} y={r.y + 14}>
                      {fit((colorBy === 'change' && f.ideaId ? OUTCOME_GLYPH[f.outcome!] + ' ' : '') + r.name, r.w - 10, 7.2)}
                    </text>
                  )}
                  {r.w > 50 && r.h > 32 && f.change !== 'read' && (
                    <text className="tm-delta" x={r.x + 5} y={r.y + 28}>
                      {fit((colorBy === 'risk' && f.severity ? SEVERITY[f.severity].label + ' · ' : '') + `+${f.added} −${f.removed}`, r.w - 10, 6.4)}
                    </text>
                  )}
                </g>
              );
            })}
          </g>
        </svg>
      )}
    </div>
  );
}

/** Clip a label to the box width, given an average glyph width. */
function fit(t: string, w: number, per: number): string {
  const n = Math.floor(w / per);
  if (n <= 1) return '';
  return t.length <= n ? t : t.slice(0, Math.max(1, n - 1)) + '…';
}
