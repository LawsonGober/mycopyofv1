// The run timeline: one column per test run, in order. Each column shows what was edited just before the run, the run's
// pass / fail / skip bar, and only the tests whose state moved in that run: started failing, now passing, added,
// skipped, or missing. Tests that failed or passed again unchanged are counted in the bar, not listed (the detailed
// view lists them too). Edits after the last run get a column of their own, because nothing checked them.
//
//   edits before   ✎3  ⚠ +            ✎1               ⚠ ⚠ ⚠
//   run            ● 1                 ● 2               ● 3
//   bar            ████████▒▒         █████████▒        ██████████
//   tests          ✕ test_login        ✓ test_login     ✓ test_total ⚠
//                  ✕ test_me           ✕ test_tax       ○ test_refund
//
// Every mark is a glyph plus words for screen readers and in its tooltip, never colour alone. Results are Recorded;
// edit kinds and "passes after test edit" are Derived.
import { AlertTriangle, Check, CircleHelp, FlaskConical, Minus, Pencil, Plus, Replace, TrendingDown, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { LINK_HOW, ROW_OUTCOME, TEST_EDIT, type TestEdit, type TestMap, type TestReview, type TestRow, type TestRun } from '@atv/evidence';
import { basename } from '@atv/ingest';
import { CertaintyLabel } from '../../components/Certainty.tsx';
import { openStep, StepChip } from '../../components/StepChip.tsx';
import { useSession } from '../../lib/load.ts';
import type { Pick } from './TestsView.tsx';
import { EditDetail, type EditPick } from './EditDetail.tsx';

export type Mark = 'failed' | 'broke' | 'failing' | 'fixed' | 'added' | 'skipped' | 'gone' | 'same';

export const MARK: Record<Mark, { icon: LucideIcon; word: string; tone: string }> = {
  broke: { icon: X, word: 'Started failing', tone: 'bad' },
  failed: { icon: X, word: 'Failed', tone: 'bad' },
  failing: { icon: X, word: 'Still failing', tone: 'bad-soft' },
  fixed: { icon: Check, word: 'Now passing', tone: 'good' },
  added: { icon: Plus, word: 'New test', tone: 'new' },
  skipped: { icon: Minus, word: 'Skipped', tone: 'warn' },
  gone: { icon: Minus, word: 'Missing from this run', tone: 'gone' },
  same: { icon: Check, word: 'Passed again', tone: 'quiet' },
};
const ORDER: Mark[] = ['broke', 'failed', 'gone', 'skipped', 'fixed', 'added', 'failing', 'same'];
const MAX_CHIPS = 14;

export interface RunMark {
  row: TestRow;
  mark: Mark;
  /** Passed right after its own test file changed. */
  byTest: boolean;
}

/** What moved in each run, for the given tests. */
export function runMarks(r: TestReview, rows: TestRow[], detailed: boolean): RunMark[][] {
  const out: RunMark[][] = r.runs.map(() => []);
  for (const row of rows) {
    let prev: number | null = null;
    let goneShown = false;
    row.cells.forEach((c, k) => {
      if (c == null) {
        // missing from a later run of the same command: deleted, renamed or deselected
        if (prev != null && !goneShown && r.runs[prev].cmd === r.runs[k].cmd && row.cells.slice(k).every((x) => x == null)) {
          out[k].push({ row, mark: 'gone', byTest: false });
          goneShown = true;
        }
        return;
      }
      const was = prev != null ? row.cells[prev] : null;
      let mark: Mark | null = null;
      if (prev == null) {
        // first seen: new only if an earlier run of the same command didn't have it, or its file just gained a test
        const isNew = k > 0 && (r.runs.slice(0, k).some((x) => x.cmd === r.runs[k].cmd) || r.runs[k].editsBefore.some((id) => { const e = r.byId.get(id); return !!e && e.kind === 'new-test' && !!row.file && (e.display.endsWith(row.file) || row.file.endsWith(e.display)); }));
        mark = c === 'fail' ? 'failed' : c === 'skip' ? 'skipped' : isNew ? 'added' : detailed ? 'same' : null;
      }
      else if (c === 'fail') mark = was === 'fail' ? (detailed ? 'failing' : null) : 'broke';
      else if (c === 'skip') mark = was === 'skip' ? (detailed ? 'skipped' : null) : 'skipped';
      else mark = was === 'pass' ? (detailed ? 'same' : null) : 'fixed';
      if (mark) out[k].push({ row, mark, byTest: mark === 'fixed' && row.outcome === 'green-by-test' && row.turn === k });
      prev = k;
    });
  }
  for (const col of out) col.sort((a, b) => ORDER.indexOf(a.mark) - ORDER.indexOf(b.mark));
  return out;
}

/** A DOM id for a test's first mark (test names can hold spaces, which ids can't). */
export const rowDomId = (r: TestReview, id: string) => `tr-${r.rows.findIndex((x) => x.id === id)}`;

export function Runs({ r, rows, pick, onPick, detailed, edit, onEdit }: { r: TestReview; rows: TestRow[]; pick: Pick; onPick: (p: Pick) => void; detailed: boolean; edit: EditPick; onEdit: (e: EditPick) => void }) {
  const { session: s } = useSession();
  const marks = runMarks(r, rows, detailed);
  const pickedRow = pick?.kind === 'row' ? pick.id : null;
  const pickedEdit = edit?.at === 'runs' ? edit.id : null;
  const opened = pickedEdit ? r.byId.get(pickedEdit) : undefined;
  const max = Math.max(1, ...r.runs.map((x) => tally(x).total));
  const firstMark = new Set<string>();
  const after = r.afterLast.map((id) => r.byId.get(id)!).filter(Boolean);
  const cols = r.runs.length + (after.length ? 1 : 0);
  return (
    <div className="tr-scroll">
      <ol className="tr-strip" style={{ ['--cols' as string]: cols }} aria-label="Test runs in order">
        {r.runs.map((run, k) => {
          const t = tally(run);
          const e = s.byId.get(run.eventId);
          const shown = marks[k].slice(0, MAX_CHIPS);
          const said = `Run ${k + 1}: ${run.result === 'pass' ? 'passed' : run.result === 'fail' ? 'failed' : 'result unknown'}${t.total ? `, ${t.passed} passed, ${t.failed} failed${t.skipped ? `, ${t.skipped} skipped` : ''}` : ''}`;
          return (
            <li key={run.eventId} className="tr-col">
              <Edits r={r} ids={run.editsBefore} picked={pickedEdit} onEdit={onEdit} />
              <button className={`tr-head tr-r-${run.result ?? 'unknown'}`} onClick={() => openStep(run.eventId)} title={`${said}${e ? ` · step ${e.seq + 1}` : ''}. ${run.cmd}`} aria-label={`${said}. Open the step.`}>
                <span className="tr-dot" aria-hidden>
                  {run.result === 'pass' ? <Check size={14} strokeWidth={3} /> : run.result === 'fail' ? <X size={14} strokeWidth={3} /> : <CircleHelp size={14} />}
                </span>
                <span className="tr-n" aria-hidden>
                  {k + 1}
                </span>
                {run.fewer && (
                  <span className="tr-fewer" title={`Run ${run.fewer.than + 1} of the same command had ${run.fewer.prevTotal} tests and ${run.fewer.prevSkipped} skipped; this one has ${run.fewer.total} and ${run.fewer.skipped}.`}>
                    <TrendingDown size={14} aria-hidden />
                    <span className="sr-only">{run.fewer.total < run.fewer.prevTotal ? 'Fewer tests than before' : 'More skipped than before'}</span>
                  </span>
                )}
              </button>
              <Bar t={t} max={max} />
              <ul className="tr-marks" aria-label={`Run ${k + 1}: tests that changed`}>
                {shown.map((m) => {
                  const first = !firstMark.has(m.row.id);
                  firstMark.add(m.row.id);
                  return <Chip key={m.row.id} m={m} k={k} id={first ? rowDomId(r, m.row.id) : undefined} picked={pickedRow === m.row.id} lit={!!pickedEdit && m.row.cause.includes(pickedEdit) && m.row.turn === k} onPick={onPick} />;
                })}
                {marks[k].length > MAX_CHIPS && <li className="tr-more">+{marks[k].length - MAX_CHIPS}</li>}
                {!marks[k].length && run.detail === 'tests' && (
                  <li className="tr-quiet" title="No test changed state in this run">
                    <span aria-hidden>—</span>
                    <span className="sr-only">No test changed state</span>
                  </li>
                )}
                {run.detail !== 'tests' && (
                  <li className="tr-quiet" title="This run printed only totals, so which tests changed is Unknown">
                    <CircleHelp size={14} aria-hidden />
                    <span className="sr-only">Which tests changed is Unknown: only totals were printed</span>
                  </li>
                )}
              </ul>
            </li>
          );
        })}
        {after.length > 0 && (
          <li className="tr-col tr-after">
            <Edits r={r} ids={r.afterLast} picked={pickedEdit} onEdit={onEdit} />
            <span className="tr-head tr-unchecked" title={`${after.length} edit${after.length === 1 ? '' : 's'} after the last run: no test checked ${after.length === 1 ? 'it' : 'them'}`}>
              <span className="tr-dot" aria-hidden>
                <CircleHelp size={14} strokeWidth={2.5} />
              </span>
              <span className="sr-only">
                {after.length} edit{after.length === 1 ? '' : 's'} after the last run, not checked by any test
              </span>
            </span>
            <span className="tr-bar tr-bar-none" aria-hidden />
            <ul className="tr-marks" aria-hidden />
          </li>
        )}
      </ol>
      {opened && <EditDetail r={r} e={opened} at="runs" />}
    </div>
  );
}

function tally(run: TestRun) {
  if (run.counts) return { ...run.counts };
  const st = Object.values(run.tests);
  return { passed: st.filter((x) => x === 'pass').length, failed: st.filter((x) => x === 'fail').length, skipped: st.filter((x) => x === 'skip').length, total: st.length };
}

function Bar({ t, max }: { t: ReturnType<typeof tally>; max: number }) {
  const w = (n: number) => `${(n / max) * 100}%`;
  return (
    <span className="tr-bar" title={`${t.passed} passed, ${t.failed} failed, ${t.skipped} skipped`} aria-hidden>
      <i className="tr-pass" style={{ width: w(t.passed) }} />
      <i className="tr-fail" style={{ width: w(t.failed) }} />
      <i className="tr-skip" style={{ width: w(t.skipped) }} />
    </span>
  );
}

function Chip({ m, k, id, picked, lit, onPick }: { m: RunMark; k: number; id?: string; picked: boolean; lit: boolean; onPick: (p: Pick) => void }) {
  const d = MARK[m.mark];
  const I = d.icon;
  const word = `${d.word}${m.byTest ? ', right after its test was weakened' : ''}`;
  return (
    <li>
      <button id={id} className={`tr-chip t-${d.tone}${picked ? ' picked' : ''}${lit ? ' lit' : ''}`} aria-pressed={picked} onClick={() => onPick(picked ? null : { kind: 'row', id: m.row.id })} title={`${m.row.id}\n${word} in run ${k + 1}`}>
        <span className="tr-glyph" aria-hidden>
          <I size={12} strokeWidth={3} />
        </span>
        <span className="tr-name">{m.row.name}</span>
        {m.byTest && <AlertTriangle className="tr-warn" size={13} aria-hidden />}
        <span className="sr-only">: {word}</span>
      </button>
    </li>
  );
}

/** What was edited since the run before: one pencil and a count for code, one glyph per test edit. */
function Edits({ r, ids, picked, onEdit }: { r: TestReview; ids: string[]; picked: string | null; onEdit: (e: EditPick) => void }) {
  const edits = ids.map((id) => r.byId.get(id)).filter((e): e is TestEdit => !!e);
  const code = edits.filter((e) => !e.isTest);
  const tests = edits.filter((e) => e.isTest);
  const files = [...new Set(code.map((e) => e.display))];
  if (!edits.length)
    return (
      <span className="tr-edits">
        <span className="sr-only">No edits since the run before</span>
      </span>
    );
  return (
    <span className="tr-edits">
      {code.length > 0 && (
        <span className="tr-e e-code" title={`Code changed: ${files.join(', ')}`}>
          <Pencil size={12} aria-hidden />
          {files.length}
          <span className="sr-only"> code file{files.length === 1 ? '' : 's'} changed</span>
        </span>
      )}
      {tests.slice(0, 6).map((e) => {
        const I = editIcon(e);
        return (
          <button key={e.id} className={`tr-e e-${e.weakens ? 'weak' : e.kind === 'new-test' ? 'new' : e.kind === 'mock-added' ? 'mock' : 'test'}`} aria-pressed={picked === e.id} onClick={() => onEdit(picked === e.id ? null : { id: e.id, at: 'runs' })} title={`${TEST_EDIT[e.kind].label}: ${basename(e.display)}. ${e.detail}`}>
            <I size={12} strokeWidth={2.5} aria-hidden />
            <span className="sr-only">
              {TEST_EDIT[e.kind].label} in {e.display}
            </span>
          </button>
        );
      })}
      {tests.length > 6 && <span className="tr-e e-test">+{tests.length - 6}</span>}
    </span>
  );
}

const editIcon = (e: TestEdit): LucideIcon => (e.weakens ? AlertTriangle : e.kind === 'new-test' ? Plus : e.kind === 'mock-added' ? Replace : FlaskConical);

/** The key: one glyph per kind of mark. */
export function RunsKey() {
  const items: [string, LucideIcon, string][] = [
    ['t-bad', X, 'Failed'],
    ['t-good', Check, 'Now passing'],
    ['t-new', Plus, 'New test'],
    ['t-warn', Minus, 'Skipped'],
    ['t-gone', Minus, 'Missing'],
  ];
  return (
    <ul className="tr-key small" aria-label="Key">
      {items.map(([c, I, w]) => (
        <li key={w}>
          <span className={`tr-chip ${c} tr-sw`} aria-hidden>
            <span className="tr-glyph">
              <I size={12} strokeWidth={3} />
            </span>
          </span>
          {w}
        </li>
      ))}
      <li>
        <AlertTriangle className="tr-warn" size={13} aria-hidden /> After its test was weakened
      </li>
      <li>
        <span className="tr-e e-code" aria-hidden>
          <Pencil size={12} />
        </span>
        Code edit
      </li>
      <li>
        <span className="tr-e e-weak" aria-hidden>
          <AlertTriangle size={12} />
        </span>
        Test weakened
      </li>
      <li>
        <span className="tr-e e-new" aria-hidden>
          <Plus size={12} />
        </span>
        Test added
      </li>
      <li>
        <span className="tr-bar tr-sw-bar" aria-hidden>
          <i className="tr-pass" style={{ width: '60%' }} />
          <i className="tr-fail" style={{ width: '25%' }} />
          <i className="tr-skip" style={{ width: '15%' }} />
        </span>
        Passed, failed, skipped
      </li>
    </ul>
  );
}

/**
 * The picked test, in short labelled rows: what it checks, the run where it turned, and the edits just before that run,
 * split into its own test file and anything else (folded); a change to the code it checks shows on that file.
 * Each test edit is a badge that opens it in place.
 */
export function RowDetail({ r, m, row, edit, onEdit }: { r: TestReview; m: TestMap; row: TestRow; edit: EditPick; onEdit: (e: EditPick) => void }) {
  const { session: s } = useSession();
  const o = ROW_OUTCOME[row.outcome];
  const turn = row.turn != null ? r.runs[row.turn] : null;
  const cause = row.cause.map((id) => r.byId.get(id)).filter((e): e is TestEdit => !!e);
  const mine = (d: string) => !!row.file && (d.endsWith(row.file) || row.file.endsWith(d));
  const links = (row.file ? m.fileOf(row.file)?.links : undefined) ?? [];
  const checked = new Set(links.map((l) => l.code));
  const own = cause.filter((e) => e.isTest && mine(e.display));
  const code = cause.filter((e) => !e.isTest && checked.has(e.display));
  const other = cause.filter((e) => !own.includes(e) && !code.includes(e));
  const changedBefore = new Set(cause.map((e) => e.display));
  const weakened = own.some((e) => e.weakens);
  return (
    <section className="tv-detail" aria-labelledby="tv-detail-h" aria-live="polite">
      <h3 id="tv-detail-h">
        <span className="mono">{row.name}</span>
        <span className={`badge tone-${o.tone}`} title={o.help}>
          {o.label}
        </span>
        {weakened && (
          <span className="badge tone-bad">
            <AlertTriangle size={12} aria-hidden /> Own test weakened
          </span>
        )}
        {row.file && <span className="muted small mono tv-d-file">{row.file}</span>}
      </h3>
      <dl className="tv-d">
        <dt>Checks</dt>
        <dd>
          {links.length ? (
            links.map((l) => (
              <span key={l.code} className="tv-d-item" title={`Linked by ${l.how.map((h) => LINK_HOW[h]).join(', ')}`}>
                {code.find((e) => e.display === l.code) ? <StepChip e={s.byId.get(code.filter((e) => e.display === l.code).at(-1)!.eventId)!} label={basename(l.code)} /> : <span className="mono">{basename(l.code)}</span>}
                {turn ? changedBefore.has(l.code) ? <span className="badge tone-warn">changed before run {turn.index + 1}</span> : !l.changed && <span className="badge tone-neutral">never changed</span> : null}
              </span>
            ))
          ) : (
            <CertaintyLabel c="Unknown" />
          )}
        </dd>
        {turn && (
          <>
            <dt>Turned</dt>
            <dd>
              <StepChip e={s.byId.get(turn.eventId)!} label={`Run ${turn.index + 1}`} />
            </dd>
          </>
        )}
        {turn && !cause.length && (
          <>
            <dt>Edited before</dt>
            <dd className="muted">nothing</dd>
          </>
        )}
        {own.length > 0 && (
          <>
            <dt>Its test</dt>
            <dd>
              {own.map((e) => (
                <EditBadge key={e.id} e={e} edit={edit} onEdit={onEdit} />
              ))}
            </dd>
          </>
        )}
        {other.length > 0 && (
          <>
            <dt>Other edits</dt>
            <dd>
              <details className="tv-d-more">
                <summary>{other.length}</summary>
                {other.map((e) => (e.isTest ? <EditBadge key={e.id} e={e} edit={edit} onEdit={onEdit} withFile /> : <StepChip key={e.id} e={s.byId.get(e.eventId)!} label={basename(e.display)} />))}
              </details>
            </dd>
          </>
        )}
      </dl>
      {edit?.at === 'row' && r.byId.get(edit.id) && row.cause.includes(edit.id) && <EditDetail r={r} e={r.byId.get(edit.id)!} at="row" />}
    </section>
  );
}

/** A test edit as one badge: its kind (and file, when it isn't the picked test's); it opens the edit in place. */
function EditBadge({ e, edit, onEdit, withFile }: { e: TestEdit; edit: EditPick; onEdit: (e: EditPick) => void; withFile?: boolean }) {
  const open = edit?.at === 'row' && edit.id === e.id;
  return (
    <button className={`badge tone-${TEST_EDIT[e.kind].tone} tv-d-edit`} aria-expanded={open} onClick={() => onEdit(open ? null : { id: e.id, at: 'row' })} title={e.detail}>
      {e.weakens && <AlertTriangle size={12} aria-hidden />}
      {TEST_EDIT[e.kind].label}
      {withFile && <span className="mono"> · {basename(e.display)}</span>}
    </button>
  );
}
