// The files map on the Tests view: the session's files laid out by how they import each other, with the tests that
// check them. Columns run from the tests on the left, through code by import depth, to code that imports nothing in the
// map on the right (the layout of the "file impact map" mockup). Each file carries what the session did to it and,
// for code, the test files that check it and how they ended.
//
// Imports come from what the log shows of each file (any version's content, or the lines its edits changed), resolved
// against the files the log touched; test-to-code links are the test map's (imports, mocks, names, and the server's
// scan when the project folder is on this machine). Derived: the log can miss imports in files it never showed.
import type { Session } from '@atv/model';
import type { Dependents } from './evidence.ts';
import { isTestPath } from './gist.ts';
import { CODE, referenced, type LinkHow, type TestMap } from './testmap.ts';
import type { TestReview, TestRow } from './testreview.ts';

export type FileChange = 'added' | 'modified' | 'deleted' | 'read' | 'unseen';

export interface GraphNode {
  id: string; // display path
  name: string;
  dir: string;
  test: boolean;
  change: FileChange;
  /** 0 for the tests column; for code, 1 + the deepest code it imports (1 = imports nothing in the map). */
  depth: number;
  /** Code files it imports (for a test: the code it checks), with how. */
  out: { to: string; how: LinkHow[] }[];
  /** Files that import it (or tests that check it). */
  in: string[];
  editIds: string[]; // TestEdit ids that changed it
  afterLastRun: boolean;
  /** Code: the test files that check it. Test: its tests. */
  tests: string[];
  rows: TestRow[];
  end: { pass: number; fail: number; skip: number };
  /** Test files: a check was weakened; a mock stands in for the code it checks. */
  weakened: boolean;
  mocks: boolean;
  /** Worth showing in the summary: changed, a test with results or edits, or one import away from a change. */
  key: boolean;
}

export interface ImportGraph {
  nodes: GraphNode[];
  byId: Map<string, GraphNode>;
  depths: number; // deepest code column
}

const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '');
const stripExt = (p: string) => p.replace(/\.[\w]+$/, '');
const same = (a: string, b: string) => a === b || a.endsWith('/' + b) || b.endsWith('/' + a);

export function importGraph(s: Session, r: TestReview, m: TestMap, deps: Dependents | null = null): ImportGraph {
  const files = s.files.filter((f) => CODE.test(f.display) && !/(^|\/)(node_modules|dist|build|\.venv|venv)\//.test(norm(f.display)));
  const byDisplay = new Map(files.map((f) => [norm(f.display), f]));
  const known = [...byDisplay.keys()];
  const resolve = (mod: string): string | null => {
    const parts = mod.split('/');
    for (let k = parts.length; k > 0; k--) {
      const want = parts.slice(0, k).join('/');
      const hit = known.find((d) => !isTestPath(d) && (stripExt(d) === want || stripExt(d).endsWith('/' + want) || stripExt(d).replace(/\/(index|__init__)$/, '') === want));
      if (hit) return hit;
    }
    return null;
  };
  const textOf = (d: string) =>
    byDisplay
      .get(d)!
      .versions.flatMap((v) => [v.content || '', v.fragment?.before || '', v.fragment?.after || ''])
      .join('\n');
  const lastRunSeq = r.runs.length ? r.runs[r.runs.length - 1].seq : -1;

  const nodes = new Map<string, GraphNode>();
  const node = (d: string, change: FileChange): GraphNode => {
    let n = nodes.get(d);
    if (!n) {
      const segs = d.split('/');
      n = { id: d, name: segs.pop()!, dir: segs.join('/'), test: isTestPath(d), change, depth: 0, out: [], in: [], editIds: [], afterLastRun: false, tests: [], rows: [], end: { pass: 0, fail: 0, skip: 0 }, weakened: false, mocks: false, key: false };
      nodes.set(d, n);
    }
    return n;
  };
  for (const [d, f] of byDisplay) {
    const vers = f.versions.filter((v) => v.kind !== 'baseline');
    const last = vers[vers.length - 1];
    node(d, !vers.length ? 'read' : last?.kind === 'delete' ? 'deleted' : f.created || vers[0]?.kind === 'create' ? 'added' : 'modified');
  }
  // test files the runner printed but the log never opened still get a node
  for (const tf of m.files) if (!nodes.has(tf.display) && !known.some((k) => same(k, tf.display))) node(tf.display, 'unseen');
  // files the project scan says import a changed file
  if (deps)
    for (const [code, importers] of Object.entries(deps.byFile))
      for (const i of importers.slice(0, 12)) {
        const d = norm(i);
        if (!known.some((k) => same(k, d))) node(d, 'unseen');
        const c = known.find((k) => same(k, norm(code)));
        if (c) link(d, c, 'scan');
      }

  function link(from: string, to: string, how: LinkHow) {
    if (from === to) return;
    const a = nodes.get(from);
    const b = nodes.get(to);
    if (!a || !b) return;
    const e = a.out.find((x) => x.to === to);
    if (e) {
      if (!e.how.includes(how)) e.how.push(how);
    } else {
      a.out.push({ to, how: [how] });
      b.in.push(from);
    }
  }

  // code → code imports, from what the log shows of each file
  for (const d of known)
    if (!isTestPath(d))
      for (const { mod, names } of referenced(textOf(d), d).imports) {
        const hit = names.map((n) => resolve(`${mod}/${n}`)).find(Boolean) || resolve(mod);
        if (hit) link(d, hit, 'imports');
      }
  // test → code: the test map's links
  for (const tf of m.files) {
    const t = nodes.has(tf.display) ? tf.display : known.find((k) => same(k, tf.display));
    if (!t) continue;
    for (const l of tf.links) {
      const c = known.find((k) => k === l.code || same(k, l.code));
      if (c) for (const h of l.how) link(t, c, h);
    }
    const n = nodes.get(t)!;
    n.rows = r.rows.filter((x) => tf.rowIds.includes(x.id));
    n.mocks = tf.mocksSubject.length > 0;
  }

  // what the session did, and how tests ended
  for (const n of nodes.values()) {
    const eds = r.edits.filter((e) => same(norm(e.display), n.id));
    n.editIds = eds.map((e) => e.id);
    n.afterLastRun = !n.test && r.runs.length > 0 && eds.some((e) => e.seq > lastRunSeq);
    if (n.test) {
      n.weakened = eds.some((e) => e.weakens);
      n.tests = n.rows.map((x) => x.id);
    } else n.tests = n.in.filter((i) => nodes.get(i)?.test);
  }
  const endOf = (rows: TestRow[]) => {
    const end = { pass: 0, fail: 0, skip: 0 };
    for (const row of rows) {
      const last = [...row.cells].reverse().find((c) => c);
      if (last) end[last]++;
    }
    return end;
  };
  for (const n of nodes.values()) n.end = endOf(n.test ? n.rows : n.tests.flatMap((t) => nodes.get(t)!.rows));

  // depth: tests are 0; code is 1 + the deepest code it imports (cycles are cut where they close)
  const memo = new Map<string, number>();
  const depthOf = (id: string, seen: Set<string>): number => {
    if (memo.has(id)) return memo.get(id)!;
    if (seen.has(id)) return 1;
    seen.add(id);
    const kids = nodes.get(id)!.out.map((o) => o.to).filter((t) => !nodes.get(t)!.test);
    const d = kids.length ? 1 + Math.max(...kids.map((k) => depthOf(k, seen))) : 1;
    seen.delete(id);
    memo.set(id, d);
    return d;
  };
  for (const n of nodes.values()) n.depth = n.test ? 0 : depthOf(n.id, new Set());

  // the summary keeps what moved and what is one import away from it
  const moved = (n: GraphNode) => n.change === 'added' || n.change === 'modified' || n.change === 'deleted' || (n.test && (n.rows.length > 0 || n.editIds.length > 0));
  for (const n of nodes.values()) if (moved(n)) n.key = true;
  for (const n of [...nodes.values()].filter((x) => x.key && !x.test)) for (const near of [...n.in, ...n.out.map((o) => o.to)]) nodes.get(near)!.key = true;

  const list = [...nodes.values()].sort((a, b) => a.depth - b.depth || rank(a) - rank(b) || a.id.localeCompare(b.id));
  return { nodes: list, byId: nodes, depths: Math.max(0, ...list.map((n) => n.depth)) };
}

const ORDER: FileChange[] = ['added', 'modified', 'deleted', 'read', 'unseen'];
const rank = (n: GraphNode) => ORDER.indexOf(n.change);
