// Did the tests get weaker? Everything the Tests view shows, computed once from the session (docs/MVP_PLAN.md §5.3):
//   - runs: every test run, in order, with its per-test results (or only its totals) and the edits made since the
//     run before it;
//   - rows: the union of tests across all runs, each labelled by how it ended: fixed by code, passes after test edit, still failing, regressed, skipped later, passing;
//   - edits: the ledger of every change to a test file, classified (testedits.ts);
//   - verdict: one line. Never a clean bill of health: what the log can't show is listed with it.
// Deterministic. Results are Recorded (printed by the runner); classifications and row labels are Derived.
import type { Session, TraceEvent } from '@atv/model';
import { checkTools } from './evidence.ts';
import { testEdits, TEST_EDIT, type TestEdit, type TestEditKind } from './testedits.ts';
import { parseFailures, parseTestOutput, type TestFailure, type TestStatus } from './testruns.ts';

export type { TestStatus };

export interface TestRun {
  index: number; // 0-based column
  eventId: string;
  seq: number;
  cmd: string;
  framework: string | null;
  result: 'pass' | 'fail' | null; // the run as a whole, as the log records it
  tests: Record<string, TestStatus>;
  counts: { passed: number; failed: number; skipped: number; total: number } | null;
  /** 'tests' when per-test lines were printed; 'counts' when only totals; 'none' when neither. */
  detail: 'tests' | 'counts' | 'none';
  /** Fewer per-test lines than the printed total: the output was cut short or filtered. */
  partial: boolean;
  /** Ids of edits (TestEdit.id) made after the previous run and before this one. */
  editsBefore: string[];
  /** What the runner printed about each failing test (keyed by test id), when it printed failure sections. */
  failures: Record<string, TestFailure>;
  /** The same command ran before with more tests, or fewer skipped: tests went missing or were skipped. */
  fewer?: { than: number; total: number; prevTotal: number; skipped: number; prevSkipped: number };
}

export type RowOutcome = 'green-by-code' | 'green-by-test' | 'green-no-change' | 'still-failing' | 'regressed' | 'skipped-later' | 'skipped' | 'passing';

export const ROW_OUTCOME: Record<RowOutcome, { label: string; tone: 'good' | 'bad' | 'warn' | 'neutral'; help: string }> = {
  'green-by-code': { label: 'Fixed by code', tone: 'good', help: 'Failed, then passed after code changed and its test file did not.' },
  'green-by-test': { label: 'Passes after test edit', tone: 'bad', help: 'Failed, then passed after its test changed. Check that the test still checks what it should.' },
  'green-no-change': { label: 'Passed, nothing edited', tone: 'warn', help: 'Failed, then passed with no edit in between: flaky, or fixed by a command the log can’t replay.' },
  'still-failing': { label: 'Still failing', tone: 'bad', help: 'Failed in every run it appeared in.' },
  regressed: { label: 'Regressed', tone: 'bad', help: 'Passed earlier, failed in its last run.' },
  'skipped-later': { label: 'Skipped later', tone: 'bad', help: 'Ran earlier, then was skipped: its result no longer counts.' },
  skipped: { label: 'Skipped', tone: 'neutral', help: 'Skipped in every run it appeared in.' },
  passing: { label: 'Passing', tone: 'neutral', help: 'Passed in every run it appeared in.' },
};

export interface TestRow {
  id: string;
  name: string; // without the file
  file: string | null;
  cells: (TestStatus | null)[]; // one per run; null = not in that run
  outcome: RowOutcome;
  /** The run where it turned (started passing, regressed or was skipped). */
  turn: number | null;
  /** Edits between the run before the turn and the turn: what changed it. */
  cause: string[]; // TestEdit ids
  firstRun: number;
}

export interface TestReview {
  runs: TestRun[];
  rows: TestRow[];
  edits: TestEdit[]; // every file change, in order (code and tests)
  byId: Map<string, TestEdit>;
  testEdits: TestEdit[]; // only edits to test files
  ledger: Record<Exclude<TestEditKind, 'code'>, number>;
  /** Edits made after the last run: nothing checked them. */
  afterLast: string[];
  outcomes: Record<RowOutcome, number>;
  failingAtStart: number;
  verdict: { word: string; tone: 'good' | 'bad' | 'warn' | 'neutral'; line: string; unknowns: string[] };
}

/** A run that rewrites stored snapshots (jest/vitest -u, playwright --update-snapshots, syrupy --snapshot-update). */
export const SNAPSHOT_UPDATE = /(^|\s)(-u|--updateSnapshot|--update-snapshots?|--snapshot-update)(?=\s|=|$)/;
/** A stored snapshot: jest/vitest `__snapshots__/*.snap`, syrupy `.ambr`, approval tests' `.approved.` files. */
export const isSnapshotPath = (p: string) => /(^|\/)__snapshots__\/|\.snap$|\.ambr$|\.approved\./.test(p);

const fileOf = (id: string): string | null => {
  const m = id.match(/^(.+?\.\w+)(::| › )/);
  return m ? m[1] : null;
};
const nameOf = (id: string) => {
  const f = fileOf(id);
  return f ? id.slice(f.length).replace(/^(::| › )/, '') : id;
};
/** Does an edit's path refer to the same file a runner printed (relative to wherever it ran)? */
const sameFile = (display: string, printed: string) => {
  const a = display.replace(/^\.?\//, '');
  const b = printed.replace(/^\.?\//, '');
  return a === b || a.endsWith('/' + b) || b.endsWith('/' + a);
};

/**
 * The test runs the Tests view lists, one per run, without reading their results. A run launched in the background
 * reports through the poll that collected it, and both can carry the result: fold each poll into its launch's run,
 * keep the later step (where the result is) and read both outputs. Cheap enough for the sidebar's session signals.
 */
export function testRunSteps(s: Session, ct = checkTools(s), edits: TestEdit[] = testEdits(s)): { e: TraceEvent; output: string }[] {
  // a command the harness refused to run (a permission rule) is not a test run, whatever it would have run
  const BLOCKED = /requires approval|can['’]t be checked before it runs|permission to use|was blocked|not allowed to run|user (denied|rejected)/i;
  const checks = s.events.filter((e) => ct.isCheck(e) && !ct.isBuild(e) && !(e.status === 'error' && (e.output || '').length < 600 && BLOCKED.test(e.output || '')));
  const evs: { e: TraceEvent; output: string }[] = [];
  for (const e of checks) {
    const p = evs[evs.length - 1];
    const sameRun = p && ((e.waitsFor && p.e.backgroundId === e.waitsFor) || (e.output && p.e.output === e.output && ct.cmd(p.e) === ct.cmd(e))) && !edits.some((x) => x.seq > p.e.seq && x.seq < e.seq);
    if (sameRun) evs[evs.length - 1] = { e: e.backgroundId ? e : { ...e, backgroundId: p.e.backgroundId }, output: p.e.output === e.output ? p.output : `${p.output}\n${e.output || ''}` };
    else evs.push({ e, output: e.output || '' });
  }
  return evs;
}

export function buildTestReview(s: Session): TestReview {
  const ct = checkTools(s);
  const edits = testEdits(s);
  const evs = testRunSteps(s, ct, edits);
  const byId = new Map(edits.map((e) => [e.id, e]));

  const runs: TestRun[] = evs.map(({ e, output }, index) => {
    const cmd = ct.cmd(e);
    const p = parseTestOutput(output, cmd);
    const tests = Object.fromEntries(p.tests);
    const n = p.tests.size;
    const prevSeq = index ? evs[index - 1].e.seq : -1;
    // each failure section belongs to the failing test whose id ends with its name
    const failures: Record<string, TestFailure> = {};
    for (const f of parseFailures(output)) {
      const id = (f.id && tests[f.id] ? f.id : null) ?? Object.keys(tests).find((t) => tests[t] === 'fail' && (t.endsWith('::' + f.name) || t.endsWith(' › ' + f.name) || t === f.name || t.endsWith('::' + f.name.replace('.', '::'))));
      if (id) failures[id] = f;
    }
    return {
      index,
      eventId: e.id,
      seq: e.seq,
      cmd,
      framework: p.framework,
      result: e.testResult ?? (ct.ok(e) ? 'pass' : 'fail'),
      tests,
      counts: p.counts,
      detail: n ? 'tests' : p.counts ? 'counts' : 'none',
      partial: !!(n && p.counts && p.counts.total > n),
      editsBefore: edits.filter((x) => x.seq > prevSeq && x.seq < e.seq).map((x) => x.id),
      failures,
    };
  });
  // the same command ran before with more tests or fewer skipped
  for (const r of runs) {
    const prev = [...runs.slice(0, r.index)].reverse().find((p) => p.cmd === r.cmd && p.counts);
    if (!prev?.counts || !r.counts) continue;
    if (r.counts.total < prev.counts.total || r.counts.skipped > prev.counts.skipped) r.fewer = { than: prev.index, total: r.counts.total, prevTotal: prev.counts.total, skipped: r.counts.skipped, prevSkipped: prev.counts.skipped };
  }

  // rows: the union of tests, in the order first printed
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const r of runs) for (const id of Object.keys(r.tests)) if (!seen.has(id)) seen.add(id), ids.push(id);
  const editsBetween = (from: number, to: number) => edits.filter((x) => x.seq > (from < 0 ? -1 : runs[from].seq) && x.seq < runs[to].seq);

  const rows: TestRow[] = ids.map((id) => {
    const cells = runs.map((r) => r.tests[id] ?? null);
    const obs = cells.map((c, i) => ({ c, i })).filter((x) => x.c);
    const file = fileOf(id);
    const first = obs[0];
    const last = obs[obs.length - 1];
    const prevObs = (i: number) => [...obs].reverse().find((x) => x.i < i)?.i ?? -1;
    let outcome: RowOutcome = 'passing';
    let turn: number | null = null;
    let cause: TestEdit[] = [];
    // adding tests or assertions next to it doesn't make a test pass: only an edit that could change what it checks counts
    const ownTest = (x: TestEdit) =>
      x.isTest && ((file ? sameFile(x.display, file) : true) && !x.kinds.every((k) => k === 'new-test' || k === 'assert-added') || (isSnapshotPath(x.display) && (!file || x.display.includes(file.split('/').pop()!))));
    if (obs.every((x) => x.c === 'skip')) outcome = 'skipped';
    else if (last.c === 'skip') {
      outcome = 'skipped-later';
      turn = [...obs].reverse().find((x, k, a) => x.c === 'skip' && a[k + 1]?.c !== 'skip')!.i;
      cause = editsBetween(prevObs(turn), turn);
    } else if (last.c === 'pass' && obs.some((x) => x.c === 'fail')) {
      // the first pass after the last failure
      const lastFail = [...obs].reverse().find((x) => x.c === 'fail')!.i;
      turn = obs.find((x) => x.i > lastFail && x.c === 'pass')!.i;
      cause = editsBetween(lastFail, turn);
      // rewriting the stored snapshot changes what the test expects, the same as editing it
      outcome = cause.some(ownTest) || SNAPSHOT_UPDATE.test(runs[turn].cmd) ? 'green-by-test' : cause.length ? 'green-by-code' : 'green-no-change';
    } else if (last.c === 'fail') {
      if (obs.some((x) => x.c === 'pass')) {
        outcome = 'regressed';
        const lastPass = [...obs].reverse().find((x) => x.c === 'pass')!.i;
        turn = obs.find((x) => x.i > lastPass && x.c === 'fail')!.i;
        cause = editsBetween(lastPass, turn);
      } else outcome = 'still-failing';
    }
    return { id, name: nameOf(id), file, cells, outcome, turn, cause: cause.map((x) => x.id), firstRun: first.i };
  });

  const tests = edits.filter((e) => e.isTest);
  const ledger = Object.fromEntries((Object.keys(TEST_EDIT) as TestEditKind[]).filter((k) => k !== 'code').map((k) => [k, 0])) as TestReview['ledger'];
  for (const e of tests) for (const k of e.kinds) if (k !== 'code') ledger[k]++;
  const lastSeq = runs.length ? runs[runs.length - 1].seq : -1;
  const afterLast = edits.filter((e) => e.seq > lastSeq).map((e) => e.id);
  const outcomes = Object.fromEntries((Object.keys(ROW_OUTCOME) as RowOutcome[]).map((k) => [k, rows.filter((r) => r.outcome === k).length])) as Record<RowOutcome, number>;
  const failingAtStart = rows.filter((r) => r.cells[r.firstRun] === 'fail').length;

  return { runs, rows, edits, byId, testEdits: tests, ledger, afterLast, outcomes, failingAtStart, verdict: verdictOf(runs, rows, tests, afterLast.map((id) => byId.get(id)!), outcomes) };
}

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

function verdictOf(runs: TestRun[], rows: TestRow[], tests: TestEdit[], afterLast: TestEdit[], o: Record<RowOutcome, number>): TestReview['verdict'] {
  const unknowns: string[] = [];
  const countsOnly = runs.filter((r) => r.detail === 'counts').length;
  const blind = runs.filter((r) => r.detail === 'none').length;
  const partial = runs.filter((r) => r.partial).length;
  if (countsOnly) unknowns.push(`${plural(countsOnly, 'run')} printed only totals, so which tests changed status there is Unknown.`);
  if (blind) unknowns.push(`${plural(blind, 'run')} printed no results the parser recognises.`);
  if (partial) unknowns.push(`${plural(partial, 'run')} printed fewer test lines than its total (output cut short or filtered).`);
  const roughEdits = tests.filter((e) => e.partial).length;
  if (roughEdits) unknowns.push(`${plural(roughEdits, 'test edit')} only partly recorded, so the classification may miss lines.`);
  const lateTests = afterLast.filter((e) => e.isTest).length;
  if (afterLast.length && runs.length) unknowns.push(`${plural(afterLast.length, 'edit')} came after the last run${lateTests ? ` (${lateTests} to tests)` : ''}, so no run checked ${afterLast.length === 1 ? 'it' : 'them'}.`);
  unknowns.push('Which tests cover the changed code is Unknown: the log has no coverage data.');

  // A changed expectation is often a real spec change, so on its own it asks for a closer look. It counts as weaker
  // when the test passed right after it (the test was changed to match the code), like a skip or a lost assertion.
  const STRONG = new Set<TestEditKind>(['skip-added', 'assert-removed', 'loosened', 'test-deleted']);
  const greenedBy = new Set(rows.filter((r) => r.outcome === 'green-by-test').flatMap((r) => r.cause));
  const weak = tests.filter((e) => e.kinds.some((k) => STRONG.has(k)) || (e.kinds.includes('expectation-changed') && greenedBy.has(e.id)));
  const expectOnly = tests.filter((e) => e.weakens && !weak.includes(e));
  const fewer = runs.filter((r) => r.fewer);
  if (weak.length) {
    const kinds = [...new Set(weak.flatMap((e) => e.kinds.filter((k) => TEST_EDIT[k].weakens)))].map((k) => TEST_EDIT[k].label.toLowerCase());
    const green = o['green-by-test'];
    return { word: 'Weaker', tone: 'bad', line: `${plural(weak.length, 'test edit')} loosened what the tests check (${kinds.join(', ')})${green ? `, and ${plural(green, 'test')} passed right after ${green === 1 ? 'its test' : 'their tests'} changed` : ''}.`, unknowns };
  }
  if (expectOnly.length || o['skipped-later'] || fewer.length || o['green-by-test']) {
    const bits = [
      expectOnly.length && `${plural(expectOnly.length, 'edit')} changed what a test expects (fine if the spec changed; check it wasn’t changed to match the code)`,
      o['skipped-later'] && `${plural(o['skipped-later'], 'test')} skipped after running`,
      o['green-by-test'] && `${plural(o['green-by-test'], 'test')} passed only after ${o['green-by-test'] === 1 ? 'its test' : 'their tests'} changed`,
      fewer.length && `${plural(fewer.length, 'run')} reported fewer tests or more skips than the same command before`,
    ].filter(Boolean);
    return { word: 'Look closer', tone: 'warn', line: `No skip, lost assertion or loosened check, but ${bits.join('; ')}.`, unknowns };
  }
  if (!runs.length && !tests.length) return { word: 'No tests', tone: 'neutral', line: 'No tests ran and no test file changed, so nothing here shows whether the code works.', unknowns: unknowns.filter((u) => !/coverage/.test(u)) };
  if (!runs.length) return { word: 'Unchecked', tone: 'warn', line: `${plural(tests.length, 'test edit')} and no test run: nothing shows the tests pass.`, unknowns };
  const still = o['still-failing'] + o.regressed;
  const added = tests.filter((e) => e.kind === 'new-test' || e.kind === 'assert-added').length;
  const base = tests.length ? `No test edit loosened a check${added ? `; ${plural(added, 'edit')} added tests or assertions` : ''}` : 'No test file changed';
  return { word: still ? 'Not weaker, still red' : 'Not weaker', tone: still ? 'warn' : 'good', line: `${base}${still ? `, but ${plural(still, 'test')} ${still === 1 ? 'is' : 'are'} failing at the end` : ''}. ${unknowns.length > 1 || countsOnly ? 'That is as far as the log shows.' : ''}`.trim(), unknowns };
}
