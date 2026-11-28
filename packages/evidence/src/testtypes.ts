// What kind of test each one is, and the two questions that only make sense once you know:
//   - regression proof: did a test the agent wrote fail before the fix and pass after? That red → green is the only
//     evidence a test pins the bug; a new test that never failed may not exercise it at all;
//   - snapshot rewrites: running with -u (or editing a stored .snap) makes the snapshot whatever the code produced,
//     the snapshot version of changing an expected value to match the output.
//
// Types come from the test's path, its markers and what its body uses, so they are Derived. A test with no signal is
// left Untyped rather than guessed. A level (unit / integration / end-to-end) and tags (regression, snapshot,
// property-based) are separate: a regression test is usually also a unit test.
import type { Session } from '@atv/model';
import { commandOf } from '@atv/ingest';
import type { Eye, TestFocus } from './testfocus.ts';
import { isSnapshotPath, SNAPSHOT_UPDATE, type TestReview, type TestRow } from './testreview.ts';

export type TestLevel = 'unit' | 'integration' | 'e2e';
export type TestTag = 'regression' | 'snapshot' | 'property';
export type TypeKey = TestLevel | TestTag | 'untyped';

export const TEST_TYPE: Record<TypeKey, { label: string; help: string }> = {
  unit: { label: 'Unit', help: 'Checks code on its own: no database, network, server or browser in what the log shows of it.' },
  integration: { label: 'Integration', help: 'Goes through a database, an HTTP client, a server or another real dependency.' },
  e2e: { label: 'End-to-end', help: 'Drives the whole app through a browser or its public interface.' },
  regression: { label: 'Regression', help: 'Pins a bug: named after one, or written by the agent and failed before the fix.' },
  snapshot: { label: 'Snapshot', help: 'Compares output with a stored copy. Rewriting the copy (-u) makes it pass whatever the code does.' },
  property: { label: 'Property-based', help: 'Checks a rule over many generated inputs.' },
  untyped: { label: 'Untyped', help: 'Nothing in the log shows what kind of test this is.' },
};

export interface TestKind {
  level: TestLevel | null;
  tags: TestTag[];
  /** Why, one phrase per signal. */
  why: string[];
}

/** A test the agent wrote in this session, and whether it failed before the code fix that made it pass. */
export interface NewTest {
  rowId: string;
  editId: string;
  seq: number;
  /** Failed, then passed after code changed: the test pins the fix. */
  pinned: boolean;
  failRun: number | null;
  passRun: number | null;
}

export interface SnapshotUpdate {
  eventId: string;
  seq: number;
  how: 'command' | 'file';
  detail: string; // the command, or the snapshot file
  /** Tests that went green at this rewrite. */
  rowIds: string[];
}

export interface TestTypes {
  kinds: Map<string, TestKind>;
  /** Count per type, in a fixed order, zeros left out. */
  counts: { key: TypeKey; n: number }[];
  newTests: NewTest[];
  /** One line on whether the fix is pinned by a test the agent wrote; null when it wrote none. */
  proof: { line: string; tone: 'good' | 'warn' | 'bad' } | null;
  snapshots: SnapshotUpdate[];
  /** "Needs your eyes" entries these add. */
  eyes: Eye[];
}

const E2E_PATH = /(^|\/)(e2e|end-to-end|cypress|playwright|acceptance)(\/|$)/i;
const E2E_TEXT = /@playwright\/test|from ['"]cypress['"]|\bcy\.(visit|get)\b|\bpage\.goto\(|selenium|webdriver|puppeteer/i;
const INT_PATH = /(^|\/)(integration|integ|functional|api_tests?|it)(\/|$)/i;
const INT_MARK = /mark\.integration|@Tag\(["']integration|describe\(['"][^'"]*integration/i;
const INT_BODY = /\b(TestClient|supertest|request\(app\)|requests\.(get|post|put|delete)|httpx|aiohttp|live_server|testcontainers|sqlite3\.connect|create_engine|psycopg|redis\.|boto3|fetch\(['"]https?:)/;
const INT_FIXTURE = /^(client|api_client|app_client|db|database|db_session|session|engine|conn|connection|server|live_server|redis|s3|tmp_db)$/;
const UNIT_PATH = /(^|\/)unit(s)?(\/|$)/i;
const SNAP_TEXT = /toMatchSnapshot|toMatchInlineSnapshot|toHaveScreenshot|assert_match_snapshot|snapshot\.assert_match|==\s*snapshot\b|\bmatchSnapshot\(/;
const PROP_PATH = /(^|\/)(property|properties|prop|fuzz|hypothesis)(\/|_)|_propert(y|ies)\./i;
const PROP_TEXT = /\bfrom hypothesis\b|@given\(|fast-check|\bfc\.(assert|property)\(|proptest!|quickcheck/;
const REG_NAME = /regress|issue_?\d+|bug_?\d+|\bgh_?\d+|#\d+|_\d{3,}$/i;

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
/** The command itself, without the redirects and pipes that only shape its output (`2>&1 | grep …`). */
const shortCmd = (cmd: string) => cmd.split('\n')[0].split(/\s+(?:\d?>&?\d?|\||&&|;)\s*/)[0].slice(0, 80);
const short = (row: TestRow) => row.name.replace(/\[.*\]$/, '').split(/::| › /).pop()!;

/** The fixtures a Python test asks for: `def test_x(client, db):` → client, db. */
function params(body: string, name: string): string[] {
  const m = body.match(new RegExp(`def\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\(([^)]*)\\)`));
  return m ? m[1].split(',').map((p) => p.trim().split(/[:=\s]/)[0]).filter(Boolean) : [];
}

export function buildTestTypes(s: Session, r: TestReview, f: TestFocus): TestTypes {
  // ── tests the agent wrote, and regression proof ────────────────────
  const newTests: NewTest[] = [];
  for (const row of r.rows) {
    const name = short(row);
    const decl = new RegExp(`(def\\s+|func\\s+|(it|test)\\s*\\(\\s*['"\`])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
    const firstSeq = r.runs[row.firstRun]?.seq ?? Infinity;
    const created = r.testEdits.find((e) => e.seq < firstSeq && e.kinds.includes('new-test') && e.all.some((l) => l.t === '+' && decl.test(l.text)) && (!row.file || e.display.endsWith(row.file) || row.file.endsWith(e.display)));
    if (!created) continue;
    const obs = row.cells.map((c, i) => ({ c, i })).filter((x) => x.c);
    const failRun = obs.find((x) => x.c === 'fail')?.i ?? null;
    const passRun = failRun != null ? (obs.find((x) => x.i > failRun && x.c === 'pass')?.i ?? null) : null;
    newTests.push({ rowId: row.id, editId: created.id, seq: created.seq, pinned: row.outcome === 'green-by-code' && obs[0]?.c === 'fail', failRun, passRun });
  }

  // ── snapshot rewrites ───────────────────────────────────────────────
  const snapshots: SnapshotUpdate[] = [];
  for (const run of r.runs) {
    if (!SNAPSHOT_UPDATE.test(run.cmd)) continue;
    const out = s.byId.get(run.eventId)?.output ?? '';
    const n = out.match(/(\d+) snapshots? (?:updated|written)/)?.[1];
    snapshots.push({ eventId: run.eventId, seq: run.seq, how: 'command', detail: `${shortCmd(run.cmd)}${n ? ` (${plural(+n, 'snapshot')} rewritten)` : ''}`, rowIds: r.rows.filter((x) => x.turn === run.index && x.outcome === 'green-by-test').map((x) => x.id) });
  }
  for (const e of r.edits.filter((x) => isSnapshotPath(x.display))) {
    snapshots.push({ eventId: e.eventId, seq: e.seq, how: 'file', detail: e.display, rowIds: r.rows.filter((x) => x.cause.includes(e.id) && x.outcome === 'green-by-test').map((x) => x.id) });
  }
  // a -u run that isn't itself a recorded test run (piped, backgrounded) still counts when the log shows the command
  for (const e of s.events) {
    const cmd = commandOf(e.input) || '';
    if (!SNAPSHOT_UPDATE.test(cmd) || !/\b(jest|vitest|playwright|pytest|npm\s+(run\s+)?test)\b/.test(cmd) || snapshots.some((x) => x.eventId === e.id)) continue;
    snapshots.push({ eventId: e.id, seq: e.seq, how: 'command', detail: shortCmd(cmd), rowIds: [] });
  }
  snapshots.sort((a, b) => a.seq - b.seq);
  const snapRows = new Set(snapshots.flatMap((x) => x.rowIds));

  // ── each test's kind ───────────────────────────────────────────────
  const kinds = new Map<string, TestKind>();
  for (const row of r.rows) {
    const rf = f.byRow.get(row.id);
    const path = row.file ?? row.id;
    const body = rf?.body ?? '';
    const text = `${rf?.fileText ?? ''}\n${body}`;
    const why: string[] = [];
    let level: TestLevel | null = null;
    const fx = params(text, short(row)).filter((p) => INT_FIXTURE.test(p));
    if (E2E_PATH.test(path)) (level = 'e2e'), why.push('in an end-to-end folder');
    else if (E2E_TEXT.test(text)) (level = 'e2e'), why.push('drives a browser');
    else if (INT_PATH.test(path)) (level = 'integration'), why.push('in an integration folder');
    else if (INT_MARK.test(text)) (level = 'integration'), why.push('marked integration');
    else if (fx.length) (level = 'integration'), why.push(`uses the ${fx.join(', ')} fixture${fx.length > 1 ? 's' : ''}`);
    else if (INT_BODY.test(body)) (level = 'integration'), why.push('calls a real client or database');
    else if (UNIT_PATH.test(path)) (level = 'unit'), why.push('in a unit folder');
    else if (rf?.bodyKnown && rf.calls.length) (level = 'unit'), why.push('calls project code directly, with no database, network or browser');

    const tags: TestTag[] = [];
    const nt = newTests.find((x) => x.rowId === row.id);
    if (REG_NAME.test(short(row)) || REG_NAME.test(path.split('/').pop() ?? '')) tags.push('regression'), why.push('named after a bug');
    else if (nt?.pinned) tags.push('regression'), why.push('written by the agent, failed before the fix, passed after');
    if (SNAP_TEXT.test(text) || snapRows.has(row.id)) tags.push('snapshot'), why.push('compares with a stored snapshot');
    if (PROP_TEXT.test(text)) tags.push('property'), why.push('generates inputs');
    else if (PROP_PATH.test(path)) tags.push('property'), why.push('in a property-based test folder');
    kinds.set(row.id, { level, tags, why });
  }
  const order: TypeKey[] = ['unit', 'integration', 'e2e', 'regression', 'snapshot', 'property', 'untyped'];
  const counts = order
    .map((key) => ({ key, n: [...kinds.values()].filter((k) => (key === 'untyped' ? !k.level && !k.tags.length : k.level === key || k.tags.includes(key as TestTag))).length }))
    .filter((x) => x.n > 0);

  // ── the proof line ──────────────────────────────────────────────────
  const nameOf = (id: string) => short(r.rows.find((x) => x.id === id)!);
  const pinned = newTests.filter((x) => x.pinned);
  const never = newTests.filter((x) => x.failRun == null);
  let proof: TestTypes['proof'] = null;
  if (newTests.length) {
    const parts: string[] = [];
    if (pinned.length) parts.push(`The fix is pinned by ${pinned.map((x) => nameOf(x.rowId)).join(', ')}: written by the agent, ${pinned.length === 1 ? 'it' : 'they'} failed before the code changed and passed after${pinned.length === 1 && pinned[0].failRun != null && pinned[0].passRun != null ? ` (run ${pinned[0].failRun + 1} → run ${pinned[0].passRun + 1})` : ''}.`);
    if (never.length) parts.push(`${plural(never.length, 'new test')} (${never.map((x) => nameOf(x.rowId)).join(', ')}) never failed, so ${never.length === 1 ? 'it doesn’t' : 'they don’t'} show ${never.length === 1 ? 'it catches' : 'they catch'} the bug.`);
    const other = newTests.length - pinned.length - never.length;
    if (other && !parts.length) parts.push(`${plural(other, 'new test')} failed at first but went green by changing the test, not the code, so nothing pins the fix.`);
    if (!pinned.length && !never.length && !other) parts.push('No test the agent wrote ran.');
    proof = { line: parts.join(' '), tone: pinned.length && !never.length ? 'good' : pinned.length ? 'warn' : 'bad' };
  }

  // ── what these add to "Needs your eyes" ─────────────────────────────
  const eyes: Eye[] = [];
  for (const u of snapshots) for (const id of u.rowIds) eyes.push({ rowId: id, weight: 95, reason: u.how === 'command' ? `Snapshot rewritten by \`${u.detail.split(' (')[0]}\`, then it passed` : `Stored snapshot ${u.detail.split('/').pop()} edited, then it passed` });
  for (const x of never) eyes.push({ rowId: x.rowId, weight: 55, reason: 'New test that never failed: it doesn’t show it catches the bug' });

  return { kinds, counts, newTests, proof, snapshots, eyes };
}

/** "Needs your eyes" from both models: one entry per test, the heaviest reason wins. */
export function mergeEyes(a: Eye[], b: Eye[]): Eye[] {
  const best = new Map<string, Eye>();
  for (const e of [...a, ...b]) if (!best.has(e.rowId) || best.get(e.rowId)!.weight < e.weight) best.set(e.rowId, e);
  return [...best.values()].sort((x, y) => y.weight - x.weight);
}

/** The keys a test counts under, for filtering the grid. */
export const typeKeys = (k: TestKind | undefined): TypeKey[] => (!k ? ['untyped'] : [...(k.level ? [k.level] : []), ...k.tags, ...(!k.level && !k.tags.length ? (['untyped'] as const) : [])]);
