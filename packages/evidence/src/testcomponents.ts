// Where the test risk sits in the project (sponsor meeting: "a component diagram showing which parts of the project a
// failing test impacts, to help prioritize fixes"). One entry per code file the session changed or a test reaches,
// nested by folder in the view's treemap, each with the tests that reach it and one status from the worst of them:
//   failing  a test that reaches it is failing at the end;
//   weaker   a test that reaches it was rewritten to match, weakened, skipped or mocked out;
//   untested it changed, and no test in the log reaches it;
//   pinned   it changed, and a new test failed before the fix and passed after;
//   covered  it changed, and every test that reaches it is intact and passing;
//   unchanged tests reach it, but it didn't change in this session.
// A test reaches a file when its body calls a function in it, or its file imports, mocks or is named after it (and,
// when the project folder is on this machine, imports it by the server's scan). All Derived; coverage stays Unknown.
import type { Session } from '@atv/model';
import { isTestPath } from './gist.ts';
import type { TestFocus } from './testfocus.ts';
import type { TestMap } from './testmap.ts';
import type { TestReview } from './testreview.ts';
import type { TestVerdict } from './testverdict.ts';

export type ComponentStatus = 'failing' | 'weaker' | 'untested' | 'pinned' | 'covered' | 'unchanged';

export const COMPONENT_STATUS: Record<ComponentStatus, { label: string; tone: 'bad' | 'warn' | 'good' | 'neutral'; help: string }> = {
  failing: { label: 'Failing', tone: 'bad', help: 'A test that reaches this file is failing at the end.' },
  weaker: { label: 'Weaker test', tone: 'bad', help: 'A test that reaches this file was rewritten to match, weakened, skipped or mocked out: it no longer proves this code works.' },
  untested: { label: 'No test', tone: 'warn', help: 'This file changed, and no test in the log reaches it.' },
  pinned: { label: 'Pinned', tone: 'good', help: 'This file changed, and a new test failed before the fix and passed after.' },
  covered: { label: 'Covered', tone: 'good', help: 'This file changed, and every test that reaches it is intact and passing.' },
  unchanged: { label: 'Not changed', tone: 'neutral', help: 'Tests reach this file, but it didn’t change in this session.' },
};

/** Worst first: the order a file's status is picked in, and the order the legend lists them. */
export const COMPONENT_ORDER: ComponentStatus[] = ['failing', 'weaker', 'untested', 'pinned', 'covered', 'unchanged'];

export interface ComponentFile {
  path: string; // display path
  changed: boolean;
  added: number;
  removed: number;
  /** Row ids of the tests that reach it. */
  tests: string[];
  status: ComponentStatus;
  /** The test that set the status, when one did. */
  because: string | null;
}

const CODE = /\.(py|pyi|js|jsx|ts|tsx|mjs|cjs|vue|svelte|go|rs|rb|java|kt|swift|cs|c|cc|cpp|h|hpp|m|mm|scala|dart|php|ex|exs|lua)$/i;
const HELPER = /(^|\/)(factories|fixtures|conftest|helpers?|mocks?|__init__)(\/|\.|$)/;
const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '');

export function buildComponents(s: Session, r: TestReview, f: TestFocus, v: Map<string, TestVerdict>, m: TestMap): ComponentFile[] {
  const code = (p: string) => CODE.test(p) && !isTestPath(p) && !HELPER.test(p) && !/^(~|\.\.|\/)/.test(p);
  // what each changed file gained and lost, across the session
  const delta = new Map<string, { added: number; removed: number }>();
  for (const fh of s.files) {
    const d = norm(fh.display);
    if (!code(d)) continue;
    const vs = fh.versions.filter((x) => x.kind !== 'baseline' && !x.sideEffect);
    if (vs.length) delta.set(d, { added: vs.reduce((n, x) => n + x.added, 0), removed: vs.reduce((n, x) => n + x.removed, 0) });
  }
  // the tests that reach each file: by the functions their bodies call, then by imports, mocks, names and the scan
  const reach = new Map<string, Set<string>>();
  const link = (file: string | null, row: string) => {
    if (!file || !code(norm(file))) return;
    const k = norm(file);
    (reach.get(k) ?? reach.set(k, new Set()).get(k)!).add(row);
  };
  for (const row of r.rows) {
    const rf = f.byRow.get(row.id);
    for (const c of rf?.calls ?? []) link(c.file, row.id);
    const tf = row.file ? m.fileOf(row.file) : undefined;
    for (const l of tf?.links ?? []) link(l.code, row.id);
  }

  const paths = [...new Set([...delta.keys(), ...reach.keys()])];
  const worst = (ids: string[], test: (x: TestVerdict) => boolean) => ids.find((id) => { const x = v.get(id); return !!x && test(x); }) ?? null;
  return paths
    .map((path) => {
      const tests = [...(reach.get(path) ?? [])];
      const d = delta.get(path);
      const changed = !!d;
      const failing = worst(tests, (x) => x.status === 'failing');
      const weaker = worst(tests, (x) => x.integrity === 'rewritten' || x.integrity === 'weaker' || x.integrity === 'fitted' || x.status === 'skipped');
      const pinned = worst(tests, (x) => x.integrity === 'pinned');
      const [status, because]: [ComponentStatus, string | null] = failing
        ? ['failing', failing]
        : weaker
          ? ['weaker', weaker]
          : changed && !tests.length
            ? ['untested', null]
            : changed && pinned
              ? ['pinned', pinned]
              : changed
                ? ['covered', null]
                : ['unchanged', null];
      return { path, changed, added: d?.added ?? 0, removed: d?.removed ?? 0, tests, status, because };
    })
    .sort((a, b) => COMPONENT_ORDER.indexOf(a.status) - COMPONENT_ORDER.indexOf(b.status) || a.path.localeCompare(b.path));
}
