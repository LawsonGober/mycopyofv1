// Files: the session's files laid out by how they import each other, with their tests. Test files on the left, then code
// by import depth, ending with code that imports nothing in the map; lines run from a file to what it imports (for a
// test, to the code it checks). Picking a file lights its lines, opens its tests and edits under it, and narrows the
// runs above to those tests. An edit picked there opens full width under the map, where its lines have room.
//
//   TESTS            DEPTH 2           DEPTH 1           IMPORTS NOTHING
//   test_cart.py ──▶ checkout.py ──▶  webhook.py ────▶  http_client.py
//
// The summary keeps files the session changed, tests that ran or changed, and anything one import away from a change;
// the detailed view keeps every file the log touched. Imports are Derived from what the log shows of each file.
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, CircleHelp, Clock, FlaskConical, Minus, Pencil, Replace, X } from 'lucide-react';
import { importGraph, TEST_EDIT, type GraphNode, type ImportGraph, type TestMap, type TestReview } from '@atv/evidence';
import { StepChip } from '../../components/StepChip.tsx';
import { useSession } from '../../lib/load.ts';
import type { Pick } from './TestsView.tsx';
import { EditDetail, type EditPick } from './EditDetail.tsx';

const CHANGE: Record<GraphNode['change'], string> = { added: 'Added', modified: 'Changed', deleted: 'Deleted', read: 'Only read', unseen: 'Not opened' };
const CAP = 10;

export function useImportGraph(r: TestReview, m: TestMap): ImportGraph {
  const { session: s } = useSession();
  return useMemo(() => importGraph(s, r, m, null), [s, r, m]);
}

export function FilesMap({ r, g, detailed, focus, onFocus, pick, onPick, edit, onEdit }: { r: TestReview; g: ImportGraph; detailed: boolean; focus: string | null; onFocus: (id: string | null) => void; pick: Pick; onPick: (p: Pick) => void; edit: EditPick; onEdit: (e: EditPick) => void }) {
  const [more, setMore] = useState<Set<number>>(new Set());
  const shown = useMemo(() => g.nodes.filter((n) => detailed || n.key || n.id === focus), [g, detailed, focus]);
  // columns: tests, then code from the deepest importer to code that imports nothing
  const depths = [...new Set(shown.map((n) => n.depth))].sort((a, b) => (a === 0 ? -1 : b === 0 ? 1 : b - a));
  const cols = depths.map((d) => ({ d, nodes: shown.filter((n) => n.depth === d) }));
  const lit = useMemo(() => {
    if (!focus) return null;
    const n = g.byId.get(focus);
    return n ? new Set([focus, ...n.in, ...n.out.map((o) => o.to)]) : null;
  }, [focus, g]);

  const wrap = useRef<HTMLDivElement>(null);
  const [paths, setPaths] = useState<{ key: string; d: string; on: boolean }[]>([]);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const measure = () => {
      const base = el.getBoundingClientRect();
      const at = (id: string) => el.querySelector<HTMLElement>(`[data-node="${CSS.escape(id)}"]`)?.getBoundingClientRect();
      const out: { key: string; d: string; on: boolean }[] = [];
      for (const n of shown) {
        const a = at(n.id);
        if (!a) continue;
        for (const o of n.out) {
          const b = at(o.to);
          if (!b) continue;
          const x1 = a.right - base.left + el.scrollLeft;
          const y1 = a.top + a.height / 2 - base.top;
          const x2 = b.left - base.left + el.scrollLeft;
          const y2 = b.top + b.height / 2 - base.top;
          const c = Math.max(30, (x2 - x1) / 2);
          out.push({ key: `${n.id}>${o.to}`, d: `M${x1},${y1} C${x1 + c},${y1} ${x2 - c},${y2} ${x2},${y2}`, on: !!focus && (n.id === focus || o.to === focus) });
        }
      }
      setPaths(out);
      setSize({ w: el.scrollWidth, h: el.scrollHeight });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [shown, focus, more]);

  if (!shown.length) return <p className="muted small">No source file in the log.</p>;
  return (
    <>
      <div className="fm-wrap" ref={wrap}>
        <svg className="fm-edges" width={size.w} height={size.h} aria-hidden>
          <defs>
            <marker id="fm-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
              <path d="M0,0 L8,4 L0,8 z" className="fm-arrowhead" />
            </marker>
          </defs>
          {paths.map((p) => (
            <path key={p.key} d={p.d} className={p.on ? 'fm-edge on' : focus ? 'fm-edge off' : 'fm-edge'} markerEnd="url(#fm-arrow)" />
          ))}
        </svg>
        <div className="fm-cols" style={{ ['--cols' as string]: cols.length }}>
          {cols.map(({ d, nodes }) => {
            const open = more.has(d) || detailed;
            const list = open ? nodes : nodes.slice(0, CAP);
            return (
              <section key={d} className="fm-col" aria-label={d === 0 ? 'Test files' : d === 1 ? 'Code that imports nothing here' : `Code at import depth ${d - 1}`}>
                <h3 className="fm-colh">{d === 0 ? 'Tests' : d === 1 ? 'Imports nothing' : `Depth ${d - 1}`}</h3>
                <ul>
                  {list.map((n) => (
                    <li key={n.id}>
                      <Node n={n} picked={focus === n.id} dim={!!lit && !lit.has(n.id)} onClick={() => onFocus(focus === n.id ? null : n.id)} />
                      {focus === n.id && <Sub r={r} g={g} n={n} onFocus={onFocus} pick={pick} onPick={onPick} edit={edit} onEdit={onEdit} />}
                    </li>
                  ))}
                </ul>
                {nodes.length > list.length && (
                  <button className="linkish small fm-more" onClick={() => setMore(new Set([...more, d]))}>
                    +{nodes.length - list.length}
                  </button>
                )}
              </section>
            );
          })}
        </div>
      </div>
      {edit?.at === 'map' && r.byId.get(edit.id) && <EditDetail r={r} e={r.byId.get(edit.id)!} at="map" />}
      <MapKey />
    </>
  );
}

function Node({ n, picked, dim, onClick }: { n: GraphNode; picked: boolean; dim: boolean; onClick: () => void }) {
  const st = status(n);
  return (
    <button data-node={n.id} className={`fm-node ch-${n.change}${picked ? ' picked' : ''}${dim ? ' dim' : ''}`} aria-pressed={picked} onClick={onClick} title={`${n.id}\n${CHANGE[n.change]}${st ? ` · ${st.word}` : ''}`}>
      <span className="fm-name">
        <span className="mono">{n.name}</span>
        {n.dir && <span className="fm-dir">{n.dir}/</span>}
      </span>
      <span className="fm-marks">
        {n.afterLastRun && <Clock className="fm-late" size={13} aria-label="Changed after the last test run" />}
        {n.test && n.weakened && <AlertTriangle className="fm-weak" size={13} aria-label="A check in it was weakened" />}
        {n.test && n.mocks && <Replace className="fm-mock" size={13} aria-label="Mocks the code it checks" />}
        {st && (
          <span className={`fm-st ${st.cls}`} aria-label={st.word}>
            <st.icon size={11} strokeWidth={3} aria-hidden />
          </span>
        )}
        {!n.test && n.in.length > 0 && (
          <span className="fm-count" title={`${n.in.length} file${n.in.length === 1 ? '' : 's'} import it`}>
            {n.in.length}
          </span>
        )}
      </span>
      <span className="sr-only">. {CHANGE[n.change]}.</span>
    </button>
  );
}

/** One glyph for how a file's tests stand: failing, passing, or (for changed code) no test at all. */
function status(n: GraphNode): { icon: typeof Check; cls: string; word: string } | null {
  if (n.end.fail) return { icon: X, cls: 'bad', word: `${n.end.fail} failing at the end` };
  if (n.end.pass) return { icon: Check, cls: 'good', word: 'Tests pass at the end' };
  if (n.end.skip) return { icon: Minus, cls: 'warn', word: 'Skipped at the end' };
  if (!n.test && n.tests.length) return { icon: CircleHelp, cls: 'none', word: 'Its tests never ran' };
  if (!n.test && n.change !== 'read' && n.change !== 'unseen') return { icon: CircleHelp, cls: 'none', word: 'No test checks it' };
  return null;
}

/** Under a picked file: its tests (or, for a test file, the tests in it) and what the session did to it. */
function Sub({ r, g, n, onFocus, pick, onPick, edit, onEdit }: { r: TestReview; g: ImportGraph; n: GraphNode; onFocus: (id: string) => void; pick: Pick; onPick: (p: Pick) => void; edit: EditPick; onEdit: (e: EditPick) => void }) {
  const opened = edit?.at === 'map' && n.editIds.includes(edit.id) ? r.byId.get(edit.id) : undefined;
  const { session: s } = useSession();
  const edits = n.editIds.map((id) => r.byId.get(id)!).filter(Boolean);
  return (
    <div className="fm-sub" role="group" aria-label={`${n.name}: tests and edits`}>
      {n.test ? (
        <div className="fm-sub-row">
          <FlaskConical size={13} className="fm-sub-k" aria-label="Tests in it" />
          {n.rows.length ? (
            n.rows.slice(0, 12).map((row) => {
              const last = [...row.cells].reverse().find((c) => c);
              const I = last === 'fail' ? X : last === 'skip' ? Minus : Check;
              const picked = pick?.kind === 'row' && pick.id === row.id;
              return (
                <button key={row.id} className={`tr-chip ${last === 'fail' ? 't-bad' : last === 'skip' ? 't-warn' : 't-quiet'}${picked ? ' picked' : ''}`} aria-pressed={picked} onClick={() => onPick(picked ? null : { kind: 'row', id: row.id })} title={row.id}>
                  <span className="tr-glyph" aria-hidden>
                    <I size={12} strokeWidth={3} />
                  </span>
                  <span className="tr-name">{row.name}</span>
                </button>
              );
            })
          ) : (
            <span className="muted small">none ran</span>
          )}
          {n.rows.length > 12 && <span className="muted small">+{n.rows.length - 12}</span>}
        </div>
      ) : (
        <div className="fm-sub-row">
          <FlaskConical size={13} className="fm-sub-k" aria-label="Tested by" />
          {n.tests.length ? (
            n.tests.map((t) => {
              const tn = g.byId.get(t)!;
              const st = status(tn);
              return (
                <button key={t} className={`tr-chip ${st?.cls === 'bad' ? 't-bad' : st?.cls === 'good' ? 't-quiet' : 't-gone'}`} onClick={() => onFocus(t)} title={`${t}${st ? ` · ${st.word}` : ''}`}>
                  <span className="tr-glyph" aria-hidden>
                    {st ? <st.icon size={12} strokeWidth={3} /> : <CircleHelp size={12} />}
                  </span>
                  <span className="tr-name">{tn.name}</span>
                  {tn.weakened && <AlertTriangle className="tr-warn" size={12} aria-label="weakened" />}
                </button>
              );
            })
          ) : (
            <span className="badge tone-bad">No test</span>
          )}
        </div>
      )}
      {edits.length > 0 && (
        <div className="fm-sub-row">
          <Pencil size={13} className="fm-sub-k" aria-label="Edits" />
          {n.test
            ? edits.map((e) => (
                <button key={e.id} className={`badge tone-${TEST_EDIT[e.kind].tone} tv-d-edit`} aria-expanded={opened?.id === e.id} onClick={() => onEdit(opened?.id === e.id ? null : { id: e.id, at: 'map' })} title={e.detail}>
                  {e.weakens && <AlertTriangle size={12} aria-hidden />}
                  {TEST_EDIT[e.kind].label}
                </button>
              ))
            : edits.slice(-4).map((e) => <StepChip key={e.id} e={s.byId.get(e.eventId)!} />)}
          {!n.test && edits.length > 4 && <span className="muted small">+{edits.length - 4}</span>}
          {n.afterLastRun && (
            <span className="badge tone-warn">
              <Clock size={12} aria-hidden /> after last run
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function MapKey() {
  return (
    <ul className="tr-key small" aria-label="Key">
      {(['added', 'modified', 'deleted', 'read'] as const).map((c) => (
        <li key={c}>
          <span className={`fm-sw ch-${c}`} aria-hidden />
          {CHANGE[c]}
        </li>
      ))}
      <li>
        <span className="fm-st good" aria-hidden>
          <Check size={11} strokeWidth={3} />
        </span>
        Tests pass
      </li>
      <li>
        <span className="fm-st bad" aria-hidden>
          <X size={11} strokeWidth={3} />
        </span>
        Tests fail
      </li>
      <li>
        <span className="fm-st none" aria-hidden>
          <CircleHelp size={11} />
        </span>
        No test
      </li>
      <li>
        <AlertTriangle className="fm-weak" size={13} aria-hidden /> Test weakened
      </li>
      <li>
        <Clock className="fm-late" size={13} aria-hidden /> Changed after last run
      </li>
      <li>
        <span className="fm-count" aria-hidden>
          3
        </span>
        Files importing it
      </li>
    </ul>
  );
}
