// A unified diff with unchanged runs folded. Syntax highlighting can be ported from backtrack/src/ui/highlight.ts.
import type { DiffLine } from '@atv/evidence';

export function Diff({ lines, context = 3, maxRows = 400 }: { lines: DiffLine[]; context?: number; maxRows?: number }) {
  const keep = new Uint8Array(lines.length);
  lines.forEach((l, i) => {
    if (l.t !== ' ') for (let j = Math.max(0, i - context); j <= Math.min(lines.length - 1, i + context); j++) keep[j] = 1;
  });
  const rows: ({ i: number } | { gap: number })[] = [];
  for (let i = 0; i < lines.length; ) {
    if (keep[i]) rows.push({ i: i++ });
    else {
      let j = i;
      while (j < lines.length && !keep[j]) j++;
      rows.push({ gap: j - i });
      i = j;
    }
  }
  return (
    <>
      {rows.slice(0, maxRows).map((r, k) =>
        'gap' in r ? (
          <div className="diff-gap" key={k}>
            ⋯ {r.gap} unchanged line{r.gap === 1 ? '' : 's'}
          </div>
        ) : (
          <div key={k} className={`diff-row ${lines[r.i].t === '+' ? 'add' : lines[r.i].t === '-' ? 'del' : ''}`}>
            <span className="no">{lines[r.i].newNo ?? lines[r.i].oldNo ?? ''}</span>
            <span aria-hidden>{lines[r.i].t === ' ' ? '' : lines[r.i].t === '+' ? '+' : '−'}</span>
            <span>
              {lines[r.i].t === '+' && <span className="sr-only">added: </span>}
              {lines[r.i].t === '-' && <span className="sr-only">removed: </span>}
              {lines[r.i].text || '​'}
            </span>
          </div>
        ),
      )}
      {rows.length > maxRows && <div className="diff-gap">{rows.length - maxRows} more rows not shown</div>}
    </>
  );
}
