// The chain of changes on "What happened?": what the agent changed, how it checked, and what it did with git, in order,
// grouped by request. Reads and searches are left out at first; the developer raises the detail to bring them back:
//
//   1 Changes     file changes (a run of edits to the same file is one mark), test runs, commits, pushes, pull requests
//   2 Every edit  each edit on its own, edits that didn't apply, builds and other git changes
//   3 Commands    also commands, plan updates and sub-agents
//   4 Everything  also reads and searches (a run of them is one mark)
//
// Beside the chain, "Tried" marks each stretch of code changes that followed one stated intention (a chapter) with how
// it ended, for the Tracks layout. And the chain names what is worth checking (`checks`): the last run failed, a test
// was weakened, changes no test run came after, changes that were undone. Each check lists its marks, so the page can
// light them up. Deterministic: changes, runs and git are Recorded; undone, weakened and untested are Derived.
import { commandOf } from '@atv/ingest';
import type { Certainty, Outcome, Session, TraceEvent } from '@atv/model';
import { gistOf, isDocPath, isTestPath } from './gist.ts';
import { GIT_WRITE, type Lane } from './lanes.ts';
import { displayPath, eventChanges } from './story.ts';
import { TEST_EDIT } from './testedits.ts';
import { buildTestReview, type TestReview, type TestRun } from './testreview.ts';

export const CHAIN_LEVELS: { level: number; label: string; help: string }[] = [
  { level: 1, label: 'Changes', help: 'File changes, test runs and git. Edits in a row to the same file are one mark' },
  { level: 2, label: 'Every edit', help: 'Each edit on its own, edits that didn’t apply, builds and other git changes' },
  { level: 3, label: 'Commands', help: 'Also commands, plan updates and sub-agents' },
  { level: 4, label: 'Everything', help: 'Also every read and search' },
];
export const CHAIN_MAX = CHAIN_LEVELS.length;

/** Rows of the Tracks layout, top to bottom. */
export type ChainLane = 'tried' | 'code' | 'tests' | 'git' | 'other' | 'looked';
export const CHAIN_LANES: { id: ChainLane; label: string; from: number }[] = [
  { id: 'tried', label: 'Tried', from: 1 },
  { id: 'code', label: 'Code', from: 1 },
  { id: 'tests', label: 'Tests', from: 1 },
  { id: 'git', label: 'Git', from: 1 },
  { id: 'other', label: 'Other', from: 2 },
  { id: 'looked', label: 'Looked', from: 4 },
];

export type ChainKind =
  | 'new' // created a file
  | 'edit'
  | 'delete'
  | 'failed-edit' // an edit that didn't apply
  | 'run' // a test run
  | 'build'
  | 'commit'
  | 'push'
  | 'pr'
  | 'branch'
  | 'git' // another git change (add, restore, stash …)
  | 'command'
  | 'plan'
  | 'agent' // a sub-agent
  | 'look' // reads and searches
  | 'tried'; // a stretch of changes after one stated intention

export type CheckId = 'failing' | 'weakened' | 'untested' | 'undone';

export interface ChainRun {
  result: 'pass' | 'fail';
  failed: number | null;
  passed: number | null;
  total: number | null;
  cmd: string;
}

export interface ChainNode {
  id: string;
  kind: ChainKind;
  lane: ChainLane;
  /** The steps behind the mark, in order. Empty for a 'tried' mark (see chapterId). */
  eventIds: string[];
  seq: number; // where it sits: its first step
  toSeq: number;
  /** A few characters under the mark: a file name, "3 files", "commit". */
  label: string;
  /** One line: what it was. */
  title: string;
  files: string[]; // display paths it changed
  added: number;
  removed: number;
  test: boolean; // changed only test files
  undone: boolean; // every change in it was undone later
  run?: ChainRun;
  /** Tried marks: the chapter and how it ended. */
  chapterId?: string;
  outcome?: Outcome;
  /** A badge on the mark: why it is worth a look. */
  flag?: { tone: 'warn' | 'bad'; text: string };
  /** The checks it belongs to. */
  checks: CheckId[];
  /** The request row it falls in (Lane.id), or 'none'. */
  request: string;
  certainty: Certainty;
  /** The lowest level of detail it shows at. */
  level: number;
}

export interface ChainCheck {
  id: CheckId;
  title: string;
  detail: string;
  certainty: Certainty;
  /** The view that answers it, by id; null when none does. */
  view: string | null;
  nodeIds: string[];
}

export interface ChainGroup {
  lane: Lane | null; // null for steps that served no request
  id: string;
  nodes: ChainNode[];
}

export interface Chain {
  level: number;
  /** Every mark at this level, in order, Tried marks included. */
  nodes: ChainNode[];
  groups: ChainGroup[];
  checks: ChainCheck[];
  counts: { changes: number; files: number; runs: number; git: number; tried: number; hidden: number };
}

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const base = (p: string) => p.split('/').pop() || p;

function gitKind(cmd: string): ChainKind | null {
  if (!GIT_WRITE.test(cmd)) return null;
  if (/\bgh\s+pr\s+create\b/.test(cmd)) return 'pr';
  if (/\bgit\s+(?:-C\s+\S+\s+)?commit\b/.test(cmd)) return 'commit';
  if (/\bgit\s+(?:-C\s+\S+\s+)?push\b/.test(cmd)) return 'push';
  if (/\bgit\s+(?:-C\s+\S+\s+)?(?:checkout\s+(?:-q\s+)?-[bB]|switch\s+(?:-q\s+)?-[cC])\s/.test(cmd)) return 'branch';
  return 'git';
}

const GIT_TITLE: Record<string, string> = { pr: 'Opened a pull request', commit: 'Committed', push: 'Pushed', branch: 'Started a branch', git: 'Changed git state' };

const reviews = new WeakMap<Session, TestReview>();
const review = (s: Session) => {
  let r = reviews.get(s);
  if (!r) reviews.set(s, (r = buildTestReview(s)));
  return r;
};

/** The marks for every step, at the finest grain, before folding. */
function rawNodes(s: Session, r: TestReview): ChainNode[] {
  const runs = new Map<string, TestRun>(r.runs.map((x) => [x.eventId, x]));
  const out: ChainNode[] = [];
  const node = (e: TraceEvent, n: Omit<ChainNode, 'id' | 'eventIds' | 'seq' | 'toSeq' | 'checks' | 'request' | 'files' | 'added' | 'removed' | 'test' | 'undone'> & Partial<ChainNode>) =>
    out.push({ id: `n:${e.id}`, eventIds: [e.id], seq: e.seq, toSeq: e.seq, checks: [], request: 'none', files: [], added: 0, removed: 0, test: false, undone: false, ...n });
  for (const e of s.events) {
    if (e.agentId !== 'main' && e.category !== 'edit' && !e.edits.length) continue; // a sub-agent's own steps: only its changes
    const run = runs.get(e.id);
    if (run) {
      // counts only when the runner printed some: a run that crashed before any test ran prints "0 of 0"
      const c = run.counts?.total ? run.counts : null;
      const result = run.result ?? 'fail';
      const label = result === 'pass' ? '✓' : c?.failed ? String(c.failed) : '✕';
      const said = result === 'pass' ? (c ? `${c.passed} of ${c.total} passed` : 'passed') : c?.failed ? `${c.failed} failing of ${c.total}` : run.counts && !run.counts.total ? 'failed before any test ran' : 'failed';
      node(e, { kind: 'run', lane: 'tests', label, title: `Tests ${said}`, run: { result, failed: c?.failed ?? null, passed: c?.passed ?? null, total: c?.total ?? null, cmd: run.cmd }, certainty: 'Recorded', level: 1 });
      continue;
    }
    const g = gistOf(e);
    const cmd = commandOf(e.input) || '';
    const changes = e.category === 'edit' || e.edits.length ? eventChanges(s, e) : [];
    if (g === 'git' && GIT_WRITE.test(cmd)) {
      const k = gitKind(cmd)!;
      node(e, { kind: k, lane: 'git', label: k === 'pr' ? 'PR' : k === 'git' ? 'git' : k, title: k === 'branch' ? `Started branch ${cmd.match(/-[bBcC]\s+([^\s;&|'"]+)/)?.[1] ?? ''}`.trim() : GIT_TITLE[k], files: changes.map((c) => c.display), certainty: 'Recorded', level: k === 'git' ? 2 : 1 });
      continue;
    }
    if (e.category === 'edit' || e.edits.length) {
      if (!changes.length) {
        // nothing applied, or the log doesn't say what changed
        const paths = [...new Set(e.edits.map((x) => displayPath(s, x.path)))];
        if (e.status === 'error' || e.flags.includes('failed-edit') || e.flags.includes('unapplied'))
          node(e, { kind: 'failed-edit', lane: 'code', label: paths.length === 1 ? base(paths[0]) : plural(paths.length, 'file'), title: `Edit to ${paths.map(base).join(', ') || 'a file'} didn’t apply`, files: paths, test: paths.length > 0 && paths.every(isTestPath), certainty: 'Recorded', level: 2 });
        continue;
      }
      const files = changes.map((c) => c.display);
      const allNew = changes.every((c) => c.created);
      const allGone = changes.every((c) => c.deleted);
      const vers = e.versions.map(({ path, v }) => s.files.find((f) => f.path === path)?.versions[v]).filter(Boolean);
      const undone = vers.length > 0 && vers.every((v) => v!.deadEnd);
      const added = changes.reduce((n, c) => n + c.added, 0);
      const removed = changes.reduce((n, c) => n + c.removed, 0);
      const name = files.length === 1 ? base(files[0]) : plural(files.length, 'file');
      const verb = allNew ? 'Created' : allGone ? 'Deleted' : 'Changed';
      node(e, {
        kind: allNew ? 'new' : allGone ? 'delete' : 'edit',
        lane: 'code',
        label: name,
        title: `${verb} ${files.length === 1 ? base(files[0]) : files.map(base).slice(0, 3).join(', ') + (files.length > 3 ? ` and ${files.length - 3} more` : '')}${undone ? ', later undone' : ''}`,
        files,
        added,
        removed,
        test: files.every(isTestPath),
        undone,
        certainty: undone ? 'Derived' : 'Recorded',
        level: 1,
      });
      continue;
    }
    switch (g) {
      case 'building':
        node(e, { kind: 'build', lane: 'tests', label: e.status === 'error' ? '✕' : '✓', title: `Built or type-checked: ${e.status === 'error' ? 'failed' : 'passed'}`, certainty: 'Recorded', level: 2 });
        break;
      case 'planning':
        node(e, { kind: 'plan', lane: 'other', label: 'plan', title: 'Updated its plan', certainty: 'Recorded', level: 3 });
        break;
      case 'delegating':
        node(e, { kind: 'agent', lane: 'other', label: 'agent', title: `Handed work to a sub-agent${e.purpose ? `: ${e.purpose}` : ''}`, certainty: 'Recorded', level: 3 });
        break;
      case 'running':
      case 'installing':
      case 'testing':
      case 'checking-ui':
      case 'researching':
      case 'sharing':
        // a poll of a command still running (Codex write_stdin, Claude BashOutput) is waiting, not a new command
        if (e.waitsFor || /^(write_stdin|BashOutput|TaskOutput)$/i.test(e.tool || '')) node(e, { kind: 'command', lane: 'other', label: 'wait', title: 'Waited on a running command', certainty: 'Recorded', level: 3 });
        else node(e, { kind: 'command', lane: 'other', label: (cmd.trim().split(/\s+/)[0] || e.tool || 'run').slice(0, 12), title: e.purpose || (cmd ? `Ran ${cmd.split('\n')[0].slice(0, 80)}` : e.title), certainty: 'Recorded', level: 3 });
        break;
      case 'reading':
      case 'searching':
      case 'exploring':
      case 'git':
        node(e, { kind: 'look', lane: 'looked', label: '', title: '', files: [...new Set(e.touches.map((t) => displayPath(s, t.path)))], certainty: 'Recorded', level: 4 });
        break;
    }
  }
  return out;
}

/** Fold a run of marks into one: edits in a row to the same files (level 1), or a run of reads (level 4). */
function fold(nodes: ChainNode[], level: number): ChainNode[] {
  const out: ChainNode[] = [];
  const same = (a: ChainNode, b: ChainNode) => {
    if (a.request !== b.request) return false;
    if (a.kind === 'look' && b.kind === 'look') return true;
    if (level > 1) return false;
    const change = (k: ChainKind) => k === 'edit' || k === 'new';
    return change(a.kind) && b.kind === 'edit' && a.undone === b.undone && a.files.join('\n') === b.files.join('\n');
  };
  for (const n of nodes) {
    const p = out[out.length - 1];
    if (p && same(p, n)) {
      const files = n.kind === 'look' ? [...new Set([...p.files, ...n.files])] : p.files;
      const k = p.eventIds.length + 1;
      out[out.length - 1] = {
        ...p,
        eventIds: [...p.eventIds, ...n.eventIds],
        toSeq: n.toSeq,
        files,
        added: p.added + n.added,
        removed: p.removed + n.removed,
        title: p.kind === 'look' ? p.title : `${p.title.replace(/ \(\d+ edits\)$/, '')} (${k} edits)`,
      };
    } else out.push({ ...n, checks: [...n.checks] });
  }
  for (const n of out)
    if (n.kind === 'look') {
      n.label = n.eventIds.length === 1 ? (n.files[0] ? base(n.files[0]) : 'look') : String(n.eventIds.length);
      n.title = n.files.length ? `Read or searched ${n.files.length === 1 ? base(n.files[0]) : plural(n.files.length, 'file')}${n.eventIds.length > 1 ? ` in ${n.eventIds.length} steps` : ''}` : `Looked around in ${plural(n.eventIds.length, 'step')}`;
    }
  return out;
}

/** "Tried" marks: each chapter that changed code, placed just before its first change, with how it ended. */
function triedNodes(s: Session): ChainNode[] {
  return s.chapters
    .filter((c) => c.files.length && c.outcome !== 'exploration')
    .map((c) => {
      const first = c.eventIds.map((id) => s.byId.get(id)).find((e) => e && (e.category === 'edit' || e.edits.length));
      const seq = first?.seq ?? c.startSeq;
      return {
        id: `t:${c.id}`,
        kind: 'tried' as const,
        lane: 'tried' as const,
        eventIds: [],
        seq: seq - 0.5,
        toSeq: c.endSeq,
        label: '',
        title: c.title,
        files: c.files.map((f) => f.display),
        added: c.files.reduce((n, f) => n + f.added, 0),
        removed: c.files.reduce((n, f) => n + f.removed, 0),
        test: false,
        undone: c.outcome === 'reverted',
        chapterId: c.id,
        outcome: c.outcome,
        checks: [],
        request: 'none',
        certainty: 'Derived' as const,
        level: 1,
      };
    });
}

function checksOf(nodes: ChainNode[], r: TestReview): ChainCheck[] {
  const checks: ChainCheck[] = [];
  const byEvent = new Map<string, ChainNode>();
  for (const n of nodes) for (const id of n.eventIds) byEvent.set(id, n);
  const tag = (ns: ChainNode[], id: CheckId) => {
    for (const n of ns) if (!n.checks.includes(id)) n.checks.push(id);
    return [...new Set(ns.map((n) => n.id))];
  };
  const runs = nodes.filter((n) => n.kind === 'run');
  const changes = nodes.filter((n) => n.lane === 'code' && n.kind !== 'failed-edit');

  const last = runs[runs.length - 1];
  if (last?.run?.result === 'fail') {
    last.flag = { tone: 'bad', text: 'The last test run failed' };
    checks.push({ id: 'failing', title: 'The last test run failed', detail: `${last.run.failed != null ? `${plural(last.run.failed, 'test')} still failing` : 'It ended with a failure'}, and no run after it passed.`, certainty: 'Recorded', view: 'cause', nodeIds: tag([last], 'failing') });
  }

  const weak = r.testEdits.filter((x) => x.weakens);
  if (weak.length) {
    const ns: ChainNode[] = [];
    for (const x of weak) {
      const n = byEvent.get(x.eventId);
      if (!n) continue;
      n.flag = { tone: 'warn', text: `${TEST_EDIT[x.kind].label} in ${base(x.display)}` };
      ns.push(n);
    }
    const kinds = [...new Set(weak.map((x) => TEST_EDIT[x.kind].label.toLowerCase()))];
    const greenByTest = r.outcomes['green-by-test'];
    checks.push({
      id: 'weakened',
      title: greenByTest ? `${plural(greenByTest, 'test')} passed only after ${greenByTest === 1 ? 'it was' : 'they were'} changed` : `${plural(weak.length, 'test change')} weakened a check`,
      detail: `${kinds.join(', ').replace(/^./, (c) => c.toUpperCase())} in ${[...new Set(weak.map((x) => base(x.display)))].slice(0, 3).join(', ')}. The bug a test caught may still be there.`,
      certainty: 'Derived',
      view: 'tests',
      nodeIds: tag(ns, 'weakened'),
    });
  }

  const code = changes.filter((n) => n.files.some((f) => !isDocPath(f)));
  const after = last ? code.filter((n) => n.toSeq > last.seq) : code;
  if (after.length) {
    const files = [...new Set(after.flatMap((n) => n.files))];
    checks.push({
      id: 'untested',
      title: last ? `${plural(files.length, 'file')} changed after the last test run` : 'No test ran after the changes',
      detail: last ? `${files.slice(0, 3).map(base).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}: no run after step ${last.seq + 1} checked ${files.length === 1 ? 'it' : 'them'}.` : `${plural(files.length, 'file')} changed and the log has no test run.`,
      certainty: 'Derived',
      view: 'merge',
      nodeIds: tag(after, 'untested'),
    });
  }

  const undone = changes.filter((n) => n.undone);
  if (undone.length) {
    const files = [...new Set(undone.flatMap((n) => n.files))];
    checks.push({
      id: 'undone',
      title: `${plural(undone.length, 'change')} ${undone.length === 1 ? 'was' : 'were'} undone`,
      detail: `It changed ${files.slice(0, 3).map(base).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}, then put ${undone.length === 1 ? 'it' : 'them'} back: an approach it dropped.`,
      certainty: 'Derived',
      view: 'cause',
      nodeIds: tag(undone, 'undone'),
    });
  }
  return checks;
}

const chains = new WeakMap<object, Map<number, Chain>>();

/**
 * The chain at a level of detail, grouped by the page's request rows (`requestLanes`). Cached per lanes array and
 * level, so switching levels back and forth is free.
 */
export function changeChain(s: Session, lanes: readonly Lane[], level = 1): Chain {
  const lv = Math.max(1, Math.min(CHAIN_MAX, level));
  let byLevel = chains.get(lanes);
  if (!byLevel) chains.set(lanes, (byLevel = new Map()));
  const hit = byLevel.get(lv);
  if (hit) return hit;

  const r = review(s);
  const all = rawNodes(s, r);
  const requestOf = (seq: number) => lanes.find((l) => l.id !== 'none' && seq >= l.from && seq <= l.to)?.id ?? 'none';
  for (const n of all) n.request = requestOf(n.seq);
  // checks are read at level 1, so a check names the same changes whatever the level
  const coarse = fold(
    all.filter((n) => n.level <= 1),
    1,
  );
  const checks = checksOf(coarse, r);
  if (lv === 1) return done(byLevel, lv, s, lanes, coarse, checks);
  // carry the checks and flags onto the finer marks
  const shown = fold(
    all.filter((n) => n.level <= lv),
    lv,
  );
  const at = new Map<string, ChainNode>();
  for (const n of coarse) for (const id of n.eventIds) at.set(id, n);
  for (const n of shown) {
    const c = n.eventIds.map((id) => at.get(id)).find(Boolean);
    if (!c) continue;
    n.checks = [...c.checks];
    n.flag = c.flag;
  }
  const ids = new Map<string, string[]>();
  for (const n of shown) for (const k of n.checks) ids.set(k, [...(ids.get(k) ?? []), n.id]);
  return done(
    byLevel,
    lv,
    s,
    lanes,
    shown,
    checks.map((c) => ({ ...c, nodeIds: ids.get(c.id) ?? [] })),
  );
}

function done(cache: Map<number, Chain>, lv: number, s: Session, lanes: readonly Lane[], shown: ChainNode[], checks: ChainCheck[]): Chain {
  const tried = triedNodes(s);
  for (const t of tried) t.request = lanes.find((l) => l.id !== 'none' && Math.ceil(t.seq) >= l.from && Math.ceil(t.seq) <= l.to)?.id ?? 'none';
  const nodes = [...shown, ...tried].sort((a, b) => a.seq - b.seq);
  const groups: ChainGroup[] = [];
  for (const n of nodes) {
    const g = groups[groups.length - 1];
    if (g && g.id === n.request) g.nodes.push(n);
    else groups.push({ id: n.request, lane: n.request === 'none' ? null : (lanes.find((l) => l.id === n.request) ?? null), nodes: [n] });
  }
  const changeEvents = new Set(shown.filter((n) => n.lane === 'code' && n.kind !== 'failed-edit').flatMap((n) => n.eventIds));
  const visible = new Set(shown.flatMap((n) => n.eventIds));
  const chain: Chain = {
    level: lv,
    nodes,
    groups,
    checks,
    counts: {
      changes: changeEvents.size,
      files: new Set(shown.filter((n) => n.lane === 'code' && n.kind !== 'failed-edit').flatMap((n) => n.files)).size,
      runs: shown.filter((n) => n.kind === 'run').length,
      git: shown.filter((n) => n.lane === 'git').length,
      tried: tried.length,
      hidden: s.events.filter((e) => e.agentId === 'main' && !visible.has(e.id) && e.category !== 'prompt' && e.category !== 'message' && e.category !== 'thinking' && e.category !== 'system').length,
    },
  };
  cache.set(lv, chain);
  return chain;
}
