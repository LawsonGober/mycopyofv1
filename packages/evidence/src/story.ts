// The session as a story: one task per thing the person asked for, and inside each task a short chain of
// steps in casual words ("Reading 4 files → Writing code → Testing: failed → Writing code → Testing: passed").
// Runs of the same kind of step fold into one node, and repeated rounds (write, test, fail, write again) fold
// into a loop with a round count, so a 300-event session still reads as a dozen boxes.
import type { FileHistory, Session, TraceEvent } from '@atv/model';
import { commandOf } from '@atv/ingest';
import { basename, firstSentence, relPath, trunc } from '@atv/ingest';
import { lineDiff, countChanges, type DiffLine } from './diff.ts';
import { GIST, foldKey, gistOf, isDocPath, isStep, toolLabel, type Family, type Gist } from './gist.ts';

export interface FlowNode {
  id: string;
  gist: Gist;
  eventIds: string[];
  startSeq: number;
  endSeq: number;
  start: number | null;
  end: number | null;
  said?: string; // event id of the agent's narration just before this step
  notes: string[]; // every narration event inside the step (its own words while doing it)
  files: string[]; // display paths
  added: number;
  removed: number;
  results: ('pass' | 'fail')[];
  failures: number; // events that errored
  undone: number; // edits later reverted (dead ends)
  commands: string[];
  chapterId?: string;
}

export interface FlowLoop {
  id: string;
  pattern: FlowNode[]; // one node per position in the round, merged across rounds
  rounds: { nodes: FlowNode[]; result: 'pass' | 'fail' | null }[];
  startSeq: number;
  endSeq: number;
}

export type FlowItem = { kind: 'node'; node: FlowNode } | { kind: 'loop'; loop: FlowLoop } | { kind: 'stage'; title: string; chapterId: string };

export type TaskOutcome = 'checked' | 'failed' | 'unchecked' | 'no-change';

export interface Task {
  id: string;
  index: number; // 1-based for display
  title: string;
  prompt?: TraceEvent;
  report?: TraceEvent; // the agent's closing message
  eventIds: string[]; // every event in the turn, including narration
  items: FlowItem[];
  nodes: FlowNode[]; // flat, in order (loops expanded)
  startSeq: number;
  endSeq: number;
  start: number | null;
  end: number | null;
  changed: string[]; // display paths of files changed
  outcome: TaskOutcome;
  answerOnly: boolean; // no steps: the agent only replied
}

export interface Story {
  tasks: Task[];
  taskOfEvent: Map<string, string>; // event id → task id
  nodeOfEvent: Map<string, string>; // event id → node id
  nodeById: Map<string, FlowNode>;
  loopOfNode: Map<string, string>; // node id → loop id
}

/** "@/path/to/file.md Please fix…" → "file.md Please fix…", first sentence, short. */
export function promptTitle(text: string | undefined, n = 84): string {
  const t = String(text || '')
    .replace(/@"?([^\s"]+\/)?([^\s"/]+)"?/g, '$2')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return t ? firstSentence(t, n) : 'Untitled request';
}

export function displayPath(s: Session, p: string): string {
  return relPath(p, s.cwd);
}

export function buildStory(s: Session): Story {
  const tasks: Task[] = [];
  const taskOfEvent = new Map<string, string>();
  const nodeOfEvent = new Map<string, string>();
  const nodeById = new Map<string, FlowNode>();
  const loopOfNode = new Map<string, string>();
  const versionsOf = versionIndex(s);

  // 1. cut at prompts
  const turns: { prompt?: TraceEvent; events: TraceEvent[] }[] = [];
  let cur: { prompt?: TraceEvent; events: TraceEvent[] } = { events: [] };
  for (const e of s.events) {
    if (e.category === 'prompt') {
      if (cur.prompt || cur.events.some((x) => isStep(gistOf(x)) || x.category === 'message')) turns.push(cur);
      cur = { prompt: e, events: [] };
    } else cur.events.push(e);
  }
  if (cur.prompt || cur.events.length) turns.push(cur);

  let nodeN = 0;
  let loopN = 0;
  for (const turn of turns) {
    const id = `t${tasks.length + 1}`;
    const all = [...(turn.prompt ? [turn.prompt] : []), ...turn.events];
    for (const e of all) taskOfEvent.set(e.id, id);
    // the closing message: the last thing the agent said, once it stopped acting
    let lastStep = -1;
    turn.events.forEach((e, i) => {
      if (isStep(gistOf(e))) lastStep = i;
    });
    let report: TraceEvent | undefined;
    for (let i = turn.events.length - 1; i > lastStep; i--)
      if (turn.events[i].category === 'message' && (turn.events[i].text || '').trim()) {
        report = turn.events[i];
        break;
      }

    // 2. fold steps into nodes
    const nodes: FlowNode[] = [];
    let said: string | undefined;
    const open = (e: TraceEvent, g: Gist): FlowNode => {
      const n: FlowNode = { id: `n${++nodeN}`, gist: g, eventIds: [], startSeq: e.seq, endSeq: e.seq, start: e.ts, end: e.ts, said, notes: said ? [said] : [], files: [], added: 0, removed: 0, results: [], failures: 0, undone: 0, commands: [], chapterId: e.chapterId };
      said = undefined;
      nodes.push(n);
      return n;
    };
    const origins = new Map<string, Gist>();
    const originNode = new Map<string, FlowNode>();
    for (const e of turn.events) {
      let g = gistOf(e);
      if (e.backgroundId) origins.set(e.backgroundId, g);
      // polling a background command belongs with the step that started it
      const home = e.waitsFor ? originNode.get(e.waitsFor) : undefined;
      if (home && e.category !== 'message') {
        addEvent(s, home, e, versionsOf);
        if (e.testResult && home.gist === 'running') home.gist = 'testing';
        continue;
      }
      if (e.category === 'message' && e !== report) {
        said = e.id;
        continue;
      }
      if (!isStep(g) && e !== report) continue;
      const last = nodes[nodes.length - 1];
      // polling a background command continues that command's step
      const poll = e.waitsFor !== undefined;
      if (poll) g = (e.waitsFor && origins.get(e.waitsFor)) || (e.testResult ? 'testing' : last ? last.gist : 'running');
      let n: FlowNode;
      if (e === report) n = open(e, 'reporting');
      else if (e.sidechain && last && last.gist === 'delegating') n = last;
      else if (poll && last && (GIST[last.gist].family === 'operate' || GIST[last.gist].family === 'check')) n = last;
      else if (last && foldKey(last.gist) === foldKey(g) && (!said || (g !== 'writing' && g !== 'testing' && g !== 'writing-tests'))) {
        n = last;
        if (said) n.notes.push(said);
        said = undefined;
        if (n.gist !== g) n.gist = foldKey(g) === 'understand' ? 'exploring' : 'running';
      } else n = open(e, g);
      if (poll && e.testResult && n.gist === 'running') n.gist = 'testing';
      addEvent(s, n, e, versionsOf);
      if (e.backgroundId) originNode.set(e.backgroundId, n);
    }
    if (turn.prompt) {
      const p: FlowNode = { id: `n${++nodeN}`, gist: 'asked', eventIds: [turn.prompt.id], startSeq: turn.prompt.seq, endSeq: turn.prompt.seq, start: turn.prompt.ts, end: turn.prompt.ts, notes: [], files: [], added: 0, removed: 0, results: [], failures: 0, undone: 0, commands: [] };
      nodes.unshift(p);
    }
    for (const n of nodes) {
      nodeById.set(n.id, n);
      for (const eid of [...n.eventIds, ...n.notes]) nodeOfEvent.set(eid, n.id);
    }

    // 3. fold repeated rounds into loops, then mark where the agent's stated intention changes
    const body = nodes.filter((n) => n.gist !== 'asked' && n.gist !== 'reporting');
    const folded = foldLoops(body, () => `l${++loopN}`);
    for (const it of folded) if (it.kind === 'loop') for (const r of it.loop.rounds) for (const n of r.nodes) loopOfNode.set(n.id, it.loop.id);
    const items: FlowItem[] = [];
    if (nodes[0]?.gist === 'asked') items.push({ kind: 'node', node: nodes[0] });
    const span = new Map<string, number>();
    for (const n of body) if (n.chapterId) span.set(n.chapterId, (span.get(n.chapterId) || 0) + 1);
    const stated = new Map(s.chapters.filter((c) => c.titleSource === 'stated' && (span.get(c.id) || 0) >= 3).map((c) => [c.id, c.title]));
    let lastCh: string | undefined;
    for (const it of folded) {
      const ch = it.kind === 'node' ? it.node.chapterId : it.kind === 'loop' ? it.loop.pattern[0]?.chapterId : undefined;
      if (body.length > 6 && ch && ch !== lastCh && stated.has(ch)) items.push({ kind: 'stage', title: stated.get(ch)!, chapterId: ch });
      if (ch) lastCh = ch;
      items.push(it);
    }
    const tail = nodes[nodes.length - 1];
    if (tail?.gist === 'reporting') items.push({ kind: 'node', node: tail });

    const changed = [...new Set(nodes.filter((n) => GIST[n.gist].family === 'change').flatMap((n) => n.files))];
    const seqs = all.map((e) => e.seq);
    const times = all.map((e) => e.ts).filter((t): t is number => t != null);
    tasks.push({
      id,
      index: tasks.length + 1,
      title: turn.prompt ? promptTitle(turn.prompt.text) : turns.some((t) => t.prompt) ? 'Before the first prompt' : 'The whole session (no prompt was recorded)',
      prompt: turn.prompt,
      report,
      eventIds: all.map((e) => e.id),
      items,
      nodes,
      startSeq: Math.min(...seqs),
      endSeq: Math.max(...seqs),
      start: times.length ? Math.min(...times) : null,
      end: times.length ? Math.max(...times) : null,
      changed,
      outcome: outcomeOf(nodes),
      answerOnly: !body.length,
    });
  }
  return { tasks, taskOfEvent, nodeOfEvent, nodeById, loopOfNode };
}

function outcomeOf(nodes: FlowNode[]): TaskOutcome {
  let lastChange = -1;
  nodes.forEach((n, i) => {
    if (GIST[n.gist].family === 'change' && (n.files.some((f) => !isDocPath(f)) || (!n.files.length && (n.added || n.removed)))) lastChange = i;
  });
  if (lastChange < 0) return 'no-change';
  const after = nodes.slice(lastChange + 1).filter((n) => n.results.length);
  if (!after.length) return 'unchecked';
  const r = after[after.length - 1].results;
  return r[r.length - 1] === 'pass' ? 'checked' : 'failed';
}

function addEvent(s: Session, n: FlowNode, e: TraceEvent, versionsOf: Map<string, { f: FileHistory; v: number }[]>) {
  n.eventIds.push(e.id);
  n.startSeq = Math.min(n.startSeq, e.seq);
  n.endSeq = Math.max(n.endSeq, e.seq);
  if (e.ts != null) {
    n.start = n.start == null ? e.ts : Math.min(n.start, e.ts);
    n.end = n.end == null ? e.ts : Math.max(n.end, e.ts);
  }
  if (e.status === 'error') n.failures++;
  if (e.flags.includes('dead-end')) n.undone++;
  if (e.testResult) n.results.push(e.testResult);
  else if ((n.gist === 'building' || n.gist === 'checking-ui') && (e.status === 'ok' || e.status === 'error') && !e.backgroundId && !/^Stopped/.test(e.title)) n.results.push(e.status === 'ok' && (e.exitCode == null || e.exitCode === 0) ? 'pass' : 'fail');
  const fam = GIST[n.gist].family;
  const paths = fam === 'change' ? e.edits.map((x) => x.path) : e.touches.filter((t) => t.op === 'read' || t.op === 'search').map((t) => t.path);
  for (const p of paths) {
    const d = displayPath(s, p);
    if (!n.files.includes(d)) n.files.push(d);
  }
  for (const { f, v } of versionsOf.get(e.id) || []) {
    const ver = f.versions[v];
    if (ver && !ver.sideEffect) {
      n.added += ver.added;
      n.removed += ver.removed;
    }
  }
  const cmd = commandOf(e.input);
  if (e.waitsFor !== undefined) return; // a poll repeats its command
  if (cmd && fam !== 'change') n.commands.push(trunc(cmd.replace(/\s+/g, ' ').trim(), 90));
  else if (!cmd && fam !== 'change' && fam !== 'talk') {
    const sub = e.subtitle && !/^[{[]/.test(e.subtitle.trim()) ? e.subtitle : '';
    const label = /^mcp__/.test(e.tool || '') || !sub ? toolLabel(e.tool) : '';
    n.commands.push(trunc([label, sub].filter(Boolean).join(' · ') || e.title, 90));
  }
}

function versionIndex(s: Session): Map<string, { f: FileHistory; v: number }[]> {
  const m = new Map<string, { f: FileHistory; v: number }[]>();
  for (const f of s.files)
    for (const ver of f.versions)
      if (ver.eventId && ver.kind !== 'baseline') m.set(ver.eventId, [...(m.get(ver.eventId) || []), { f, v: ver.v }]);
  return m;
}

const LOOPY: Set<Family> = new Set(['change', 'check']);

/** Greedy left-to-right: at each node, the cycle of 2–4 kinds of step that repeats the most, if any. */
function foldLoops(nodes: FlowNode[], nextId: () => string): FlowItem[] {
  const out: FlowItem[] = [];
  let i = 0;
  while (i < nodes.length) {
    let best: { L: number; reps: number } | null = null;
    for (let L = 2; L <= 4; L++) {
      if (i + 2 * L > nodes.length) break;
      const pat = nodes.slice(i, i + L).map((n) => n.gist);
      if (new Set(pat).size < L) continue; // a cycle repeats distinct steps
      if (!pat.some((g) => LOOPY.has(GIST[g].family))) continue;
      let reps = 1;
      while (i + (reps + 1) * L <= nodes.length && nodes.slice(i + reps * L, i + (reps + 1) * L).every((n, k) => n.gist === pat[k])) reps++;
      if (reps >= 2 && (!best || reps * L > best.reps * best.L)) best = { L, reps };
    }
    if (!best) {
      out.push({ kind: 'node', node: nodes[i] });
      i++;
      continue;
    }
    const { L, reps } = best;
    const rounds = Array.from({ length: reps }, (_, r) => {
      const ns = nodes.slice(i + r * L, i + (r + 1) * L);
      const res = ns.flatMap((n) => n.results);
      return { nodes: ns, result: res.length ? res[res.length - 1] : null };
    });
    const pattern = Array.from({ length: L }, (_, k) => mergeNodes(rounds.map((r) => r.nodes[k])));
    out.push({ kind: 'loop', loop: { id: nextId(), pattern, rounds, startSeq: rounds[0].nodes[0].startSeq, endSeq: rounds[reps - 1].nodes[L - 1].endSeq } });
    i += L * reps;
  }
  return out;
}

function mergeNodes(ns: FlowNode[]): FlowNode {
  const a = ns[0];
  return {
    ...a,
    id: a.id + '+',
    eventIds: ns.flatMap((n) => n.eventIds),
    startSeq: Math.min(...ns.map((n) => n.startSeq)),
    endSeq: Math.max(...ns.map((n) => n.endSeq)),
    start: ns.find((n) => n.start != null)?.start ?? null,
    end: [...ns].reverse().find((n) => n.end != null)?.end ?? null,
    files: [...new Set(ns.flatMap((n) => n.files))],
    added: ns.reduce((x, n) => x + n.added, 0),
    removed: ns.reduce((x, n) => x + n.removed, 0),
    results: ns.flatMap((n) => n.results),
    failures: ns.reduce((x, n) => x + n.failures, 0),
    undone: ns.reduce((x, n) => x + n.undone, 0),
    commands: ns.flatMap((n) => n.commands),
    notes: ns.flatMap((n) => n.notes),
  };
}

// ── what one event changed, as diffs ───────────────────────────────────

export interface EventChange {
  path: string;
  display: string;
  lines: DiffLine[];
  added: number;
  removed: number;
  fragment: boolean; // only the changed snippet is known
  created: boolean;
  deleted: boolean;
  approx: boolean;
}

const changeCache = new WeakMap<TraceEvent, EventChange[]>();

export function eventChanges(s: Session, e: TraceEvent): EventChange[] {
  const hit = changeCache.get(e);
  if (hit) return hit;
  const out: EventChange[] = [];
  for (const { path, v } of e.versions) {
    const f = s.files.find((x) => x.path === path);
    const ver = f?.versions[v];
    if (!f || !ver) continue;
    const prev = f.versions[v - 1];
    let lines: DiffLine[] = [];
    let fragment = false;
    if (ver.content != null && (prev?.content != null || ver.kind === 'create' || !prev)) lines = lineDiff(prev?.content ?? '', ver.content);
    else if (ver.kind === 'delete' && prev?.content != null) lines = lineDiff(prev.content, '');
    else if (ver.fragment) {
      lines = lineDiff(ver.fragment.before, ver.fragment.after);
      fragment = true;
    }
    const c = countChanges(lines);
    out.push({ path, display: displayPath(s, path), lines, added: c.added || ver.added, removed: c.removed || ver.removed, fragment, created: ver.kind === 'create', deleted: ver.kind === 'delete', approx: !!ver.approx });
  }
  changeCache.set(e, out);
  return out;
}

/** One line a person can read: what the step did, in casual words. Used for node subtitles and search. */
export function nodeSummary(n: FlowNode, s: Session): string {
  const names = (xs: string[], k = 3) => {
    const u = shortNames(xs);
    return u.slice(0, k).join(', ') + (u.length > k ? ` +${u.length - k}` : '');
  };
  switch (n.gist) {
    case 'asked': {
      const e = s.byId.get(n.eventIds[0]);
      return promptTitle(e?.text, 140);
    }
    case 'reporting': {
      const e = s.byId.get(n.eventIds[0]);
      return firstSentence(e?.text || '', 140);
    }
    case 'reading':
      return n.files.length ? names(n.files) : n.commands[0] || `${n.eventIds.length} reads`;
    case 'writing':
    case 'writing-tests':
    case 'deleting':
      return n.files.length ? names(n.files) : 'The log doesn’t say which file';
    case 'testing':
    case 'building': {
      const cmd = n.commands[0] || '';
      return cmd;
    }
    default:
      return n.commands[0] || names(n.files) || '';
  }
}

/** File names short enough to scan, with a parent folder only where two files share a name. */
export function shortNames(paths: string[]): string[] {
  const base = paths.map((p) => basename(p));
  const count = new Map<string, number>();
  for (const b of base) count.set(b, (count.get(b) || 0) + 1);
  const out = paths.map((p, i) => {
    if ((count.get(base[i]) || 0) < 2) return base[i];
    const parts = p.split('/');
    return parts.slice(-2).join('/');
  });
  return [...new Set(out)];
}

/** The session's own title when it has one, else what the person first asked for. */
export function sessionTitle(s: { title: string; source: { name: string } }, story: { tasks: Task[] }): string {
  const own = s.title && s.title !== s.source.name && !/\.jsonl$/.test(s.title) ? s.title : '';
  const t = own || story.tasks.find((x) => x.prompt)?.title || 'Agent session';
  return t.length > 96 ? t.slice(0, 94) + '…' : t;
}
