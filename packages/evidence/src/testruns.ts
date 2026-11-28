// Per-test results from a test run's output. Reads what the runner printed: pytest -v, jest / vitest, node --test
// (spec and TAP), go test -v, cargo test, mocha and unittest. When a runner prints only totals, `tests` is empty and
// the caller labels per-test detail Unknown. Never guesses a status the output doesn't print.
export type TestStatus = 'pass' | 'fail' | 'skip';

export interface ParsedRun {
  framework: string | null;
  /** Test id → status, in the order printed. Empty when the output has no per-test lines. */
  tests: Map<string, TestStatus>;
  counts: { passed: number; failed: number; skipped: number; total: number } | null;
}

const PYTEST_STATUS: Record<string, TestStatus> = { PASSED: 'pass', FAILED: 'fail', ERROR: 'fail', SKIPPED: 'skip', XFAIL: 'skip', XPASS: 'pass' };
const MARK_PASS = /^[✓✔√]$/;
const MARK_FAIL = /^[✕×✖]$/;

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/g;

export function parseTestOutput(raw: string, cmd = ''): ParsedRun {
  const text = raw.replace(ANSI, '').replace(/\r/g, '');
  const lines = text.split('\n');
  const tests = new Map<string, TestStatus>();
  const put = (id: string, st: TestStatus) => {
    const k = id.trim();
    // a later line about the same test (pytest's short summary) only ever adds a failure
    if (k && (!tests.has(k) || st === 'fail')) tests.set(k, st);
  };
  let framework: string | null = null;
  const fw = (f: string) => (framework ??= f);
  let file: string | null = null; // jest / vitest file header

  for (const line of lines) {
    let m: RegExpMatchArray | null;
    // pytest -v: "tests/test_cart.py::test_total PASSED   [ 12%]", and the -rA summary "FAILED tests/x.py::t - msg"
    if ((m = line.match(/^(\S+\.py::\S+)\s+(PASSED|FAILED|ERROR|SKIPPED|XFAIL|XPASS)\b/))) {
      fw('pytest');
      put(m[1], PYTEST_STATUS[m[2]]);
      continue;
    }
    if ((m = line.match(/^(PASSED|FAILED|ERROR|SKIPPED|XFAIL|XPASS) (\S+\.py::[^\s]+)/))) {
      fw('pytest');
      put(m[2], PYTEST_STATUS[m[1]]);
      continue;
    }
    // go test -v
    if ((m = line.match(/^\s*--- (PASS|FAIL|SKIP): (\S+)/))) {
      fw('go');
      put(m[2], m[1] === 'PASS' ? 'pass' : m[1] === 'FAIL' ? 'fail' : 'skip');
      continue;
    }
    // cargo test
    if ((m = line.match(/^test (\S+) \.\.\. (ok|FAILED|ignored)\b/))) {
      fw('cargo');
      put(m[1], m[2] === 'ok' ? 'pass' : m[2] === 'FAILED' ? 'fail' : 'skip');
      continue;
    }
    // jest file header
    if ((m = line.match(/^\s*(PASS|FAIL)\s+(\S+\.(?:[cm]?[jt]sx?))\b/))) {
      fw('jest');
      file = m[2];
      continue;
    }
    // TAP (node --test piped, tap, ava): "ok 3 - name # SKIP"; nested subtests are indented
    if ((m = line.match(/^\s*(not ok|ok) \d+ - (.+?)(?:\s+#\s*(SKIP|TODO)\b.*)?$/i))) {
      fw('tap');
      put(m[2], m[3] ? 'skip' : m[1] === 'ok' ? 'pass' : 'fail');
      continue;
    }
    // jest / vitest / node --test spec / mocha: "✓ name (3 ms)", "✕ name", "○ skipped name", "✔ name (0.4ms) # SKIP"
    if ((m = line.match(/^\s*([✓✔√✕×✖○↓﹣])\s+(.+?)\s*$/))) {
      let name = m[2];
      if (/\(\d+ tests?(?: \| \d+ \w+)*\)/.test(name)) continue; // a vitest file summary line
      let st: TestStatus = MARK_PASS.test(m[1]) ? 'pass' : MARK_FAIL.test(m[1]) ? 'fail' : 'skip'; // ○ ↓ ﹣ skip
      if (/#\s*(SKIP|TODO)\b/i.test(name)) st = 'skip';
      name = name
        .replace(/\s*#\s*(SKIP|TODO)\b.*$/i, '')
        .replace(/^skipped\s+/, '')
        .replace(/^todo\s+/, '')
        .replace(/\s*\(\d+(\.\d+)?\s*m?s\)$/, '')
        .replace(/\s+\d+(\.\d+)?\s*m?s$/, '');
      fw(/vitest/.test(cmd) ? 'vitest' : /node\b.*--test|\bnode --test/.test(cmd) ? 'node' : /mocha/.test(cmd) ? 'mocha' : 'jest');
      put(file && !name.includes(file) ? `${file} › ${name}` : name, st);
    }
  }

  return { framework: framework ?? guessFramework(cmd), tests, counts: parseCounts(text) ?? countsOf(tests) };
}

function guessFramework(cmd: string): string | null {
  const m = cmd.match(/\b(pytest|vitest|jest|mocha|cargo test|go test|unittest|node --test|playwright)\b/);
  return m ? m[1].replace(/ test$/, '').replace(/^node --test$/, 'node') : null;
}

function countsOf(tests: Map<string, TestStatus>) {
  if (!tests.size) return null;
  const c = { passed: 0, failed: 0, skipped: 0, total: tests.size };
  for (const st of tests.values()) c[st === 'pass' ? 'passed' : st === 'fail' ? 'failed' : 'skipped']++;
  return c;
}

/** Totals as the runner prints them. The last summary wins (watch mode and retries print several). */
export function parseCounts(text: string): ParsedRun['counts'] {
  const num = (s: string, re: RegExp) => {
    const m = s.match(re);
    return m ? Number(m[1]) : 0;
  };
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    // pytest: "==== 2 failed, 5 passed, 1 skipped in 0.12s ====" or -q's "7 passed in 0.03s"
    if (/\b\d+ (passed|failed|error|errors|skipped|xfailed|xpassed)\b.*\bin [\d.]+s\b/.test(l)) {
      const passed = num(l, /(\d+) passed/) + num(l, /(\d+) xpassed/);
      const failed = num(l, /(\d+) failed/) + num(l, /(\d+) errors?\b/);
      const skipped = num(l, /(\d+) skipped/) + num(l, /(\d+) xfailed/);
      return { passed, failed, skipped, total: passed + failed + skipped };
    }
    // jest: "Tests:       1 failed, 1 skipped, 11 passed, 13 total"
    if (/^Tests:\s+/.test(l)) {
      const passed = num(l, /(\d+) passed/);
      const failed = num(l, /(\d+) failed/);
      const skipped = num(l, /(\d+) skipped/) + num(l, /(\d+) todo/);
      return { passed, failed, skipped, total: num(l, /(\d+) total/) || passed + failed + skipped };
    }
    // vitest: "      Tests  2 failed | 10 passed (12)"
    if (/^\s*Tests\s+\d+/.test(l)) {
      const passed = num(l, /(\d+) passed/);
      const failed = num(l, /(\d+) failed/);
      const skipped = num(l, /(\d+) skipped/) + num(l, /(\d+) todo/);
      return { passed, failed, skipped, total: num(l, /\((\d+)\)/) || passed + failed + skipped };
    }
    // cargo: "test result: ok. 5 passed; 0 failed; 1 ignored; …" (one per crate: add them up)
    if (/^test result: /.test(l)) {
      const all = lines.filter((x) => /^test result: /.test(x));
      const c = { passed: 0, failed: 0, skipped: 0, total: 0 };
      for (const x of all) {
        c.passed += num(x, /(\d+) passed/);
        c.failed += num(x, /(\d+) failed/);
        c.skipped += num(x, /(\d+) ignored/);
      }
      c.total = c.passed + c.failed + c.skipped;
      return c;
    }
    // node --test: "# pass 5" / "ℹ pass 5"
    if (/^[#ℹ] tests \d+/.test(l)) {
      const block = lines.slice(i, i + 8).join('\n');
      const passed = num(block, /^[#ℹ] pass (\d+)/m);
      const failed = num(block, /^[#ℹ] fail (\d+)/m) + num(block, /^[#ℹ] cancelled (\d+)/m);
      const skipped = num(block, /^[#ℹ] skipped (\d+)/m) + num(block, /^[#ℹ] todo (\d+)/m);
      return { passed, failed, skipped, total: num(l, /tests (\d+)/) || passed + failed + skipped };
    }
    // mocha: "  12 passing (30ms)" then "  1 failing", "  2 pending"
    if (/^\s*\d+ passing\b/.test(l)) {
      const block = lines.slice(i, i + 4).join('\n');
      const passed = num(l, /(\d+) passing/);
      const failed = num(block, /(\d+) failing/);
      const skipped = num(block, /(\d+) pending/);
      return { passed, failed, skipped, total: passed + failed + skipped };
    }
    // unittest: "Ran 7 tests in 0.002s" followed by "OK" or "FAILED (failures=1, errors=1, skipped=2)"
    if (/^Ran \d+ tests? in /.test(l)) {
      const total = num(l, /Ran (\d+)/);
      const tail = lines.slice(i + 1, i + 4).join('\n');
      const failed = num(tail, /failures=(\d+)/) + num(tail, /errors=(\d+)/);
      const skipped = num(tail, /skipped=(\d+)/) + num(tail, /expected failures=(\d+)/);
      return { passed: total - failed - skipped, failed, skipped, total };
    }
  }
  return null;
}

/** What a runner printed about one failing test: the source line it stopped on, the message, and the two values. */
export interface TestFailure {
  /** The test's name as the failure header prints it (pytest `test_x` or `Class.test_x`, jest `suite › name`, go `TestX`). */
  name: string;
  /** The test id from a summary line, when printed (`tests/x.py::test_y`). */
  id: string | null;
  /** The failing source line pytest marks with `>`, trimmed. */
  source: string | null;
  /** The error lines (pytest `E`, jest/go message), joined and trimmed. */
  message: string;
  /** The value the code produced and the value the test expected, when the message names both. */
  actual: string | null;
  expected: string | null;
}

/** Unwrap a printed value to compare it with a literal in the test: Decimal('26.87') → 26.87, "a" → a. */
export function normValue(v: string): string {
  let s = v.trim().replace(/[,;]$/, '').trim();
  for (let i = 0; i < 3; i++) {
    const m = s.match(/^(?:Decimal|float|int|str|Number|BigInt|new Decimal)\s*\(\s*(.+)\s*\)$/);
    if (!m) break;
    s = m[1].trim();
  }
  return s.replace(/^(['"`])(.*)\1$/, '$2').trim();
}

/** The actual and expected values a failure message names, for the common runners' wording. */
function valuesOf(msg: string): { actual: string | null; expected: string | null } {
  let m: RegExpMatchArray | null;
  // pytest rewrites `assert actual == expected` into "assert 26.87 == 26.88"
  if ((m = msg.match(/assert (.+?) == (.+?)(?:\n|$)/))) return { actual: normValue(m[1]), expected: normValue(m[2]) };
  if ((m = msg.match(/Expected:?\s+(.+)\n\s*Received:?\s+(.+)/))) return { actual: normValue(m[2]), expected: normValue(m[1]) };
  if ((m = msg.match(/\bgot:?\s+(.+?),?\s+want:?\s+(.+?)(?:\n|$)/i))) return { actual: normValue(m[1]), expected: normValue(m[2]) };
  if ((m = msg.match(/AssertionError: (.+?) != (.+?)(?:\n|$)/))) return { actual: normValue(m[1]), expected: normValue(m[2]) };
  return { actual: null, expected: null };
}

/**
 * Failure detail per test, from the sections runners print after the results: pytest's `___ test_x ___` blocks and
 * its `FAILED id - message` summary, jest/vitest's `● suite › name` blocks, and go's indented lines under `--- FAIL`.
 */
export function parseFailures(raw: string): TestFailure[] {
  const lines = raw.replace(ANSI, '').replace(/\r/g, '').split('\n');
  const out: TestFailure[] = [];
  const push = (name: string, id: string | null, body: string[]) => {
    const src = body.find((l) => /^>\s/.test(l));
    const err = body.filter((l) => /^E\s/.test(l)).map((l) => l.replace(/^E\s+/, ''));
    const message = (err.length ? err : body.filter((l) => l.trim() && !/^>\s/.test(l)).slice(-4)).join('\n').trim();
    out.push({ name: name.trim(), id, source: src ? src.replace(/^>\s+/, '').trim() : null, message, ...valuesOf(message) });
  };
  for (let i = 0; i < lines.length; i++) {
    let m: RegExpMatchArray | null;
    if ((m = lines[i].match(/^_{3,} (.+?) _{3,}$/))) {
      const body: string[] = [];
      let j = i + 1;
      for (; j < lines.length && !/^_{3,} .+ _{3,}$/.test(lines[j]) && !/^={3,}/.test(lines[j]); j++) body.push(lines[j]);
      push(m[1], null, body);
      i = j - 1;
    } else if ((m = lines[i].match(/^\s*● (.+)$/))) {
      const body: string[] = [];
      let j = i + 1;
      for (; j < lines.length && !/^\s*● /.test(lines[j]) && !/^(Test Suites|Tests):/.test(lines[j]); j++) body.push(lines[j].trim());
      push(m[1], null, body);
      i = j - 1;
    } else if ((m = lines[i].match(/^\s*--- FAIL: (\S+)/))) {
      const body: string[] = [];
      for (let j = i + 1; j < lines.length && /^\s{4,}\S/.test(lines[j]); j++) body.push(lines[j].trim());
      push(m[1], null, body);
    }
  }
  // pytest's short summary names the full id: attach it, or add the test when no block was printed
  for (const l of lines) {
    const m = l.match(/^FAILED (\S+::(\S+?))(?: - (.+))?$/);
    if (!m) continue;
    const name = m[2].replace(/^.*::/, '');
    const hit = out.find((f) => f.name === name || f.name.endsWith('.' + name));
    if (hit) hit.id = m[1];
    else if (m[3]) out.push({ name, id: m[1], source: null, message: m[3], ...valuesOf(m[3]) });
  }
  return out;
}
