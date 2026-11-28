// Where to look next, for an issue that isn't verified fixed: the files changed before it failed, ranked. Each bar is
// split by the kind of evidence behind it, so you see *why* a file is suspected. Ruling one out is a note to yourself
// (kept per session in this browser).
import { useState } from 'react';
import { type CauseProblem, type CauseSuspect } from '@atv/evidence';
import { CertaintyLabel } from '../../components/Certainty.tsx';
import { cx } from '../../lib/format.ts';
import { REASON, reasonOf, type ReasonId } from './terms.ts';

export const suspectDomId = (p: CauseProblem, path: string) => `cs-${p.id}-${p.suspects.findIndex((x) => x.path === path)}`;
export const ruleKey = (p: CauseProblem, path: string) => `${p.id}|${path}`;

const SHOWN = 8;

function segments(x: CauseSuspect): { id: ReasonId; weight: number; texts: string[] }[] {
  const by = new Map<ReasonId, { weight: number; texts: string[] }>();
  for (const r of x.reasons) {
    const id = reasonOf(r.text);
    const cur = by.get(id) ?? { weight: 0, texts: [] };
    cur.weight += r.weight;
    cur.texts.push(r.text);
    by.set(id, cur);
  }
  const used = REASON.filter((r) => by.has(r.id)).map((r) => ({ id: r.id, ...by.get(r.id)! }));
  // Whatever the score adds beyond the listed reasons (the size of the change) shows as a plain tail.
  const rest = Math.max(0, x.score - used.reduce((n, u) => n + u.weight, 0));
  return rest > 0 ? [...used, { id: 'other', weight: rest, texts: ['Size of the change'] }] : used;
}

export function Suspects({ p, ruledOut, toggleRuledOut, picked, onPick }: { p: CauseProblem; ruledOut: Set<string>; toggleRuledOut: (id: string) => void; picked: string | null; onPick: (path: string) => void }) {
  const out = new Set(p.suspects.filter((x) => ruledOut.has(ruleKey(p, x.path))).map((x) => x.path));
  const [all, setAll] = useState(false);
  const pickedAt = p.suspects.findIndex((x) => x.path === picked);
  const shown = all || pickedAt >= SHOWN ? p.suspects : p.suspects.slice(0, SHOWN);
  const max = Math.max(1, ...p.suspects.map((x) => x.score));
  const t = p.thread;
  const used = new Set(p.suspects.flatMap((x) => segments(x).map((g) => g.id)));

  return (
    <section className="card cv-suspects" aria-labelledby={`cs-h-${p.id}`}>
      <div className="mg-head">
        <h2 id={`cs-h-${p.id}`}>Where to look next</h2>
        <CertaintyLabel c="Derived" />
        <span className="muted small" aria-live="polite">
          {out.size ? `${out.size} ruled out` : ''}
        </span>
      </div>
      <p className="muted small mg-sub">Files changed {t.kind === 'reported' ? 'before your report' : t.lastGood ? 'since it last passed' : 'before it first failed'}, most likely first.</p>
      {
        <>
          <ol className="cv-sus-list">
            {shown.map((x, i) => (
              <SuspectRow key={x.path} p={p} x={x} rank={i + 1} max={max} out={out.has(x.path)} picked={picked === x.path} onPick={() => onPick(x.path)} onRule={() => toggleRuledOut(ruleKey(p, x.path))} />
            ))}
          </ol>
          {p.suspects.length > shown.length && (
            <button className="linkish small" onClick={() => setAll(true)}>
              Show all {p.suspects.length} files
            </button>
          )}
          <div className="cv-legend" aria-hidden="true">
            {REASON.filter((r) => used.has(r.id)).map((r) => (
              <span key={r.id}>
                <i className={`cv-seg seg-${r.id}`} />
                {r.label}
              </span>
            ))}
          </div>
        </>
      }
    </section>
  );
}

function SuspectRow({ p, x, rank, max, out, picked, onPick, onRule }: { p: CauseProblem; x: CauseSuspect; rank: number; max: number; out: boolean; picked: boolean; onPick: () => void; onRule: () => void }) {
  const id = suspectDomId(p, x.path);
  const segs = segments(x);
  const name = x.display.split(/[\\/]/).pop()!;
  const dir = x.display.slice(0, x.display.length - name.length);
  const why = segs.map((g) => g.texts.join('; ')).join('; ');
  return (
    <li className={cx('cv-sus', out && 'out', picked && 'picked')}>
      <button id={id} className="cv-sus-main" aria-pressed={picked} onClick={onPick}>
        <span className="cv-rank" aria-hidden="true">
          {rank}
        </span>
        <span className="cv-file" title={x.display}>
          <span className="mono cv-dir">{dir && `\u200E${dir}\u200E`}</span>
          <span className="mono cv-name">{name}</span>
          {x.fixed && (
            <span className="cv-fixmark" title="The fix changed this file again" aria-hidden="true">
              fix
            </span>
          )}
        </span>
        <span className="sr-only">
          , score {x.score}
          {x.fixed ? ', changed again by the fix' : ''}
          {out ? ', ruled out' : ''}. {why}
        </span>
        <span className="cv-bar" aria-hidden="true">
          {segs.map((g) => (
            <i key={g.id} className={`cv-seg seg-${g.id}`} style={{ width: `${(g.weight / max) * 100}%` }} title={g.texts.join('\n')} />
          ))}
        </span>
        <span className="cv-delta mono" aria-hidden="true">
          <span className="delta-add">+{x.added}</span> <span className="delta-del">−{x.removed}</span>
        </span>
      </button>
      <label className="cv-rule small" title="Rule this file out (a note to yourself, kept in this browser)">
        <input type="checkbox" checked={out} onChange={onRule} /> <span className="sr-only">Rule out {x.display}</span>
        {out && <span aria-hidden="true">Ruled out</span>}
      </label>
    </li>
  );
}
