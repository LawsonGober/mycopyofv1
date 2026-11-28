// Every change to a test file, classified by what it did to the checks. Deterministic: rules over the diff lines, no
// LLM. The rules are the multi-language ones from tracescope-lenses-v2/src/analyze/tests.js plus set 1's "loosened"
// rule (tracescope-views/src/views/tests.js). Both the Tests view and the Merge view's "tests weaker" signal read this,
// so the two never disagree.
//
// A newly written test file has no structuredPatch, so new tests are found from the file's full content: the file
// history (files.ts) keeps a Write's content, and eventChanges diffs it against the empty file.
import type { FileHistory, Session, TraceEvent } from '@atv/model';
import type { DiffLine } from './diff.ts';
import { isDocPath, isTestPath } from './gist.ts';
import { eventChanges } from './story.ts';

export type TestEditKind =
  | 'code' // a change to code that isn't a test
  | 'new-test' // a test declaration added, or a new test file
  | 'assert-added' // more assertions than before
  | 'skip-added'
  | 'assert-removed'
  | 'loosened' // an exact check became approximate or one-sided (approx, abs=, >=, toBeCloseTo…)
  | 'expectation-changed' // the same check now expects a different value
  | 'mock-added'
  | 'test-deleted' // a test file deleted, or a test declaration removed
  | 'test'; // some other change to a test file

export const TEST_EDIT: Record<TestEditKind, { label: string; short: string; weakens: boolean; tone: 'good' | 'bad' | 'warn' | 'neutral'; help: string }> = {
  code: { label: 'Code edit', short: 'code', weakens: false, tone: 'neutral', help: 'Changed code that isn’t a test.' },
  'new-test': { label: 'New test', short: 'new test', weakens: false, tone: 'good', help: 'Added a test, or wrote a new test file.' },
  'assert-added': { label: 'Assertion added', short: 'assert added', weakens: false, tone: 'good', help: 'The test checks more than it did.' },
  'skip-added': { label: 'Test skipped', short: 'skip added', weakens: true, tone: 'bad', help: 'A skip or xfail marker was added: the test no longer runs, or its failure no longer counts.' },
  'assert-removed': { label: 'Assertion removed', short: 'assert removed', weakens: true, tone: 'bad', help: 'The test checks less than it did.' },
  loosened: { label: 'Assertion loosened', short: 'loosened', weakens: true, tone: 'bad', help: 'An exact check became approximate or one-sided, so more results pass.' },
  'expectation-changed': { label: 'Expected value changed', short: 'expectation changed', weakens: true, tone: 'bad', help: 'The same check now expects a different value. Fine if the spec changed; a red flag if it was changed to match the code.' },
  'mock-added': { label: 'Mock added', short: 'mock added', weakens: false, tone: 'warn', help: 'A mock or patch replaces real behaviour; check that it doesn’t stand in for the code under test.' },
  'test-deleted': { label: 'Test deleted', short: 'test deleted', weakens: true, tone: 'bad', help: 'A test file or test declaration was removed.' },
  test: { label: 'Test edit', short: 'test', weakens: false, tone: 'neutral', help: 'Changed a test file without adding, removing or changing a check.' },
};

/** Most severe first: the kind a badge shows when an edit has several. */
const SEVERITY: TestEditKind[] = ['test-deleted', 'skip-added', 'assert-removed', 'loosened', 'expectation-changed', 'mock-added', 'new-test', 'assert-added', 'test', 'code'];

export interface TestEdit {
  id: string; // eventId + path
  eventId: string;
  seq: number;
  path: string;
  display: string;
  isTest: boolean;
  kinds: TestEditKind[]; // most severe first; ['code'] for code edits
  kind: TestEditKind; // kinds[0]
  weakens: boolean;
  detail: string; // one sentence
  /** The changed lines that triggered the rules (assertions, skips, declarations), for the ledger. */
  lines: DiffLine[];
  /** Every changed line in this file, for the full diff. */
  all: DiffLine[];
  reason?: string; // a skip's stated reason, from the code
  /** The diff was reconstructed from a shell command, so the classification may miss lines. */
  partial: boolean;
}

const ASSERT = /\b(assert\w*|expect\s*\(|\.should\b|should\.|t\.(is|equal|deepEqual|true|false|ok)|require\.\w+|XCTAssert\w*|EXPECT_\w+|ASSERT_\w+|toBe|toEqual|toHaveBeenCalled\w*|toMatch\w*|Assert\.\w+)/;
const SKIP = /\b(it|test|describe)\.(skip|todo)\b|\bx(it|describe|test)\s*\(|@pytest\.mark\.(skip|xfail)|@unittest\.skip|pytest\.(skip|xfail)\(|\[Ignore\b|@Ignore|@Disabled|t\.Skip\(|#\[ignore\]|\{\s*skip\s*:\s*true/;
const DECL = /\[(Test|UnityTest|Fact|Theory|TestMethod|TestCase)\b|^\s*(it|test)(\.each\b.*)?\s*\(|^\s*(async\s+)?def test_|^\s*func Test\w+\(|@Test\b|^\s*#\[test\]/;
const MOCK = /\bjest\.(fn|mock|spyOn)|unstable_mockModule|vi\.(fn|mock|spyOn)|\bmock\w*\s*\(|MagicMock|@patch\b|\bpatch\(|monkeypatch\.setattr|sinon\.|\bt\.mock\./i;
// a check that accepts a range of results
const LOOSE = /approx|\babs\s*=|\brel\s*=|>=|<=|toBeCloseTo|toBeGreaterThan\w*|toBeLessThan\w*|toBeTruthy|toBeDefined|toContain|toMatchObject|expect\.any|assertAlmostEqual|assertIn\b|assertTrue|InDelta|InEpsilon|\bin\b|is not None|!= None/;

const strip = (l: DiffLine) => l.text;
/** Two assertion lines that check the same subject: a long shared prefix (`assert order.total == `). */
function sameCheck(a: string, b: string): boolean {
  const x = a.trim();
  const y = b.trim();
  if (x === y) return false;
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i++;
  return i >= Math.min(10, Math.floor(Math.min(x.length, y.length) * 0.6));
}

/** Classify one file's change. Exported for tests; views call testEdits(). */
export function classifyTestChange(ch: { path: string; display: string; lines: DiffLine[]; created: boolean; deleted: boolean; fragment: boolean; approx: boolean }): Omit<TestEdit, 'id' | 'eventId' | 'seq'> {
  // a fragment (Edit's old/new strings) still has every changed line; a change rebuilt from a shell command may not
  const base = { path: ch.path, display: ch.display, all: ch.lines, partial: ch.approx };
  if (!isTestPath(ch.display)) return { ...base, isTest: false, kinds: ['code'], kind: 'code', weakens: false, detail: `Changed ${ch.display}.`, lines: [] };
  if (ch.deleted) return { ...base, isTest: true, kinds: ['test-deleted'], kind: 'test-deleted', weakens: true, detail: `${ch.display} was deleted.`, lines: [] };

  const minus = ch.lines.filter((l) => l.t === '-');
  const plus = ch.lines.filter((l) => l.t === '+');
  const count = (xs: DiffLine[], re: RegExp) => xs.filter((l) => re.test(strip(l))).length;
  const kinds = new Set<TestEditKind>();
  const hit: DiffLine[] = [];
  const parts: string[] = [];
  const n = (k: number, one: string, many = one + 's') => `${k} ${k === 1 ? one : many}`;

  const decls = count(plus, DECL) - count(minus, DECL);
  if (ch.created || decls > 0) {
    kinds.add('new-test');
    const k = Math.max(decls, count(plus, DECL));
    parts.push(ch.created ? `New test file${k ? ` with ${n(k, 'test')}` : ''}.` : `${n(decls, 'test')} added.`);
    hit.push(...plus.filter((l) => DECL.test(strip(l))));
  }
  if (ch.created) return { ...base, isTest: true, kinds: ['new-test'], kind: 'new-test', weakens: false, detail: parts.join(' '), lines: hit };

  if (decls < 0) {
    kinds.add('test-deleted');
    parts.push(`${n(-decls, 'test')} removed.`);
    hit.push(...minus.filter((l) => DECL.test(strip(l))));
  }
  const skips = count(plus, SKIP) - count(minus, SKIP);
  let reason: string | undefined;
  if (skips > 0) {
    kinds.add('skip-added');
    const lines = plus.filter((l) => SKIP.test(strip(l)));
    reason = lines.map((l) => strip(l).match(/reason\s*=\s*["'`]([^"'`]+)/)?.[1] ?? strip(l).match(/(?:skip|xfail)\(\s*["'`]([^"'`]+)/)?.[1]).find(Boolean);
    parts.push(`${n(skips, 'test')} marked skip${reason ? ` (“${reason}”)` : ''}.`);
    hit.push(...lines);
  }

  // pair each removed assertion with the added one that checks the same subject
  const oldA = minus.filter((l) => ASSERT.test(strip(l)));
  const newA = plus.filter((l) => ASSERT.test(strip(l)));
  const used = new Set<DiffLine>();
  let loosened = 0;
  let changed = 0;
  for (const m of oldA) {
    const p = newA.find((x) => !used.has(x) && sameCheck(strip(m), strip(x)));
    if (!p) continue;
    used.add(p);
    if (LOOSE.test(strip(p)) && !LOOSE.test(strip(m))) loosened++;
    else changed++;
    hit.push(m, p);
  }
  if (loosened) {
    kinds.add('loosened');
    parts.push(`${n(loosened, 'assertion')} loosened.`);
  }
  if (changed) {
    kinds.add('expectation-changed');
    parts.push(`${n(changed, 'expected value')} changed.`);
  }
  const lost = oldA.length - newA.length;
  if (lost > 0) {
    kinds.add('assert-removed');
    parts.push(`${n(lost, 'assertion')} removed.`);
    hit.push(...oldA.filter((m) => !hit.includes(m)));
  } else if (lost < 0 && !kinds.has('new-test')) {
    kinds.add('assert-added');
    parts.push(`${n(-lost, 'assertion')} added.`);
    hit.push(...newA.filter((p) => !used.has(p)));
  }
  const mocks = count(plus, MOCK) - count(minus, MOCK);
  if (mocks > 0) {
    kinds.add('mock-added');
    parts.push(`${n(mocks, 'mock')} added.`);
    hit.push(...plus.filter((l) => MOCK.test(strip(l))));
  }
  if (!kinds.size) {
    kinds.add('test');
    parts.push(ch.lines.some((l) => l.t !== ' ') ? `Changed ${ch.display} without touching a check.` : `Changed ${ch.display}; the log doesn’t show the lines.`);
  }
  const sorted = SEVERITY.filter((k) => kinds.has(k));
  const order = new Map(ch.lines.map((l, i) => [l, i]));
  return { ...base, isTest: true, kinds: sorted, kind: sorted[0], weakens: sorted.some((k) => TEST_EDIT[k].weakens), detail: parts.join(' '), lines: [...new Set(hit)].sort((a, b) => order.get(a)! - order.get(b)!), reason };
}

const cache = new WeakMap<TraceEvent, TestEdit[]>();

/** Nothing shows the file existed before the session: no known content before the agent's first change, which wrote the whole file. */
function newInSession(f: FileHistory): boolean {
  const base = f.versions[0]?.kind === 'baseline' ? f.versions[0] : null;
  const first = f.versions.find((v) => v.kind !== 'baseline');
  return !base?.content && (first?.kind === 'create' || first?.kind === 'write');
}

/** One TestEdit per file an event changed (docs and side effects of commands left out). */
export function eventTestEdits(s: Session, e: TraceEvent): TestEdit[] {
  const hit = cache.get(e);
  if (hit) return hit;
  const out: TestEdit[] = [];
  for (const ch of eventChanges(s, e)) {
    if (isDocPath(ch.display)) continue;
    const f = s.files.find((x) => x.path === ch.path);
    const ver = f?.versions.find((v) => v.eventId === e.id);
    if (ver?.sideEffect) continue;
    const t = classifyTestChange(ch);
    // deleting a test file the agent created in this same session (a scratch script) takes away nothing that was there
    if (t.kind === 'test-deleted' && ch.deleted && f && newInSession(f)) {
      out.push({ id: `${e.id}:${ch.path}`, eventId: e.id, seq: e.seq, ...t, kinds: ['test'], kind: 'test', weakens: false, detail: `Deleted ${ch.display}, which it created in this session.` });
      continue;
    }
    out.push({ id: `${e.id}:${ch.path}`, eventId: e.id, seq: e.seq, ...t });
  }
  cache.set(e, out);
  return out;
}

/** Every file change in the session, in order. */
export function testEdits(s: Session): TestEdit[] {
  return s.events.filter((e) => e.versions.length).flatMap((e) => eventTestEdits(s, e));
}
