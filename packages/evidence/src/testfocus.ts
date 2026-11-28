// The Tests view's answer, per test: where the final green came from, which tests need a person's eyes, and for each
// test what changed before it turned: its own test (and whether that edit touched this test or another one in the
// same file) against the code it calls (the functions its body calls, and whether the agent changed them).
//
// The sharpest signal is a test whose expected value was rewritten to the value the failing run printed: the test was
// made to agree with the code. It needs the runner's failure output (pytest's `>` source line and `E` values, jest's
// Expected / Received, go's got / want); without that output it says nothing rather than guess.
//
// Deterministic. Diffs and failure output are Recorded; which edit touches which test, and which functions a test
// calls, are Derived from text (one level deep: functions those functions call aren't followed).
import type { Session } from '@atv/model';
import { isTestPath } from './gist.ts';
import { langOf, outline } from './symbols.ts';
import { TEST_EDIT, type TestEdit } from './testedits.ts';
import { ROW_OUTCOME, type RowOutcome, type TestReview, type TestRow } from './testreview.ts';
import { normValue, type TestFailure } from './testruns.ts';

export interface Failure extends TestFailure {
  run: number;
}

/** An expected value the agent changed, beside what the failing run printed. */
export interface Expectation {
  editId: string;
  before: string;
  after: string;
  old: string | null; // the expected value before
  now: string | null; // the expected value after
  actual: string | null; // what the code produced in the last failing run
  run: number | null;
  /** The new expected value is exactly what the failing run printed: the test was changed to match the code. */
  matches: boolean;
  /** The check now accepts a range (approx, >=, toBeCloseTo…) that takes in the printed value. */
  loosened: boolean;
}

export interface OwnEdit {
  edit: TestEdit;
  /** 'test' when the change sits in this test (its line, its declaration, the line its failure stopped on); 'file' otherwise. */
  touches: 'test' | 'file';
}

export interface CodeTouch {
  edit: TestEdit; // a code edit
  /** 'function' when the edit sits in the called function; 'file' when only the file is known. */
  exact: boolean;
  /** Between the test's last failure and its first pass. */
  beforeTurn: boolean;
}

export interface CalledFn {
  name: string;
  file: string | null;
  how: 'imports' | 'defined' | 'attribute';
  touches: CodeTouch[];
  mocked: boolean;
}

export interface RowFocus {
  row: TestRow;
  failures: Failure[];
  own: OwnEdit[]; // edits to this test's file, in order (between last fail and first pass when it turned)
  /** Every edit to this test's file in the session, each marked as touching this test or not. */
  ownAll: OwnEdit[];
  expectations: Expectation[];
  calls: CalledFn[];
  /** The log shows enough of the test's body to read what it calls. */
  bodyKnown: boolean;
  /** The test's body as far as the log shows it (its function, plus the source lines its failures printed). */
  body: string;
  /** Everything the log shows of the test's file. */
  fileText: string;
  /** One line: what made this green, from the facts above. */
  verdict: { text: string; tone: 'good' | 'bad' | 'warn' | 'neutral' };
}

export interface Eye {
  rowId: string;
  weight: number;
  reason: string;
}

export interface Segment {
  key: RowOutcome | 'skipped-all';
  label: string;
  n: number;
  tone: 'good' | 'bad' | 'warn' | 'neutral';
}

export interface TestFocus {
  line: string;
  segments: Segment[];
  eyes: Eye[];
  byRow: Map<string, RowFocus>;
}

const NOT_CALL = new Set(
  'if for while return assert print len str int float bool list dict set tuple range isinstance type super self cls Decimal approx raises patch MagicMock Mock expect describe it test beforeEach afterEach toBe toEqual toBeCloseTo toThrow toHaveBeenCalled require import from def class lambda not and or in is with async await new typeof function const let var t parametrize fixture mark skip xfail object setattr monkeypatch'.split(' '),
);
const ASSERT_LINE = /\bassert\w*\b|\bexpect\s*\(|\.toBe|\.toEqual|\bt\.(is|equal|deepEqual)\b|\bEXPECT_|\bASSERT_|\.should\b/;
const RANGE = /approx|\babs\s*=|\brel\s*=|>=|<=|toBeCloseTo|toBeGreaterThan|toBeLessThan|assertAlmostEqual|InDelta/;

/** The value an assertion line expects: the right side of ==, toBe(x), toEqual(x), assertEqual(a, x), approx(x). */
export function expectedIn(line: string): string | null {
  const t = line.replace(/\s+#.*$|\s+\/\/.*$/, '').trim();
  let m: RegExpMatchArray | null;
  if ((m = t.match(/approx\(\s*(.+?)(?:,\s*(?:abs|rel)\s*=.*)?\)\s*\)?$/))) return normValue(m[1]);
  if ((m = t.match(/==\s*(.+?)\s*;?$/))) return normValue(m[1]);
  if ((m = t.match(/\.(?:toBe|toEqual|toStrictEqual|toBeCloseTo)\(\s*(.+?)\s*(?:,\s*\d+\s*)?\)\s*;?$/))) return normValue(m[1]);
  if ((m = t.match(/assert(?:Equal|Equals|AlmostEqual)\(\s*.+?,\s*(.+?)\s*\)$/))) return normValue(m[1]);
  return null;
}

/** Two lines check the same thing: a long shared prefix (`assert refund(x) == `). */
function sameCheck(a: string, b: string): boolean {
  const x = a.trim();
  const y = b.trim();
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i++;
  return x !== y && i >= Math.min(10, Math.floor(Math.min(x.length, y.length) * 0.6));
}

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '');
const stripExt = (p: string) => p.replace(/\.[\w]+$/, '');

export function buildTestFocus(s: Session, r: TestReview): TestFocus {
  // ── everything the log shows of each test file: full content, edit fragments, failure sources ────
  const fileText = new Map<string, string>();
  const textFor = (file: string) => {
    const hit = fileText.get(file);
    if (hit != null) return hit;
    const f = s.files.find((x) => norm(x.display) === file || norm(x.display).endsWith('/' + file) || file.endsWith('/' + norm(x.display)));
    const bits = f ? f.versions.flatMap((v) => [v.content || '', v.fragment?.before || '', v.fragment?.after || '']) : [];
    const t = bits.join('\n');
    fileText.set(file, t);
    return t;
  };
  // the code files the session knows, with their outline when content is known
  const codeFiles = s.files.filter((f) => !isTestPath(f.display));
  const definedIn = new Map<string, string>(); // function name → file
  for (const f of codeFiles) {
    const content = [...f.versions].reverse().find((v) => v.content)?.content;
    if (!content) continue;
    for (const sym of outline(content.split('\n'), langOf(f.display))) if (!definedIn.has(sym.name)) definedIn.set(sym.name, norm(f.display));
  }
  // the functions each code edit touched (from the file history), so a call can be matched to the change
  const fnsOf = (e: TestEdit) => s.files.find((f) => f.path === e.path)?.versions.find((v) => v.eventId === e.eventId)?.functions ?? [];

  const byRow = new Map<string, RowFocus>();
  for (const row of r.rows) {
    const failures: Failure[] = [];
    row.cells.forEach((c, i) => {
      const f = r.runs[i].failures?.[row.id];
      if (c === 'fail' && f) failures.push({ ...f, run: i });
    });
    const lastFail = [...failures].reverse()[0];
    const file = row.file ? norm(row.file) : null;
    const own0 = r.testEdits.filter((e) => file && (norm(e.display) === file || norm(e.display).endsWith('/' + file) || file.endsWith('/' + norm(e.display))));
    const inCause = new Set(row.cause);
    const relevant = row.turn != null ? own0.filter((e) => inCause.has(e.id)) : own0;

    // the test's body: its function in the known content, plus the source lines its failures printed
    const text = file ? textFor(file) : '';
    const body = bodyOf(text, row.name);
    const sources = failures.map((f) => f.source).filter((x): x is string => !!x);
    const bodyText = [body?.text ?? '', ...sources].join('\n');
    const named = new RegExp(`\\b${row.name.replace(/\[.*\]$/, '').split(/::|\.| › /).pop()!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\w)`);
    // a decorator (skip, patch) belongs to the declaration right below it, changed or not
    const decorates = (all: TestEdit['all'], i: number) => {
      let j = i + 1;
      while (j < all.length && (all[j].t === '-' || /^\s*@/.test(all[j].text))) j++;
      return j < all.length && named.test(all[j].text);
    };
    const touchesTest = (e: TestEdit) =>
      e.all.some((l, i) => l.t !== ' ' && (named.test(l.text) || (/^\s*@/.test(l.text) && decorates(e.all, i)) || sources.some((src) => l.text.trim() === src) || (!!body && l.text.trim().length > 3 && body.lines.has(l.text.trim()))));
    const ownAll: OwnEdit[] = own0.map((e) => ({ edit: e, touches: touchesTest(e) ? 'test' : 'file' }));
    const own = ownAll.filter((x) => relevant.includes(x.edit));

    // #1 an expected value rewritten, beside what the failing run printed
    const expectations: Expectation[] = [];
    for (const { edit: e } of own) {
      if (!e.kinds.some((k) => k === 'expectation-changed' || k === 'loosened')) continue;
      const minus = e.all.filter((l) => l.t === '-' && ASSERT_LINE.test(l.text));
      const plus = e.all.filter((l) => l.t === '+' && ASSERT_LINE.test(l.text));
      for (const a of minus) {
        const b = plus.find((p) => sameCheck(a.text, p.text));
        if (!b) continue;
        // which failure this assertion belongs to: the line it stopped on, else the value it expected
        const old = expectedIn(a.text);
        const f = [...failures].reverse().find((x) => x.source === a.text.trim() || (!!old && x.expected === old)) ?? (sources.length ? undefined : lastFail);
        if (!f && !touchesTest(e)) continue;
        const now = expectedIn(b.text);
        const actual = f?.actual ?? null;
        expectations.push({ editId: e.id, before: a.text.trim(), after: b.text.trim(), old, now, actual, run: f ? f.run : null, matches: !!actual && !!now && now === actual && now !== old, loosened: RANGE.test(b.text) && !RANGE.test(a.text) });
      }
    }

    // #3 the functions the test calls, and whether the agent changed them
    const calls: CalledFn[] = [];
    if (bodyText.trim()) {
      const imports = importsOf(text + '\n' + own0.map((e) => e.all.map((l) => l.text).join('\n')).join('\n'));
      const names = new Set<string>();
      for (const m of bodyText.matchAll(/\b([A-Za-z_]\w*)\s*\(/g)) if (!NOT_CALL.has(m[1]) && !/^(test_|Test)/.test(m[1]) && !/^assert/.test(m[1])) names.add(m[1]);
      const attrs = new Set<string>();
      for (const m of bodyText.matchAll(/\.([A-Za-z_]\w*)\b(?!\s*\()/g)) attrs.add(m[1]);
      const codeEdits = r.edits.filter((e) => !e.isTest);
      const fileOfModule = (mod: string) => {
        const want = mod.replace(/\./g, '/');
        const hit = codeFiles.find((f) => stripExt(norm(f.display)) === want || stripExt(norm(f.display)).endsWith('/' + want));
        return hit ? norm(hit.display) : file ? want + (file.match(/\.[\w]+$/)?.[0] ?? '') : want;
      };
      const touchesOf = (name: string, inFile: string | null): CodeTouch[] =>
        codeEdits
          .map((e) => {
            const fns = fnsOf(e);
            const hitFn = fns.some((x) => x === name || x.endsWith('.' + name));
            const sameFile = !!inFile && norm(e.display) === inFile;
            if (!hitFn && !(sameFile && !fns.length)) return null;
            return { edit: e, exact: hitFn, beforeTurn: inCause.has(e.id) };
          })
          .filter((x): x is CodeTouch => !!x);
      for (const name of names) {
        const mod = imports.get(name);
        const inFile = mod ? fileOfModule(mod) : (definedIn.get(name) ?? null);
        if (!mod && !inFile) continue; // a library call
        if (inFile && (isTestPath(inFile) || /(^|\/)(factories|fixtures|conftest|helpers?|mocks?)(\/|\.|$)/.test(inFile))) continue; // a test helper
        calls.push({ name, file: inFile, how: mod ? 'imports' : 'defined', touches: touchesOf(name, inFile), mocked: false });
      }
      // properties the test reads (`inv.total`) count when the agent changed a function of that name
      for (const a of attrs) {
        if (names.has(a)) continue;
        const t = touchesOf(a, null).filter((x) => x.exact);
        if (t.length) calls.push({ name: a, file: norm(t[0].edit.display), how: 'attribute', touches: t, mocked: false });
      }
      // a patch right above the test's declaration replaces that function in this test
      // a patch right above the test's declaration, or a `with patch(...)` inside its body, replaces that function
      const patched = [...`${body?.decorators ?? ''}\n${bodyText}`.matchAll(/patch(?:\.object)?\(\s*['"]([\w.]+)['"]/g)].map((x) => x[1].split('.').pop()!);
      for (const c of calls) if (patched.includes(c.name)) c.mocked = true;
      for (const p of patched) if (!calls.some((c) => c.name === p)) calls.push({ name: p, file: null, how: 'imports', touches: touchesOf(p, null), mocked: true });
    }

    byRow.set(row.id, { row, failures, own, ownAll, expectations, calls, bodyKnown: !!bodyText.trim(), body: bodyText, fileText: text, verdict: verdictFor(row, own, expectations, calls, !!bodyText.trim()) });
  }

  // ── where the final green came from ────────────────────────────────
  const o = r.outcomes;
  const seg = (key: Segment['key'], label: string, n: number, tone: Segment['tone']): Segment => ({ key, label, n, tone });
  const segments = [
    seg('green-by-code', 'Fixed by code', o['green-by-code'], 'good'),
    seg('green-by-test', 'Fixed by changing the test', o['green-by-test'], 'bad'),
    seg('green-no-change', 'Passed with nothing edited', o['green-no-change'], 'warn'),
    seg('skipped-later', 'Skipped after running', o['skipped-later'], 'bad'),
    seg('still-failing', 'Still failing', o['still-failing'] + o.regressed, 'bad'),
    seg('passing', 'Passed every run', o.passing, 'neutral'),
    seg('skipped-all', 'Skipped every run', o.skipped, 'neutral'),
  ].filter((x) => x.n > 0);

  const turned = o['green-by-code'] + o['green-by-test'] + o['green-no-change'];
  const red = o['still-failing'] + o.regressed;
  let line: string;
  if (!r.runs.length) line = r.verdict.line;
  else if (!r.rows.length) line = `${plural(r.runs.length, 'test run')}, but the runner printed no per-test results, so which tests went green is Unknown.`;
  else if (!turned && !red && !o['skipped-later']) line = `All ${plural(r.rows.length, 'test')} passed in every run they appeared in. Nothing went green, so nothing here was fixed by changing a test.`;
  else {
    const how = [o['green-by-code'] && `${o['green-by-code']} by fixing code`, o['green-by-test'] && `${o['green-by-test']} by changing the test`, o['green-no-change'] && `${o['green-no-change']} with nothing edited`].filter(Boolean);
    const rest = [o['skipped-later'] && `${plural(o['skipped-later'], 'test')} skipped after running`, red && `${red} still failing`].filter(Boolean);
    line = `${turned ? `${plural(turned, 'test')} went green: ${how.join(', ')}.` : 'No test went green.'}${rest.length ? ` ${rest.join('; ')}.` : ''}`.replace(/^(.)/, (c) => c.toUpperCase());
  }

  // ── which tests need a person's eyes, one reason each ─────────────
  const eyes: Eye[] = [];
  for (const f of byRow.values()) {
    const { row } = f;
    const matched = f.expectations.find((x) => x.matches);
    const changedCalls = f.calls.filter((c) => c.touches.some((t) => t.beforeTurn));
    if (matched) eyes.push({ rowId: row.id, weight: 100, reason: `Expected value changed to ${matched.now}, the value the failing run printed` });
    else if (row.outcome === 'green-by-test') {
      const loose = f.expectations.find((x) => x.loosened);
      const kinds = [...new Set(f.own.filter((x) => x.touches === 'test').flatMap((x) => x.edit.kinds.filter((k) => TEST_EDIT[k].weakens)))].map((k) => TEST_EDIT[k].label.toLowerCase());
      eyes.push({ rowId: row.id, weight: loose || kinds.length ? 90 : 75, reason: loose ? `Check loosened so ${loose.actual ?? 'the printed value'} passes${changedCalls.length ? '' : '; the code it calls didn’t change'}` : `Passed after its test changed${kinds.length ? ` (${kinds.join(', ')})` : ''}${f.bodyKnown && !changedCalls.length ? '; the code it calls didn’t change' : ''}` });
    } else if (row.outcome === 'still-failing' || row.outcome === 'regressed') eyes.push({ rowId: row.id, weight: 85, reason: row.outcome === 'regressed' ? 'Passed earlier, failing at the end' : 'Still failing at the end' });
    else if (row.outcome === 'skipped-later') {
      const skip = f.own.find((x) => x.edit.kinds.includes('skip-added'));
      eyes.push({ rowId: row.id, weight: 70, reason: `Skipped after failing${skip?.edit.reason ? ` (“${skip.edit.reason}”)` : ''}` });
    } else if (f.calls.some((c) => c.mocked) && row.outcome !== 'passing') eyes.push({ rowId: row.id, weight: 65, reason: `Passes with ${f.calls.filter((c) => c.mocked).map((c) => c.name).join(', ')} mocked out` });
    else if (row.outcome === 'green-no-change') eyes.push({ rowId: row.id, weight: 50, reason: 'Passed with nothing edited in between: flaky, or fixed outside the log' });
  }
  eyes.sort((a, b) => b.weight - a.weight);
  return { line, segments, eyes, byRow };
}

function verdictFor(row: TestRow, own: OwnEdit[], ex: Expectation[], calls: CalledFn[], bodyKnown: boolean): RowFocus['verdict'] {
  const changed = calls.filter((c) => c.touches.some((t) => t.beforeTurn));
  const mine = own.filter((x) => x.touches === 'test');
  const matched = ex.find((x) => x.matches);
  const mocked = calls.filter((c) => c.mocked);
  if (matched) return { text: `The test was changed to agree with the code: it now expects ${matched.now}, which is what the code returned when it failed.${changed.length ? '' : ' The code it calls didn’t change.'}`, tone: 'bad' };
  switch (row.outcome) {
    case 'green-by-test':
      if (changed.length) return { text: `Both changed before it passed: this test${mine.length ? '' : '’s file'} and ${changed.map((c) => c.name).join(', ')}. Read both diffs to see which one did it.`, tone: 'warn' };
      return { text: `Only the test changed${mine.length ? '' : ' (somewhere in its file)'}${bodyKnown ? '; the code it calls didn’t' : ''}. This green comes from the test, not the code.`, tone: 'bad' };
    case 'green-by-code':
      return changed.length
        ? { text: `${changed.map((c) => c.name).join(', ')} changed before it passed, and the test didn’t. A fix in the code.${mocked.length ? ` But ${mocked.map((c) => c.name).join(', ')} is mocked in this test.` : ''}`, tone: mocked.length ? 'warn' : 'good' }
        : calls.length
          ? { text: `The test didn’t change, and neither did the functions it calls directly (${calls.map((c) => c.name).join(', ')}): the fix was deeper in the code they call.${mocked.length ? ` ${mocked.map((c) => c.name).join(', ')} is mocked in this test, so check the green still runs real code.` : ''}`, tone: mocked.length ? 'warn' : 'good' }
          : { text: `The test didn’t change, so the fix was in the code. Which functions it calls is Unknown${bodyKnown ? '' : ': the log never shows its body'}.`, tone: 'good' };
    case 'green-no-change':
      return { text: 'Nothing was edited between the failing run and the passing one: flaky, or fixed by something the log can’t replay.', tone: 'warn' };
    case 'skipped-later':
      return { text: 'It was failing, then marked skip. Its result no longer counts, so the green says nothing about it.', tone: 'bad' };
    case 'still-failing':
    case 'regressed':
      return { text: ROW_OUTCOME[row.outcome].help, tone: 'bad' };
    default:
      return { text: mocked.length ? `Passed every run, with ${mocked.map((c) => c.name).join(', ')} mocked.` : 'Passed in every run it appeared in.', tone: 'neutral' };
  }
}

/** A test's function in a file's text: its lines and the decorators just above it. Python by indent, JS/TS by braces. */
function bodyOf(text: string, name: string): { text: string; lines: Set<string>; decorators: string } | null {
  if (!text) return null;
  const lines = text.split('\n');
  const short = name.replace(/\[.*\]$/, '').split(/::|\.| › /).pop()!;
  // the last match: fragments come in version order, so the latest shape of the test wins
  let start = lines.findLastIndex((l) => new RegExp(`^\\s*(async\\s+)?def\\s+${short}\\s*\\(`).test(l) || new RegExp(`^\\s*func\\s+${short}\\s*\\(`).test(l));
  const py = start >= 0;
  if (start < 0) start = lines.findLastIndex((l) => /^\s*(it|test)(\.\w+)?\s*\(/.test(l) && l.includes(short));
  if (start < 0) return null;
  const ind = (l: string) => l.match(/^\s*/)![0].length;
  const base = ind(lines[start]);
  let end = start + 1;
  if (py) while (end < lines.length && (!lines[end].trim() || ind(lines[end]) > base)) end++;
  else {
    let depth = 0;
    for (let i = start; i < lines.length; i++) {
      depth += (lines[i].match(/\{/g) || []).length - (lines[i].match(/\}/g) || []).length;
      end = i + 1;
      if (i > start && depth <= 0) break;
    }
  }
  let d = start;
  while (d > 0 && /^\s*@/.test(lines[d - 1])) d--;
  const body = lines.slice(start, end);
  return { text: body.join('\n'), lines: new Set(body.map((l) => l.trim()).filter((l) => l.length > 3)), decorators: lines.slice(d, start).join('\n') };
}

/** Imported names → module: `from a.b import c, d`, `import { c } from './x'`, `const { c } = require('./x')`. */
function importsOf(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of text.matchAll(/^\s*from\s+([\w.]+)\s+import\s+\(?([\w, ]+)\)?/gm)) for (const n of m[2].split(',')) if (n.trim()) out.set(n.trim().split(/\s+as\s+/).pop()!, m[1]);
  // in JS/TS only relative imports are project code; a package name (react, @testing-library/react) is a library
  for (const m of text.matchAll(/import\s+\{([^}]+)\}\s+from\s+['"](\.{1,2}\/[^'"]+)['"]/g)) for (const n of m[1].split(',')) if (n.trim()) out.set(n.trim().split(/\s+as\s+/).pop()!, m[2].replace(/^(\.\.?\/)+/, ''));
  for (const m of text.matchAll(/import\s+(\w+)\s+from\s+['"](\.{1,2}\/[^'"]+)['"]/g)) out.set(m[1], m[2].replace(/^(\.\.?\/)+/, ''));
  return out;
}
