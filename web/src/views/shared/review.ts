// The Merge view's data, shared with the file drawer: Evidence cards, the decision tree, and the merge review, computed
// once per session. When the project folder is on this machine, the local server scans it for files that import each
// changed file, and the cards are rebuilt with that ("Looked at" then names the dependents the agent never opened).
import { useEffect, useMemo, useState } from 'react';
import { buildDecisions, buildErrors, buildEvidence, buildMergeReview, type DecisionTree, type Dependents, type ErrorModel, type Evidence, type MergeReview, type Story } from '@atv/evidence';
import type { Session } from '@atv/model';
import { api } from '../../lib/api.ts';
import { useSession } from '../../lib/load.ts';

export type DepsState = { state: 'loading' } | { state: 'none'; why: string } | { state: 'ready'; deps: Dependents };

export interface Review {
  ev: Evidence;
  review: MergeReview;
  deps: DepsState;
}

const depsCache = new WeakMap<Session, Promise<DepsState>>();

/** The project folder the session's display paths are relative to, when the log's folder is the project's. */
export function projectRoot(projectKey: string, cwd: string | undefined): string | null {
  if (!/^(\/|[A-Za-z]:[\\/])/.test(projectKey) || !cwd) return null;
  const key = projectKey.replace(/\\/g, '/').replace(/\/+$/, '');
  const tail = cwd.replace(/\\/g, '/').replace(/^~/, '').replace(/\/+$/, '');
  return key === cwd || key.endsWith(tail) ? projectKey : null;
}

function loadDeps(s: Session, projectKey: string, files: string[]): Promise<DepsState> {
  const hit = depsCache.get(s);
  if (hit) return hit;
  const root = projectRoot(projectKey, s.cwd);
  const rels = files.filter((f) => !/^(~|\.\.|\/)/.test(f));
  const p: Promise<DepsState> = !root
    ? Promise.resolve({ state: 'none', why: 'The project folder isn’t known for this log.' })
    : !rels.length
      ? Promise.resolve({ state: 'none', why: 'No changed files inside the project folder.' })
      : api.dependents(root, rels).then(
          (r) => ({ state: 'ready', deps: { scanned: r.scanned, byFile: r.dependents } }),
          () => ({ state: 'none', why: 'The project folder isn’t on this machine.' }),
        );
  depsCache.set(s, p);
  return p;
}

// computed once per session, so the view and the drawer share one copy
const baseCache = new WeakMap<Session, { tree: DecisionTree; base: Evidence; byDeps: WeakMap<Dependents, Evidence>; review: WeakMap<Evidence, MergeReview> }>();

function cached(s: Session, story: Story) {
  let c = baseCache.get(s);
  if (!c) {
    const tree = buildDecisions(s, story);
    c = { tree, base: buildEvidence(s, story, null, tree), byDeps: new WeakMap(), review: new WeakMap() };
    baseCache.set(s, c);
  }
  return c;
}

/** The session's decision tree, shared with the Cause view so it is built once. */
export function decisionTree(s: Session, story: Story): DecisionTree {
  return cached(s, story).tree;
}

const errorsCache = new WeakMap<Session, ErrorModel>();

/** The session's problems traced back from each error, shared by the Cause and Costs views so it is built once. */
export function sessionErrors(s: Session, story: Story): ErrorModel {
  let e = errorsCache.get(s);
  if (!e) errorsCache.set(s, (e = buildErrors(s, story, decisionTree(s, story))));
  return e;
}

/** Files that import each changed file, when the project folder is on this machine (shared with the Merge view's scan). */
export function useDependents(changed: string[]): DepsState {
  const { session: s, project } = useSession();
  const [deps, setDeps] = useState<DepsState>({ state: 'loading' });
  const key = changed.join('\n');
  useEffect(() => {
    let live = true;
    loadDeps(s, project.key, key ? key.split('\n') : []).then((d) => live && setDeps(d));
    return () => {
      live = false;
    };
  }, [s, project.key, key]);
  return deps;
}

export function useReview(): Review {
  const { session: s, story, project } = useSession();
  const c = cached(s, story);
  const { tree, base } = c;
  const [deps, setDeps] = useState<DepsState>({ state: 'loading' });
  useEffect(() => {
    let live = true;
    const changed = [...new Set(base.tasks.flatMap((t) => t.changed.filter((f) => !f.isTest && f.op !== 'delete').map((f) => f.display)))];
    loadDeps(s, project.key, changed).then((d) => live && setDeps(d));
    return () => {
      live = false;
    };
  }, [s, project.key, base]);
  const ev = useMemo(() => {
    if (deps.state !== 'ready') return base;
    let e = c.byDeps.get(deps.deps);
    if (!e) c.byDeps.set(deps.deps, (e = buildEvidence(s, story, deps.deps, tree)));
    return e;
  }, [deps, s, story, tree, base, c]);
  const review = useMemo(() => {
    let r = c.review.get(ev);
    if (!r) c.review.set(ev, (r = buildMergeReview(s, story, ev)));
    return r;
  }, [s, story, ev, c]);
  return { ev, review, deps };
}
