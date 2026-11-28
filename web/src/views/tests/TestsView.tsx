// Tests: a timeline of test runs over real logs, and the session's files with their tests
// (docs/MVP_PLAN.md §5.3), with the code the tests check placed in the project's areas. Test risks are on Changes.
//
//   ┌ Runs ─ one column per run: edits just before it, pass / fail / skip bar, only the tests that moved ──────────┐
//   │ the picked test: how it ended, the run where it turned, what changed just before                               │
//   ┌ Files: tests, then code by import depth, lines for imports; picking a file opens its tests under it and narrows ┐
//   │ the runs and the test edits to them                                                                             │
// A test edit opens where it was clicked (a run's edit glyphs, the picked test, a file's panel): its lines and the facts.
// Summary | Detailed sits beside the page title. The summary hides what has nothing to say (tests that passed again
// unchanged, quiet areas, minor test edits); the detailed view shows everything. Keys: j / k move between tests that
// moved, Esc clears the pick, then the file.
import { useEffect, useMemo, useState } from 'react';
import { buildTestMap, type Dependents, type TestMap, type TestReview } from '@atv/evidence';
import { typingIn } from '../../lib/format.ts';
import { useSession } from '../../lib/load.ts';
import { useRoute } from '../../lib/router.ts';
import { useDependents } from '../shared/review.ts';
import { FilesMap, useImportGraph } from './FilesMap.tsx';
import { RowDetail, rowDomId, Runs, RunsKey, runMarks } from './Runs.tsx';
import type { EditPick } from './EditDetail.tsx';
import { ViewFrame } from '../ViewFrame.tsx';
import { useSharedTestReview } from '../shared/testReview.ts';
import '../shared/panels.css';
import './tests.css';

export type Pick = { kind: 'row'; id: string } | null;

/** The session's test review, built once. */
export const useTestReview = (): TestReview => useSharedTestReview();

const maps = new WeakMap<TestReview, WeakMap<object, TestMap>>();
const NO_DEPS = {};

/** The test map, rebuilt once the project's import scan arrives (when the project folder is on this machine). */
export function useTestMap(r: TestReview): { m: TestMap; depsNote: string } {
  const { session: s } = useSession();
  const changed = useMemo(() => [...new Set(r.edits.filter((e) => !e.isTest && e.kind === 'code').map((e) => e.display))], [r]);
  const deps = useDependents(changed);
  const d: Dependents | null = deps.state === 'ready' ? deps.deps : null;
  const m = useMemo(() => {
    const byDeps = maps.get(r) ?? maps.set(r, new WeakMap()).get(r)!;
    const k = d ?? NO_DEPS;
    let hit = byDeps.get(k);
    if (!hit) byDeps.set(k, (hit = buildTestMap(s, r, d)));
    return hit;
  }, [s, r, d]);
  const depsNote = deps.state === 'ready' ? `The project folder is on this machine, so test files that import a changed file are added too (scanned ${deps.deps.scanned} files).` : deps.state === 'none' ? `${deps.why} Only the log’s own imports and names are used.` : '';
  return { m, depsNote };
}

const DETAIL_KEY = 'atv:tests:detailed';
function useDetailed(): [boolean, (v: boolean) => void] {
  const [v, setV] = useState(() => {
    try {
      return localStorage.getItem(DETAIL_KEY) === '1';
    } catch {
      return false;
    }
  });
  const set = (x: boolean) => {
    setV(x);
    try {
      localStorage.setItem(DETAIL_KEY, x ? '1' : '0');
    } catch {
      /* blocked storage: the choice lasts until reload */
    }
  };
  return [v, set];
}

export function TestsView() {
  const r = useTestReview();
  const { m } = useTestMap(r);
  const route = useRoute();
  const drawerOpen = route.page === 'session' && (!!route.step || !!route.file);
  const [pick, setPickRaw] = useState<Pick>(null);
  // an opened test edit shows where it was clicked: under the runs, the picked test, or a file in the map
  const [edit, setEdit] = useState<EditPick>(null);
  const [detailed, setDetailed] = useDetailed();
  const g = useImportGraph(r, m);
  // a picked file narrows the runs and the test edits to its tests (a test file's own, or the tests of a code file)
  const [focus, setFocus] = useState<string | null>(null);
  const focusTests = useMemo(() => {
    const n = focus ? g.byId.get(focus) : undefined;
    if (!n) return null;
    const files = n.test ? [n] : n.tests.map((t) => g.byId.get(t)!).filter(Boolean);
    return files.length ? files : null;
  }, [focus, g]);
  const inArea = useMemo(() => (focusTests ? r.rows.filter((x) => focusTests.some((f) => f.rows.includes(x))) : r.rows), [focusTests, r]);
  const area = focusTests ? focus : null;
  const setArea = setFocus;
  const marks = useMemo(() => runMarks(r, inArea, detailed), [r, inArea, detailed]);
  // the tests that moved, in the order they first moved: what j / k walk through
  const rows = useMemo(() => {
    const seen = new Set<string>();
    const out: typeof r.rows = [];
    for (const col of marks) for (const x of col) if (!seen.has(x.row.id)) (seen.add(x.row.id), out.push(x.row));
    return out;
  }, [marks]);
  const row = pick?.kind === 'row' ? r.rows.find((x) => x.id === pick.id) : undefined;
  // picking a test or an edit from elsewhere shows it, even when the current filters hide it
  const setPick = (p: Pick) => {
    if (p?.kind === 'row' && area && !inArea.some((x) => x.id === p.id)) setArea(null);
    if (p?.kind === 'row' && !detailed && !rows.some((x) => x.id === p.id)) setDetailed(true);
    setPickRaw(p);
    if (p?.kind === 'row') requestAnimationFrame(() => document.getElementById(rowDomId(r, p.id))?.scrollIntoView({ block: 'nearest' }));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (drawerOpen || typingIn(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'j' || e.key === 'k') {
        if (!rows.length) return;
        const i = row ? rows.findIndex((x) => x.id === row.id) : -1;
        const next = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'j' ? 1 : -1)))] ?? rows[0];
        setPick({ kind: 'row', id: next.id });
        requestAnimationFrame(() => document.getElementById(rowDomId(r, next.id))?.focus());
      } else if (e.key === 'Escape' && edit) setEdit(null);
      else if (e.key === 'Escape' && pick) setPick(null);
      else if (e.key === 'Escape' && focus) setFocus(null);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const toggle = (
    <div className="seg tv-detail-toggle" role="group" aria-label="How much to show">
      <button aria-pressed={!detailed} onClick={() => setDetailed(false)} title="Only what moved: no tests that passed again unchanged, no quiet areas">
        Summary
      </button>
      <button aria-pressed={detailed} onClick={() => setDetailed(true)} title="Every test, area and edit">
        Detailed
      </button>
    </div>
  );

  return (
    <ViewFrame id="tests" placeholder={false} actions={toggle}>
      <section className="card tr-card" aria-labelledby="tr-h">
        <h2 id="tr-h" className="sr-only">
          Runs
        </h2>
        {!r.runs.length ? (
          <p className="muted">No test ran in this session{r.testEdits.length ? `, though ${r.testEdits.length} test file${r.testEdits.length === 1 ? ' was' : 's were'} changed` : ''}.</p>
        ) : (
          <>
            <Runs r={r} rows={inArea} pick={pick} onPick={setPick} detailed={detailed} edit={edit} onEdit={setEdit} />
            <RunsKey />
          </>
        )}
        {row && <RowDetail r={r} m={m} row={row} edit={edit} onEdit={setEdit} />}
      </section>

      <section className="card fm-card" aria-labelledby="fm-h">
        <div className="mg-head">
          <h2 id="fm-h">Files</h2>
          {area && (
            <span className="tv-filter small" role="status">
              Runs show <span className="mono">{g.byId.get(area)?.name}</span>
              {g.byId.get(area)?.test ? '' : '’s tests'}.{' '}
              <button className="linkish" onClick={() => setFocus(null)}>
                Show all
              </button>
            </span>
          )}
        </div>
        <FilesMap r={r} g={g} detailed={detailed} focus={focus} onFocus={setFocus} pick={pick} onPick={setPick} edit={edit} onEdit={setEdit} />
      </section>

    </ViewFrame>
  );
}
