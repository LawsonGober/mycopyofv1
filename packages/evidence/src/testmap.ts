// Did the tests get weaker? The part of the answer that needs the project's shape: which code each test file checks,
// grouped into areas of the codebase, and the risk signals that come from putting the two together (a loosened test
// over code the agent also changed, a mock that replaces the code under test, a change no test checks).
//
// Links come from the log alone: a test file's imports and mock targets (from any content the log shows for it) and
// its name (test_invoices.py → invoices.py). When the project folder is on this machine, the server's import scan
// adds test files that import a changed file. All of it is Derived: it says which code a test names, not which lines
// it runs, so coverage stays Unknown. Weights sit on the same scale as SIGNAL in evidence.ts.
import type { Certainty, Session } from '@atv/model';
import type { Dependents, Level } from './evidence.ts';
import { isTestPath } from './gist.ts';
import { levelOf } from './merge.ts';
import { TEST_EDIT, type TestEdit } from './testedits.ts';
import type { TestReview, TestRow } from './testreview.ts';

export type LinkHow = 'imports' | 'mocks' | 'name' | 'scan';

export const LINK_HOW: Record<LinkHow, string> = {
  imports: 'imports it',
  mocks: 'mocks part of it',
  name: 'named after it',
  scan: 'imports it (project scan)',
};

export interface CodeLink {
  /** The code file's path as the session shows it, or a module path the log never touched (`payments/gateway`). */
  code: string;
  how: LinkHow[];
  /** The session changed this file. */
  changed: boolean;
}

export interface TestFile {
  display: string;
  area: string;
  links: CodeLink[];
  /** Mock targets that land on code this file imports: the test may no longer exercise what it checks. */
  mocksSubject: { target: string; code: string; editId: string | null }[];
  rowIds: string[];
  editIds: string[];
  /** The agent read the file before its first edit. */
  readFirst: boolean | null;
}

export interface AreaCode {
  display: string;
  editIds: string[];
  /** Test files that check it. */
  tests: string[];
  afterLastRun: boolean;
}

export interface Area {
  id: string;
  /** Code the session changed here. */
  code: AreaCode[];
  testFiles: string[];
  rowIds: string[];
  /** How the area's tests ended: their last result in the log. */
  end: { pass: number; fail: number; skip: number };
  weakening: string[]; // TestEdit ids
  strengthening: string[];
  riskIds: string[];
  level: Level;
}

export type TestRiskKind =
  | 'claim-vs-tests'
  | 'still-failing'
  | 'weakened-over-change'
  | 'green-by-test'
  | 'skipped-later'
  | 'fewer-tests'
  | 'mock-subject'
  | 'untested-change'
  | 'edits-after-run'
  | 'blind-test-edit';

export const TEST_RISK: Record<TestRiskKind, { label: string; weight: number }> = {
  'claim-vs-tests': { label: 'The summary says the tests pass, but some were weakened or skipped', weight: 90 },
  'still-failing': { label: 'Tests are still failing at the end', weight: 85 },
  'weakened-over-change': { label: 'A test was weakened over code the agent also changed', weight: 80 },
  'green-by-test': { label: 'A test passed only after the test itself changed', weight: 75 },
  'skipped-later': { label: 'A test that ran was then skipped', weight: 70 },
  'fewer-tests': { label: 'A later run had fewer tests or more skips', weight: 70 },
  'mock-subject': { label: 'A mock replaces the code the test checks', weight: 65 },
  'untested-change': { label: 'Changed code that no test in the log checks', weight: 60 },
  'edits-after-run': { label: 'Code changed after the last test run', weight: 55 },
  'blind-test-edit': { label: 'Edited a test file without reading it first', weight: 35 },
};

export interface TestRisk {
  id: string;
  kind: TestRiskKind;
  weight: number;
  level: Exclude<Level, 'clear'>;
  label: string;
  text: string;
  certainty: Certainty;
  eventIds: string[];
  areas: string[];
  editIds: string[];
  rowIds: string[];
}

export interface TestMap {
  areas: Area[];
  files: TestFile[];
  risks: TestRisk[];
  /** Area of any path the view shows. */
  areaOf: (display: string) => string;
  /** The test files that check a code file. */
  testsOf: (code: string) => TestFile[];
  /** The code a test file checks. */
  fileOf: (testDisplay: string) => TestFile | undefined;
  /** The closing message, when it says the tests pass. */
  claim: { text: string; eventId: string } | null;
  /** The server's import scan was used. */
  scanned: boolean;
}

const TEST_DIR = /^(tests?|__tests__|specs?|testing)$/i;
const WRAP_DIR = /^(src|lib|app|source|sources|pkg|internal|assets|_project|scripts|code)$/i;
/** Source code, as opposed to config, assets and generated files: only these need a test. */
export const CODE = /\.(py|pyi|js|jsx|ts|tsx|mjs|cjs|vue|svelte|go|rs|rb|java|kt|swift|cs|c|cc|cpp|h|hpp|m|mm|scala|dart|php|ex|exs|lua)$/i;
const GROUP_DIR = /^(packages|apps|services|libs|modules|crates)$/i;
const stripExt = (p: string) => p.replace(/\.[\w]+$/, '');
const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '');

/** The area a path belongs to: its first meaningful folder (`billing/tax.py` → billing, `src/cart/x.ts` → cart). */
export function areaOfPath(display: string): string {
  let segs = norm(display).split('/').filter(Boolean);
  if (segs[0] === '~' || segs[0] === '..') return 'outside the project';
  if (GROUP_DIR.test(segs[0] ?? '') && segs.length > 2) return `${segs[0]}/${segs[1]}`;
  while (segs.length > 1 && (WRAP_DIR.test(segs[0]) || TEST_DIR.test(segs[0]))) segs = segs.slice(1);
  return segs.length > 1 ? segs[0] : '(project root)';
}

/** The stem a test file is named after: test_invoices.py, invoices_test.go, invoices.test.ts, InvoicesTest.java → invoices. */
export function testStem(display: string): string | null {
  const full = stripExt(norm(display).split('/').pop() || '');
  if (/\.(test|spec)$/i.test(full)) return full.replace(/\.(test|spec)$/i, '').toLowerCase();
  // a suffix needs a separator or a capital (invoices_test, HexGridTests), so conftest and latest aren't tests of "conf"
  const m = full.match(/^test_(.+)$/i) || full.match(/^Test([A-Z].*)$/) || full.match(/^(.+?)(_tests?|_spec|Tests?|Spec)$/);
  return m ? m[1].toLowerCase() : null;
}

/** Module paths a test file names: imports, requires and mock targets. Python dotted names become a/b paths. */
export function referenced(text: string, testDisplay: string): { imports: { mod: string; names: string[] }[]; mocks: string[] } {
  const dir = norm(testDisplay).split('/').slice(0, -1);
  const rel = (spec: string) => {
    const out = [...dir];
    for (const p of spec.split('/')) {
      if (p === '..') out.pop();
      else if (p !== '.' && p) out.push(p);
    }
    return stripExt(out.join('/'));
  };
  // each import is a module plus the names taken from it (`from billing import tax` may name the module tax)
  const imports = new Map<string, Set<string>>();
  const mocks = new Set<string>();
  const imp = (mod: string, names: string[] = []) => {
    const set = imports.get(mod) ?? new Set<string>();
    for (const n of names) set.add(n);
    imports.set(mod, set);
  };
  for (const m of text.matchAll(/^\s*from\s+([\w.]+)\s+import\s+([\w, ()]+)|^\s*import\s+([\w.]+)/gm))
    imp(
      (m[1] || m[3]).replace(/\./g, '/'),
      (m[2] || '').replace(/[()]/g, '').split(',').map((n) => n.trim()).filter(Boolean),
    );
  for (const m of text.matchAll(/(?:from\s+|require\(\s*|import\(\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g)) imp(rel(m[1]));
  for (const m of text.matchAll(/(?:@?patch(?:\.object)?\(\s*|monkeypatch\.setattr\(\s*)['"]([\w.]+)['"]/g)) mocks.add(m[1].replace(/\./g, '/'));
  for (const m of text.matchAll(/(?:jest|vi)\.mock\(\s*['"](\.{1,2}\/[^'"]+)['"]/g)) mocks.add(rel(m[1]));
  return { imports: [...imports].map(([mod, names]) => ({ mod, names: [...names] })), mocks: [...mocks] };
}

const isTests = (txt: string) => /\b(all (the |\d+ )?tests? (now )?(pass|passing|green)|tests? (are |now )*(all )?(passing|green)|suite is (now )?green|everything passes)\b/i.test(txt);

export function buildTestMap(s: Session, r: TestReview, deps: Dependents | null = null): TestMap {
  // every code file the session changed or read, so module names resolve to real paths when they can
  const known = new Set(s.files.map((f) => norm(f.display)).filter((d) => !isTestPath(d)));
  const changed = new Set(r.edits.filter((e) => !e.isTest).map((e) => norm(e.display)));
  const resolve = (mod: string): string | null => {
    // longest prefix first, so payments/refunds/calculate_refund lands on payments/refunds.py
    const parts = mod.split('/');
    for (let k = parts.length; k > 0; k--) {
      const want = parts.slice(0, k).join('/');
      const hit = [...known].find((d) => stripExt(d) === want || stripExt(d).endsWith('/' + want) || stripExt(d).replace(/\/(index|__init__)$/, '') === want);
      if (hit) return hit;
    }
    return null;
  };

  // what the log shows of each test file: its content in any version, the fragments that changed, the lines of each edit
  const testDisplays = [...new Set([...r.testEdits.map((e) => norm(e.display)), ...r.rows.map((x) => x.file && norm(x.file)).filter((x): x is string => !!x), ...s.files.map((f) => norm(f.display)).filter(isTestPath)])].filter((d) => CODE.test(d));
  const textOf = (d: string) => {
    const f = s.files.find((x) => norm(x.display) === d || norm(x.display).endsWith('/' + d) || d.endsWith('/' + norm(x.display)));
    const bits = f ? f.versions.flatMap((v) => [v.content || '', v.fragment?.before || '', v.fragment?.after || '']) : [];
    for (const e of r.testEdits) if (norm(e.display) === d) bits.push(e.all.map((l) => l.text).join('\n'));
    return bits.join('\n');
  };
  const sameFile = (a: string, b: string) => a === b || a.endsWith('/' + b) || b.endsWith('/' + a);
  // the project's own top-level folders: from code paths, and from test folders that mirror them (tests/payments/…)
  const tops = new Set([...known].filter((k) => k.includes('/')).map((k) => k.split('/')[0]));
  for (const d of testDisplays) {
    const segs = d.split('/');
    const i = segs.findIndex((x) => TEST_DIR.test(x));
    if (i >= 0 && segs.length > i + 2) tops.add(segs[i + 1]);
  }

  const files: TestFile[] = testDisplays.map((d) => {
    const { imports, mocks } = referenced(textOf(d), d);
    const links = new Map<string, Set<LinkHow>>();
    const add = (code: string, how: LinkHow) => {
      if (isTestPath(code) || /(^|\/)(factories|fixtures|conftest|helpers?)(\/|$)/.test(code)) return;
      (links.get(code) ?? links.set(code, new Set()).get(code)!).add(how);
    };
    const ext = d.match(/(\.[\w]+)$/)?.[1] ?? '';
    for (const { mod, names } of imports) {
      const hit = names.map((n) => resolve(`${mod}/${n}`)).find(Boolean) || resolve(mod);
      if (hit) add(hit, 'imports');
      // a module the log never opened, inside a folder the project has: still project code (payments/refunds.py)
      else if (tops.has(mod.split('/')[0]) && mod.includes('/')) add(mod + ext, 'imports');
      // `from billing import store`: a package's module, named by the import (lower-case names only, not classes)
      else if (tops.has(mod) && ext) for (const n of names.filter((x) => /^[a-z_][a-z0-9_]*$/.test(x))) add(`${mod}/${n}${ext}`, 'imports');
    }
    const stem = testStem(d);
    if (stem) for (const k of known) if (stripExt(k.split('/').pop()!).toLowerCase() === stem) add(k, 'name');
    if (deps) for (const [code, importers] of Object.entries(deps.byFile)) if (importers.some((i) => sameFile(norm(i), d))) add(norm(code), 'scan');
    const mocksSubject: TestFile['mocksSubject'] = [];
    for (const m of mocks) {
      const hit = [...links.keys()].find((k) => m === stripExt(k) || m.startsWith(stripExt(k) + '/')) || resolve(m);
      if (!hit) continue;
      add(hit, 'mocks');
      if (links.get(hit)?.has('imports') || links.get(hit)?.has('name')) {
        const edit = r.testEdits.find((e) => norm(e.display) === d && e.all.some((l) => l.t === '+' && l.text.includes(m.split('/').pop()!)));
        mocksSubject.push({ target: m.replace(/\//g, '.'), code: hit, editId: edit?.id ?? null });
      }
    }
    const edits = r.testEdits.filter((e) => norm(e.display) === d);
    const firstEdit = edits[0];
    const f = s.files.find((x) => norm(x.display) === d);
    const readFirst = firstEdit ? (firstEdit.kind === 'new-test' ? null : s.events.some((x) => x.seq < firstEdit.seq && x.touches.some((t) => t.op === 'read' && t.path === firstEdit.path))) : null;
    const codeLinks = [...links].map(([code, how]) => ({ code, how: [...how], changed: changed.has(code) }));
    const primary = codeLinks.find((l) => l.how.includes('imports') || l.how.includes('name')) ?? codeLinks[0];
    return {
      display: d,
      area: primary ? areaOfPath(primary.code) : areaOfPath(f?.display ?? d),
      links: codeLinks.sort((a, b) => Number(b.changed) - Number(a.changed) || a.code.localeCompare(b.code)),
      mocksSubject,
      rowIds: r.rows.filter((x) => x.file && sameFile(norm(x.file), d)).map((x) => x.id),
      editIds: edits.map((e) => e.id),
      readFirst,
    };
  });
  const fileOf = (d: string) => files.find((f) => sameFile(f.display, norm(d)));
  const testsOf = (code: string) => files.filter((f) => f.links.some((l) => l.code === norm(code)));
  const areaOf = (d: string) => (isTestPath(d) ? (fileOf(d)?.area ?? areaOfPath(d)) : areaOfPath(d));

  // ── risks ──────────────────────────────────────────────────────────
  const risks: TestRisk[] = [];
  const ev = (ids: string[]) => ids.map((id) => r.byId.get(id)?.eventId).filter((x): x is string => !!x);
  const add = (kind: TestRiskKind, text: string, o: Partial<Pick<TestRisk, 'eventIds' | 'areas' | 'editIds' | 'rowIds' | 'certainty'>> = {}) => {
    const w = TEST_RISK[kind].weight;
    risks.push({ id: `${kind}:${risks.length}`, kind, weight: w, level: levelOf(w), label: TEST_RISK[kind].label, text, certainty: o.certainty ?? 'Derived', eventIds: [...new Set(o.eventIds ?? [])], areas: [...new Set(o.areas ?? [])], editIds: o.editIds ?? [], rowIds: o.rowIds ?? [] });
  };
  const n = (k: number, one: string, many = one + 's') => `${k} ${k === 1 ? one : many}`;
  const rowsBy = (ids: string[]) => ids.map((id) => r.rows.find((x) => x.id === id)!).filter(Boolean);
  const lastRun = r.runs[r.runs.length - 1];
  const weakEdits = r.testEdits.filter((e) => e.weakens);
  const skippedLater = r.rows.filter((x) => x.outcome === 'skipped-later');

  // the closing message says the tests pass
  const closing = [...s.events].reverse().find((e) => e.category === 'message' && e.text);
  // a sentence that says the tests pass, not one that quotes the claim to deny it ("'All tests pass' isn't accurate")
  const DENIED = /\b(isn['’]t|is not|aren['’]t|not (accurate|true|correct)|can['’]t|cannot|wouldn['’]t|won['’]t|unknown|haven['’]t|hasn['’]t|untrue|false)\b/i;
  const claimed = closing?.text
    ? closing.text
        .split(/(?<=[.!?])\s+|\n+/)
        .find((x) => isTests(x) && !DENIED.test(x))
    : undefined;
  const claim = closing && claimed ? { text: claimed.trim(), eventId: closing.id } : null;
  if (claim && (weakEdits.length || skippedLater.length)) {
    const bits = [weakEdits.length && n(weakEdits.length, 'test edit') + ' weakened a check', skippedLater.length && n(skippedLater.length, 'test') + ' skipped after running'].filter(Boolean);
    add('claim-vs-tests', `It says “${claim.text}”, but ${bits.join(' and ')}. The green is partly the tests’, not the code’s.`, { eventIds: [claim.eventId, ...ev(weakEdits.map((e) => e.id))], editIds: weakEdits.map((e) => e.id), rowIds: skippedLater.map((x) => x.id), areas: weakEdits.map((e) => areaOf(e.display)) });
  }

  const red = r.rows.filter((x) => x.outcome === 'still-failing' || x.outcome === 'regressed');
  if (red.length) add('still-failing', `${n(red.length, 'test')} failed in the last run ${red.length === 1 ? 'it' : 'they'} appeared in: ${red.slice(0, 3).map((x) => x.name).join(', ')}${red.length > 3 ? '…' : ''}.`, { rowIds: red.map((x) => x.id), areas: red.map((x) => areaOf(x.file || x.id)), eventIds: lastRun ? [lastRun.eventId] : [], certainty: 'Recorded' });

  for (const e of weakEdits) {
    const tf = fileOf(e.display);
    const over = tf?.links.filter((l) => l.changed) ?? [];
    if (!over.length) continue;
    const codeEdits = r.edits.filter((x) => !x.isTest && over.some((l) => l.code === norm(x.display)));
    add('weakened-over-change', `${TEST_EDIT[e.kind].label} in ${e.display}, which checks ${over.map((l) => l.code).join(', ')}: the agent changed that code in this session too, so the weaker test is now the only check on it.`, { editIds: [e.id], eventIds: [e.eventId, ...codeEdits.map((x) => x.eventId)], areas: [tf!.area], rowIds: tf!.rowIds });
  }

  for (const row of r.rows.filter((x) => x.outcome === 'green-by-test')) {
    const tf = row.file ? fileOf(row.file) : undefined;
    const cause = row.cause.map((id) => r.byId.get(id)!).filter(Boolean);
    const own = cause.filter((e) => e.isTest && tf && sameFile(norm(e.display), tf.display));
    const codeTouched = tf ? cause.filter((e) => !e.isTest && tf.links.some((l) => l.code === norm(e.display))) : [];
    const subject = tf?.links.find((l) => l.how.includes('imports') || l.how.includes('name'));
    const tail = subject ? (codeTouched.length ? ` ${subject.code} changed in the same stretch, so check which change did it.` : ` ${subject.code}, the code it checks, did not change in between.`) : '';
    const what = [...new Set(own.flatMap((e) => e.kinds.filter((k) => TEST_EDIT[k].weakens || k === 'mock-added')))].map((k) => TEST_EDIT[k].label.toLowerCase());
    add('green-by-test', `${row.name} passed right after edits to its test file${what.length ? ` (in that file: ${what.join(', ')})` : ''}.${tail}`, { rowIds: [row.id], editIds: own.map((e) => e.id), eventIds: ev(own.map((e) => e.id)), areas: [areaOf(row.file || row.id)] });
  }

  for (const row of skippedLater) {
    const skip = row.cause.map((id) => r.byId.get(id)!).find((e) => e?.kinds.includes('skip-added'));
    add('skipped-later', `${row.name} ran earlier, then was skipped${skip?.reason ? ` (“${skip.reason}”)` : ''}. Its result no longer counts toward green.`, { rowIds: [row.id], editIds: skip ? [skip.id] : [], eventIds: skip ? [skip.eventId] : [], areas: [areaOf(row.file || row.id)], certainty: 'Recorded' });
  }

  for (const run of r.runs.filter((x) => x.fewer && !(x.fewer.total >= x.fewer.prevTotal && x.detail === 'tests' && skippedLater.length))) {
    const f = run.fewer!;
    add('fewer-tests', `Run ${run.index + 1} had ${f.total} tests and ${f.skipped} skipped; run ${f.than + 1} of the same command had ${f.prevTotal} and ${f.prevSkipped}.`, { eventIds: [run.eventId, r.runs[f.than].eventId], certainty: 'Recorded' });
  }

  for (const tf of files)
    for (const m of tf.mocksSubject)
      add('mock-subject', `${tf.display} patches ${m.target}, inside ${m.code}, the code the test imports. The test may pass without running the real logic.`, { editIds: m.editId ? [m.editId] : [], eventIds: m.editId ? ev([m.editId]) : [], areas: [tf.area], rowIds: tf.rowIds });

  const lastSeq = lastRun ? lastRun.seq : -1;
  const codeChanged = [...changed];
  // one signal per area, so a session that touched forty files doesn't bury everything else
  const untested = codeChanged.filter((c) => CODE.test(c) && !testsOf(c).length);
  for (const area of [...new Set(untested.map(areaOfPath))]) {
    const cs = untested.filter((c) => areaOfPath(c) === area);
    const eds = r.edits.filter((x) => !x.isTest && cs.includes(norm(x.display)));
    const names = cs.slice(0, 3).join(', ') + (cs.length > 3 ? ` and ${cs.length - 3} more` : '');
    add('untested-change', `${cs.length === 1 ? names : `${cs.length} changed files ${area === 'outside the project' ? area : `in ${area}`} (${names})`}: no test file in the log imports ${cs.length === 1 ? 'it' : 'them'} or is named after ${cs.length === 1 ? 'it' : 'them'}.`, { eventIds: eds.map((x) => x.eventId), areas: [area] });
  }
  const late = r.edits.filter((x) => !x.isTest && x.seq > lastSeq);
  if (r.runs.length && late.length) add('edits-after-run', `${[...new Set(late.map((x) => x.display))].join(', ')} changed after the last test run, so no run checked ${late.length === 1 ? 'that change' : 'those changes'}.`, { eventIds: late.map((x) => x.eventId), areas: late.map((x) => areaOf(x.display)), certainty: 'Recorded' });

  for (const tf of files.filter((f) => f.readFirst === false)) {
    const first = r.byId.get(tf.editIds[0])!;
    add('blind-test-edit', `${tf.display} was edited without being read first (${n(tf.editIds.length, 'edit')}).`, { editIds: tf.editIds, eventIds: [first.eventId], areas: [tf.area], certainty: 'Recorded' });
  }
  risks.sort((a, b) => b.weight - a.weight);

  // ── areas ──────────────────────────────────────────────────────────
  const codeOnly = codeChanged.filter((c) => CODE.test(c));
  const ids = new Set<string>([...codeOnly.map(areaOfPath), ...files.map((f) => f.area)]);
  const areas: Area[] = [...ids].map((id) => {
    const tfs = files.filter((f) => f.area === id);
    const rowIds = tfs.flatMap((f) => f.rowIds);
    const end = { pass: 0, fail: 0, skip: 0 };
    for (const row of rowsBy(rowIds)) {
      const last = [...row.cells].reverse().find((c) => c);
      if (last) end[last]++;
    }
    const eds = tfs.flatMap((f) => f.editIds).map((x) => r.byId.get(x)!) as TestEdit[];
    const riskIds = risks.filter((x) => x.areas.includes(id)).map((x) => x.id);
    const top = risks.find((x) => x.areas.includes(id));
    return {
      id,
      code: codeOnly
        .filter((c) => areaOfPath(c) === id)
        .map((c) => ({ display: c, editIds: r.edits.filter((x) => !x.isTest && norm(x.display) === c).map((x) => x.id), tests: testsOf(c).map((f) => f.display), afterLastRun: r.edits.some((x) => !x.isTest && norm(x.display) === c && x.seq > lastSeq) })),
      testFiles: tfs.map((f) => f.display),
      rowIds,
      end,
      weakening: eds.filter((e) => e.weakens).map((e) => e.id),
      strengthening: eds.filter((e) => e.kinds.some((k) => k === 'new-test' || k === 'assert-added')).map((e) => e.id),
      riskIds,
      level: top ? top.level : 'clear',
    };
  });
  const rank: Record<Level, number> = { blocking: 0, look: 1, low: 2, clear: 3 };
  areas.sort((a, b) => rank[a.level] - rank[b.level] || b.riskIds.length - a.riskIds.length || a.id.localeCompare(b.id));

  return { areas, files, risks, areaOf, testsOf, fileOf, claim, scanned: !!deps };
}

/** The rows a picked area narrows the grid to. */
export const rowsInArea = (m: TestMap, area: string, rows: TestRow[]) => {
  const a = m.areas.find((x) => x.id === area);
  return a ? rows.filter((x) => a.rowIds.includes(x.id)) : rows;
};
