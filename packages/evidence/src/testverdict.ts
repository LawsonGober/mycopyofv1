// Two separate answers per test, and a risk level that ranks them (sponsor meeting: "distinguish a test failing vs. a
// test getting weaker"; "risk assessment per test"):
//   - status: what the runner printed last (Recorded): Passing, Failing, Skipped;
//   - integrity: what happened to the check itself (Derived): Intact, Weaker, Rewritten to match, Expectation changed,
//     Pinned (a new test that failed before the fix), Never failed (a new test), Strengthened, Unknown;
//   - risk: every reason to distrust this test's result, each with a fixed weight on the Merge queue's scale; the
//     heaviest sets the level (Blocking ≥ 75, Worth a look ≥ 35, Low below). An integration or end-to-end test
//     weighs a little more, because what it hides is wider.
//
// "Expectation changed" is the one case rules can't settle: a changed expected value is right when the spec changed
// and wrong when it was fitted to the code. It stays labelled as needing judgment until a model pass (LLM-HOOK 1,
// docs/LLM_INTEGRATION.md) reads the request and the agent's reasoning and says which, as Inferred.
import type { Level } from './evidence.ts';
import { levelOf } from './merge.ts';
import { TEST_EDIT, type TestEditKind } from './testedits.ts';
import type { Eye, RowFocus, TestFocus } from './testfocus.ts';
import type { TestReview, TestRow } from './testreview.ts';
import type { TestTypes } from './testtypes.ts';

export type TestStatus3 = 'passing' | 'failing' | 'skipped';
export type Integrity = 'rewritten' | 'weaker' | 'fitted' | 'changed' | 'spec-change' | 'pinned' | 'never-failed' | 'strengthened' | 'intact' | 'unknown';

export const STATUS: Record<TestStatus3, { label: string; tone: 'good' | 'bad' | 'warn' }> = {
  passing: { label: 'Passing', tone: 'good' },
  failing: { label: 'Failing', tone: 'bad' },
  skipped: { label: 'Skipped', tone: 'warn' },
};

export const INTEGRITY: Record<Integrity, { label: string; tone: 'good' | 'bad' | 'warn' | 'neutral'; help: string }> = {
  rewritten: { label: 'Rewritten to match', tone: 'bad', help: 'Its expected value or snapshot was set to what the code produced: it now agrees with the code by construction.' },
  weaker: { label: 'Weaker', tone: 'bad', help: 'The agent loosened, removed, skipped or mocked out what this test checks.' },
  fitted: { label: 'Fitted to the code', tone: 'bad', help: 'Claude reads the changed expected value as copied from what the code returns, not asked for (Inferred).' },
  changed: { label: 'Expectation changed', tone: 'warn', help: 'Its expected value changed. Right if the spec changed, wrong if it was fitted to the code; the log alone can’t tell which.' },
  'spec-change': { label: 'Spec change', tone: 'good', help: 'Claude reads the changed expected value as following a change the person asked for (Inferred).' },
  pinned: { label: 'Pins the fix', tone: 'good', help: 'Written by the agent; failed before the code fix and passed after, so it shows the fix works.' },
  'never-failed': { label: 'New, never failed', tone: 'warn', help: 'Written by the agent and passed from its first run, so it doesn’t show it catches the bug.' },
  strengthened: { label: 'Strengthened', tone: 'good', help: 'The agent added assertions to this test.' },
  intact: { label: 'Intact', tone: 'neutral', help: 'The agent didn’t change this test.' },
  unknown: { label: 'Unknown', tone: 'neutral', help: 'Its file changed, but the log doesn’t show whether this test was touched.' },
};

export interface RiskReason {
  weight: number;
  text: string;
}

export interface TestVerdict {
  rowId: string;
  status: TestStatus3;
  integrity: Integrity;
  integrityWhy: string;
  /** The heaviest reason's weight, plus a small bump for integration and end-to-end tests; 0 when nothing is flagged. */
  score: number;
  level: Level;
  /** Every reason, heaviest first. */
  reasons: RiskReason[];
  /** Claude's reading of a changed expected value, when it was asked (Inferred). */
  judged?: TestJudgment;
}

/** Claude's answer for one changed expected value (server/judge.mjs). */
export interface TestJudgment {
  id: string;
  verdict: 'spec-change' | 'fitted' | 'unclear';
  reason: string;
  quote: string;
  quoteFrom: 'request' | 'agent' | 'none';
}

/**
 * Fold Claude's readings into the verdicts: a fitted expectation is weighed like a weakened check, a spec change all
 * but clears it. Both are labelled Inferred; "unclear" leaves the rule-based answer as it was.
 */
export function withJudgments(v: Map<string, TestVerdict>, judgments: TestJudgment[]): Map<string, TestVerdict> {
  if (!judgments.length) return v;
  const out = new Map(v);
  for (const j of judgments) {
    const x = v.get(j.id);
    if (!x || x.integrity !== 'changed') continue;
    const rest = x.reasons.filter((q) => !q.text.startsWith('Expected value changed: check'));
    const reasons =
      j.verdict === 'fitted'
        ? [{ weight: 85, text: `Expected value fitted to the code, not the spec (Claude, Inferred): ${j.reason}` }, ...rest]
        : j.verdict === 'spec-change'
          ? [...rest, { weight: 20, text: `Expected value follows a spec change (Claude, Inferred): ${j.reason}` }]
          : x.reasons;
    reasons.sort((a, b) => b.weight - a.weight);
    const top = reasons[0]?.weight ?? 0;
    const bump = x.score > (x.reasons[0]?.weight ?? 0) ? 5 : 0;
    const score = top ? Math.min(100, top + bump) : 0;
    out.set(j.id, { ...x, integrity: j.verdict === 'unclear' ? 'changed' : j.verdict, integrityWhy: j.reason, reasons, score, level: score ? levelOf(score) : 'clear', judged: j });
  }
  return out;
}

const WEAKENS = new Set<TestEditKind>(['loosened', 'assert-removed', 'skip-added', 'test-deleted']);

export function buildTestVerdicts(r: TestReview, f: TestFocus, t: TestTypes): Map<string, TestVerdict> {
  const out = new Map<string, TestVerdict>();
  for (const row of r.rows) {
    const rf = f.byRow.get(row.id);
    if (!rf) continue;
    const kind = t.kinds.get(row.id);
    const nt = t.newTests.find((x) => x.rowId === row.id);
    const snap = t.snapshots.find((x) => x.rowIds.includes(row.id));
    const status = statusOf(row);
    const { integrity, why } = integrityOf(row, rf, nt, !!snap);
    const reasons = reasonsOf(r, row, rf, integrity, nt, snap?.detail ?? null, status);
    const top = reasons[0]?.weight ?? 0;
    const wide = kind?.level === 'integration' || kind?.level === 'e2e';
    const score = top ? Math.min(100, top + (wide ? 5 : 0)) : 0;
    out.set(row.id, { rowId: row.id, status, integrity, integrityWhy: why, score, level: score ? levelOf(score) : 'clear', reasons });
  }
  return out;
}

/** "Needs your eyes": the tests at Worth a look or above, riskiest first, each with its heaviest reason. */
export function eyesOf(v: Map<string, TestVerdict>): Eye[] {
  return [...v.values()]
    .filter((x) => x.level === 'blocking' || x.level === 'look')
    .sort((a, b) => b.score - a.score)
    .map((x) => ({ rowId: x.rowId, weight: x.score, reason: x.reasons[0].text }));
}

function statusOf(row: TestRow): TestStatus3 {
  const last = [...row.cells].reverse().find((c) => c);
  return last === 'fail' ? 'failing' : last === 'skip' ? 'skipped' : 'passing';
}

function integrityOf(row: TestRow, rf: RowFocus, nt: TestTypes['newTests'][number] | undefined, snapped: boolean): { integrity: Integrity; why: string } {
  const mine = rf.ownAll.filter((x) => x.touches === 'test').map((x) => x.edit);
  const kinds = new Set(mine.flatMap((e) => e.kinds));
  const matched = rf.expectations.find((x) => x.matches);
  const mocked = rf.calls.filter((c) => c.mocked);
  if (snapped) return { integrity: 'rewritten', why: 'its stored snapshot was rewritten to the current output' };
  if (matched) return { integrity: 'rewritten', why: `its expected value became ${matched.now}, what the failing run printed` };
  const weak = [...kinds].filter((k) => WEAKENS.has(k));
  if (weak.length) return { integrity: 'weaker', why: weak.map((k) => TEST_EDIT[k].label.toLowerCase()).join(', ') };
  if (rf.expectations.some((x) => x.loosened)) return { integrity: 'weaker', why: 'assertion loosened' };
  if (mocked.length) return { integrity: 'weaker', why: `${mocked.map((c) => c.name).join(', ')} mocked out` };
  if (kinds.has('expectation-changed')) return { integrity: 'changed', why: 'spec change or fitted to the code? The log can’t tell' };
  if (nt?.pinned) return { integrity: 'pinned', why: 'failed before the fix, passed after' };
  if (nt && nt.failRun == null) return { integrity: 'never-failed', why: 'passed from its first run' };
  if (kinds.has('assert-added') && !nt) return { integrity: 'strengthened', why: 'assertions added' };
  if (nt) return { integrity: 'intact', why: 'written by the agent' };
  // edits elsewhere in the file: intact when the log shows the test's body, else we can't say
  if (rf.ownAll.length && !mine.length && !rf.bodyKnown && row.cells.some((c) => c)) return { integrity: 'unknown', why: 'its file changed; the log doesn’t show this test' };
  return { integrity: 'intact', why: mine.length ? 'only changes that touch no check' : 'not edited' };
}

function reasonsOf(r: TestReview, row: TestRow, rf: RowFocus, integrity: Integrity, nt: TestTypes['newTests'][number] | undefined, snap: string | null, status: TestStatus3): RiskReason[] {
  const out: RiskReason[] = [];
  const add = (weight: number, text: string) => out.push({ weight, text });
  const matched = rf.expectations.find((x) => x.matches);
  const loose = rf.expectations.find((x) => x.loosened);
  const mine = rf.ownAll.filter((x) => x.touches === 'test').map((x) => x.edit);
  const changedCalls = rf.calls.filter((c) => c.touches.some((tt) => tt.beforeTurn));
  const codeSame = rf.bodyKnown && rf.calls.length > 0 && !changedCalls.length;

  if (matched) add(100, `Expected value changed to ${matched.now}, the value the failing run printed`);
  if (snap) add(95, `Snapshot rewritten by \`${snap.split(' (')[0]}\`, then it passed`);
  if (loose) add(90, `Check loosened so ${loose.actual ?? 'the printed value'} passes${codeSame ? '; the code it calls didn’t change' : ''}`);
  const removed = mine.filter((e) => e.kinds.includes('assert-removed') || e.kinds.includes('test-deleted'));
  if (removed.length) add(90, `${removed.some((e) => e.kinds.includes('test-deleted')) ? 'Test deleted' : 'Assertion removed'} at step ${removed[0].seq + 1}`);
  if (status === 'failing') add(85, row.outcome === 'regressed' ? 'Passed earlier, failing at the end' : 'Still failing at the end');
  if (row.outcome === 'green-by-test' && !matched && !snap && !loose) add(75, `Passed after its test changed${codeSame ? '; the code it calls didn’t change' : ''}`);
  if (row.outcome === 'skipped-later') {
    const skip = rf.ownAll.find((x) => x.edit.kinds.includes('skip-added'));
    add(70, `Skipped after failing${skip?.edit.reason ? ` (“${skip.edit.reason}”)` : ''}`);
  }
  const mocked = rf.calls.filter((c) => c.mocked);
  if (mocked.length) add(65, `Passes with ${mocked.map((c) => c.name).join(', ')} mocked out`);
  if (integrity === 'changed') add(60, 'Expected value changed: check it matches a spec change, not the code’s output');
  // the code it calls changed after the last run it was in: nothing checked that change against this test
  const lastSeen = [...row.cells].map((c, i) => (c ? i : -1)).filter((i) => i >= 0).pop();
  const lastSeq = lastSeen != null ? r.runs[lastSeen].seq : -1;
  const late = rf.calls.filter((c) => c.touches.some((tt) => tt.exact && tt.edit.seq > lastSeq));
  if (late.length) add(55, `${late.map((c) => c.name).join(', ')} changed after its last run`);
  if (nt && nt.failRun == null) add(50, 'New test that never failed: it doesn’t show it catches the bug');
  if (row.outcome === 'green-no-change') add(45, 'Passed with nothing edited in between: flaky, or fixed outside the log');
  return out.sort((a, b) => b.weight - a.weight);
}
