// Request lanes and the story outline: the "What happened?" page. One row per request, read left to right (what the
// agent looked at, what it did, how it checked, where it ended), shown in five levels of detail so the page starts with
// the least that is useful and the developer asks for more:
//
//   1 Goals     one row per goal (requests grouped by what you were after): a few words on what was done
//   2 Requests  one row per request: "Preparing" and what was done
//   3 Files     the files it read that mattered, and the files it changed
//   4 Checks    every kind of step: searches, commands, git; plus the Checked and Where it ended columns
//   5 Steps     the steps behind each card
//
// Each card says which levels it shows at (`levels`). Rows are grouped by goal and by day (`storyOutline`).
//
// With Claude's labels, a row is one request as Claude split your messages ("build this and change the tests" is two
// rows, 1a and 1b), holding the steps Claude labelled with that request, and goals and the few words in "Did" are
// Claude's (Inferred). Without them, a row is one prompt you typed and the steps until the next one (Recorded), goals
// are stretches of work between breaks of an hour or more (Derived), and "Did" counts the files changed (Derived).
// Either way every card is built from Recorded steps.
//
// Preparing: steps the agent took to understand before acting count as "Looked at", not "Did": reads, searches, plans,
// read-only git (status, log, diff …), and commands that ran before the request's first file change and changed no
// file themselves (Derived). A command after the first change is something it did.
import { commandOf } from '@atv/ingest';
import type { Certainty, Session, SweTask, TraceEvent } from '@atv/model';
import { gistOf, isStep, type Family, type Gist } from './gist.ts';
import { displayPath, shortNames, type Story } from './story.ts';
import type { WorkMap } from './work.ts';

export type LaneColumn = 'looked' | 'did' | 'checked' | 'ended';

/** `from`: the first level of detail the column shows at. */
export const LANE_COLUMNS: { id: LaneColumn; label: string; help: string; from: number }[] = [
  { id: 'looked', label: 'Looked at', help: 'What it read, searched and ran to understand before acting', from: 2 },
  { id: 'did', label: 'Did', help: 'What it changed, ran or handed off', from: 1 },
  { id: 'checked', label: 'Checked', help: 'Tests, builds and UI checks it ran', from: 4 },
  { id: 'ended', label: 'Where it ended', help: 'How the request finished, from the log', from: 4 },
];

/** The levels of detail, least first. */
export const DETAIL_LEVELS: { level: number; label: string; help: string }[] = [
  { level: 1, label: 'Goals', help: 'What you were after, and a few words on what was done' },
  { level: 2, label: 'Requests', help: 'Each thing you asked for, and how much preparing it took' },
  { level: 3, label: 'Files', help: 'The files it read that mattered, and the files it changed' },
  { level: 4, label: 'Checks', help: 'Searches, commands and git, the checks it ran and how each request ended' },
  { level: 5, label: 'Steps', help: 'Every step behind each card' },
];
export const MAX_LEVEL = 5;

export type CardTone = 'good' | 'bad' | 'warn' | 'unknown' | 'neutral';

export interface LaneCard {
  key: string; // unique within the lane
  column: LaneColumn;
  family: Family | 'said';
  title: string;
  detail: string;
  tone?: CardTone;
  /** Checks: each run's result in order (✓ / ✕ dots). */
  results?: ('pass' | 'fail')[];
  eventIds: string[];
  from: number; // seq
  to: number;
  /** The levels of detail it shows at, first and last (inclusive). */
  levels: [number, number];
  /** Set when the card's words aren't Recorded steps: Claude's summary (Inferred) or a count (Derived). */
  certainty?: Certainty;
  /** A summary card: picking it asks for the next level of detail rather than listing steps. */
  summary?: boolean;
}

/** A point worth a divider on the page: a new branch or a pull request (Derived from the command). */
export interface Milestone {
  kind: 'branch' | 'pr';
  label: string;
  eventId: string;
  seq: number;
}

export interface Lane {
  id: string; // "1a", or the prompt's task id without Claude
  label: string; // "1a" / "R1"
  title: string;
  message: number | null; // the message it came from (Claude); null for the part before the first message
  /** The message the developer typed for it, as recorded (its event id and text); null when there is none. */
  prompt: { id: string; text: string } | null;
  /** Another row came from the same message (Claude split it into several requests). */
  shared: boolean;
  certainty: Certainty; // how the row was grouped: Inferred (Claude) or Recorded (one row per prompt)
  /** Kinds of work in this row, most steps first (empty without Claude). */
  kinds: { kind: SweTask; steps: number }[];
  steps: number; // agent steps in the row
  from: number;
  to: number;
  /** When its first and last step happened (ms), when the log has times. */
  start: number | null;
  end: number | null;
  /** What the agent did for it, in Claude's few words (Inferred); null without Claude. */
  did: string | null;
  /** Counts behind the summary cards (Derived). */
  facts: { prepSteps: number; filesRead: number; filesChanged: number; added: number; removed: number; commits: number; pushes: number; prs: number; commands: number; checks: number };
  /** The files it read while preparing (most relevant first) and the files it changed, as display paths. */
  files: { read: string[]; changed: string[] };
  milestones: Milestone[];
  /** Steps Claude didn't label that were put in this row by where they fall (Derived). 0 without Claude. */
  placed: number;
  ended: { word: string; tone: CardTone };
  cards: Record<LaneColumn, LaneCard[]>;
}

export interface LaneAsk {
  id: string;
  message: number;
  text: string;
  did?: string;
}

/** The cards a row shows at a level of detail. */
export const cardsAt = (cards: LaneCard[], level: number) => cards.filter((c) => level >= c.levels[0] && level <= c.levels[1]);

/** Git and GitHub commands that change something (commits, pushes, branches, pull requests). Others only look. */
export const GIT_WRITE =
  /\bgit\s+(?:-C\s+\S+\s+)?(?:add|commit|push|pull|merge|rebase|checkout|switch|restore|reset|revert|cherry-pick|rm|mv|clean|apply|am|init|clone)\b|\bgit\s+stash(?!\s+(?:list|show))|\bgit\s+tag\s+-[adf]|\bgit\s+branch\s+-[dDmMcC]|\bgit\s+worktree\s+(?:add|remove)|\bgh\s+(?:pr\s+(?:create|merge|close|edit|comment|review|ready)|issue\s+(?:create|close|edit|comment)|release\s+create|repo\s+create)\b/;
const changesFiles = (e: TraceEvent) => e.category === 'edit' || e.edits.length > 0;

/**
 * Which card a step joins: its column and a group key, so like steps fold into one card. `firstChange` is the seq of
 * the request's first file change (null when it changed none): a plain command before it is preparation.
 */
function slot(e: TraceEvent, firstChange: number | null): { column: LaneColumn; group: string } | null {
  const g: Gist = gistOf(e);
  switch (g) {
    case 'reading':
    case 'searching':
    case 'exploring':
      return { column: 'looked', group: 'look' };
    case 'researching':
      return { column: 'looked', group: 'research' };
    case 'planning':
      return { column: 'looked', group: 'plan' };
    case 'writing':
      return { column: 'did', group: 'write' };
    case 'writing-tests':
      return { column: 'did', group: 'write-tests' };
    case 'deleting':
      return { column: 'did', group: 'delete' };
    case 'delegating':
      return { column: 'did', group: 'delegate' };
    case 'git':
      return GIT_WRITE.test(commandOf(e.input) || '') ? { column: 'did', group: 'git' } : { column: 'looked', group: 'git-look' };
    case 'running':
      return !changesFiles(e) && (firstChange === null || e.seq < firstChange) ? { column: 'looked', group: 'commands' } : { column: 'did', group: 'run' };
    case 'installing':
    case 'sharing':
      return { column: 'did', group: g };
    case 'testing':
      return { column: 'checked', group: 'test' };
    case 'building':
      return { column: 'checked', group: 'build' };
    case 'checking-ui':
      return { column: 'checked', group: 'ui' };
    default:
      return null; // your prompts, the agent's narration, thinking and bookkeeping
  }
}

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const range = (a: number, b: number) => (a === b ? `step ${a + 1}` : `steps ${a + 1}–${b + 1}`);
const changedPaths = (e: TraceEvent) => [...e.edits.map((x) => x.path), ...e.touches.filter((t) => t.op !== 'read' && t.op !== 'search').map((t) => t.path)];
const readPaths = (e: TraceEvent) => e.touches.filter((t) => t.op === 'read').map((t) => t.path);

/** Lines added and removed per step, from the file versions the step produced. */
const churnCache = new WeakMap<Session, Map<string, { added: number; removed: number }>>();
function churnOf(s: Session): Map<string, { added: number; removed: number }> {
  const hit = churnCache.get(s);
  if (hit) return hit;
  const m = new Map<string, { added: number; removed: number }>();
  for (const f of s.files)
    for (const v of f.versions) {
      if (!v.eventId) continue;
      const x = m.get(v.eventId) ?? { added: 0, removed: 0 };
      x.added += v.added;
      x.removed += v.removed;
      m.set(v.eventId, x);
    }
  churnCache.set(s, m);
  return m;
}

function cardFor(s: Session, group: string, column: LaneColumn, evs: TraceEvent[]): LaneCard {
  const from = evs[0].seq;
  const to = evs[evs.length - 1].seq;
  const ids = evs.map((e) => e.id);
  const files = (paths: string[]) => [...new Set(paths.map((p) => displayPath(s, p)))];
  const names = (fs: string[], k = 2) => {
    const u = shortNames(fs);
    return u.slice(0, k).join(', ') + (u.length > k ? ` +${u.length - k}` : '');
  };
  // file changes show from the Files level; every other kind of step from the Checks level
  const levels: [number, number] = group === 'write' || group === 'write-tests' || group === 'delete' || group === 'delegate' ? [3, MAX_LEVEL] : [4, MAX_LEVEL];
  const base = { key: `${column}:${group}`, column, eventIds: ids, from, to, levels };
  const where = range(from, to);
  switch (group) {
    case 'commands': {
      const failed = evs.filter((e) => e.status === 'error').length;
      return { ...base, family: 'operate', title: `Ran ${plural(evs.length, 'command')} to look around`, detail: `${where}${failed ? ` · ${failed} errored` : ''}` };
    }
    case 'git-look':
      return { ...base, family: 'operate', title: `Checked git ${evs.length === 1 ? 'once' : `${evs.length} times`}`, detail: `status, log or diff · ${where}` };
    case 'look': {
      const fs = files(evs.flatMap(readPaths));
      const searches = evs.filter((e) => gistOf(e) === 'searching').length;
      const title = fs.length ? `Read ${plural(fs.length, 'file')}` : `Searched ${plural(searches || evs.length, 'time')}`;
      const extra = fs.length && searches ? `, ${plural(searches, 'search', 'searches')}` : '';
      return { ...base, family: 'understand', title, detail: `${fs.length ? names(fs) + extra + ' · ' : ''}${where}` };
    }
    case 'research':
      return { ...base, family: 'understand', title: `Looked things up ${evs.length === 1 ? 'once' : `${evs.length} times`}`, detail: where };
    case 'plan':
      return { ...base, family: 'plan', title: evs.length === 1 ? 'Wrote a plan' : `Updated its plan ${evs.length} times`, detail: where };
    case 'write':
    case 'write-tests':
    case 'delete': {
      const fs = files(evs.flatMap(changedPaths));
      const churn = churnOf(s);
      const added = evs.reduce((n, e) => n + (churn.get(e.id)?.added ?? 0), 0);
      const removed = evs.reduce((n, e) => n + (churn.get(e.id)?.removed ?? 0), 0);
      const undone = evs.filter((e) => e.flags.includes('dead-end')).length;
      const failed = evs.filter((e) => e.status === 'error').length;
      const noun = group === 'write-tests' ? 'test file' : 'file';
      const verb = group === 'delete' ? 'Deleted' : 'Edited';
      const lines = added || removed ? `+${added} −${removed} · ` : '';
      const notes = [undone && `${undone} undone later`, failed && `${failed} didn’t apply`].filter(Boolean).join(', ');
      return {
        ...base,
        family: 'change',
        title: `${verb} ${plural(fs.length || evs.length, noun)}`,
        detail: `${fs.length ? names(fs) + ' · ' : ''}${lines}${where}${notes ? ` · ${notes}` : ''}`,
        tone: undone ? 'warn' : undefined,
      };
    }
    case 'delegate':
      return { ...base, family: 'plan', title: evs.length === 1 ? 'Handed work to a subagent' : `Handed work to subagents ${evs.length} times`, detail: where };
    case 'git': {
      const cmds = evs.map((e) => commandOf(e.input) || '');
      const n = (re: RegExp) => cmds.filter((c) => re.test(c)).length;
      const commits = n(/\bgit\s+(?:-C\s+\S+\s+)?commit\b/);
      const pushes = n(/\bgit\s+(?:-C\s+\S+\s+)?push\b/);
      const prs = n(/\bgh\s+pr\s+create\b/);
      const title = commits ? `Committed ${commits === 1 ? 'once' : `${commits} times`}` : prs ? 'Opened a pull request' : pushes ? 'Pushed' : `Changed git state ${evs.length === 1 ? 'once' : `${evs.length} times`}`;
      const also = [commits && pushes ? 'pushed' : '', commits && prs ? 'opened a pull request' : ''].filter(Boolean).join(', ');
      return { ...base, family: 'operate', title, detail: `${also ? also + ' · ' : ''}${where}` };
    }
    case 'installing':
      return { ...base, family: 'operate', title: 'Installed packages', detail: where };
    case 'sharing':
      return { ...base, family: 'operate', title: 'Sent something out', detail: where };
    case 'run': {
      const failed = evs.filter((e) => e.status === 'error').length;
      return { ...base, family: 'operate', title: `Ran ${plural(evs.length, 'command')}`, detail: `${where}${failed ? ` · ${failed} errored` : ''}` };
    }
    default: {
      // checks: tests, builds, UI
      const pass = evs.filter((e) => e.testResult === 'pass' || (e.testResult == null && e.status === 'ok')).length;
      const fail = evs.filter((e) => e.testResult === 'fail' || e.status === 'error').length;
      const last = evs[evs.length - 1];
      const lastFail = last.testResult === 'fail' || last.status === 'error';
      const what = group === 'build' ? 'Built' : group === 'ui' ? 'Checked the UI' : 'Ran tests';
      const times = evs.length === 1 ? '' : ` ×${evs.length}`;
      const results = evs.map((e): 'pass' | 'fail' => (e.testResult === 'fail' || e.status === 'error' ? 'fail' : 'pass'));
      return { ...base, results, family: 'check', title: `${what}${times}`, detail: `${[fail && `✕ ${fail} failed`, pass && `✓ ${pass} passed`].filter(Boolean).join(' · ')} · ${where}`, tone: lastFail ? 'bad' : undefined };
    }
  }
}

/**
 * The start of the agent's reply for the "It said" card, cut at a word. Not its first sentence: replies often open
 * "Yep, two things: 1." and the sentence ends there. The page opens the card to the whole reply.
 */
export function replyPreview(text: string, n = 110): string {
  const s = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*`#]|^>\s*/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length <= n) return s;
  const cut = s.slice(0, n);
  const at = cut.lastIndexOf(' ');
  return (at > n * 0.6 ? cut.slice(0, at) : cut).replace(/[\s:,;.]+$/, '') + '…';
}

/** The "where it ended" cards: the last check after the last change, undone work, and what the agent said. */
function endings(s: Session, evs: TraceEvent[], report: TraceEvent | undefined): LaneCard[] {
  const out: LaneCard[] = [];
  const lastEdit = [...evs].reverse().find((e) => e.category === 'edit' && e.status !== 'error');
  const checks = evs.filter((e) => slot(e, null)?.column === 'checked'); // tests, builds and UI checks
  const after = lastEdit ? checks.filter((e) => e.seq > lastEdit.seq) : checks;
  const lastCheck = after[after.length - 1];
  const levels: [number, number] = [4, MAX_LEVEL];
  const at = (e: TraceEvent) => ({ eventIds: [e.id], from: e.seq, to: e.seq, levels });
  if (!lastEdit) {
    out.push({ key: 'ended:none', column: 'ended', family: 'talk', title: 'No code changed', detail: lastCheck ? `last check ${lastCheck.testResult === 'fail' || lastCheck.status === 'error' ? 'failed' : 'passed'} · ${range(lastCheck.seq, lastCheck.seq)}` : 'read and answered', tone: 'neutral', ...(lastCheck ? at(lastCheck) : { eventIds: [], from: evs[0]?.seq ?? 0, to: evs[0]?.seq ?? 0, levels }) });
  } else if (!lastCheck) {
    out.push({ key: 'ended:unchecked', column: 'ended', family: 'check', title: 'Not checked after the last change', detail: `last change at ${range(lastEdit.seq, lastEdit.seq)}`, tone: 'unknown', ...at(lastEdit) });
  } else if (lastCheck.testResult === 'fail' || lastCheck.status === 'error') {
    out.push({ key: 'ended:failed', column: 'ended', family: 'check', title: 'Last check failed', detail: range(lastCheck.seq, lastCheck.seq), tone: 'bad', ...at(lastCheck) });
  } else {
    out.push({ key: 'ended:passed', column: 'ended', family: 'check', title: 'Passed after the last change', detail: range(lastCheck.seq, lastCheck.seq), tone: 'good', ...at(lastCheck) });
  }
  const undone = evs.filter((e) => e.category === 'edit' && e.flags.includes('dead-end'));
  if (undone.length) {
    const fs = shortNames([...new Set(undone.flatMap(changedPaths).map((p) => displayPath(s, p)))]);
    out.push({ key: 'ended:undone', column: 'ended', family: 'change', title: `${plural(undone.length, 'change')} undone`, detail: `${fs.slice(0, 2).join(', ')}${fs.length > 2 ? ` +${fs.length - 2}` : ''}`, tone: 'warn', eventIds: undone.map((e) => e.id), from: undone[0].seq, to: undone[undone.length - 1].seq, levels });
  }
  if (report?.text) out.push({ key: 'ended:said', column: 'ended', family: 'said', title: 'It said', detail: replyPreview(report.text), ...at(report) });
  return out;
}

interface Built {
  cards: Record<LaneColumn, LaneCard[]>;
  facts: Lane['facts'];
  files: Lane['files'];
  milestones: Milestone[];
}

function milestonesOf(evs: TraceEvent[]): Milestone[] {
  const out: Milestone[] = [];
  for (const e of evs) {
    if (e.status === 'error' || (e.category !== 'run' && e.category !== 'explore')) continue;
    const cmd = commandOf(e.input) || '';
    const branch = cmd.match(/\bgit\s+(?:-C\s+\S+\s+)?(?:checkout\s+(?:-q\s+)?-[bB]|switch\s+(?:-q\s+)?-[cC])\s+([^\s;&|'"]+)/);
    if (branch) out.push({ kind: 'branch', label: `New branch ${branch[1]}`, eventId: e.id, seq: e.seq });
    if (/\bgh\s+pr\s+create\b/.test(cmd)) out.push({ kind: 'pr', label: 'Pull request opened', eventId: e.id, seq: e.seq });
  }
  return out;
}

/** "a.ts", "a.ts and b.ts", "a.ts, b.ts and 3 more". */
function nameList(paths: string[]): string {
  const u = shortNames(paths);
  if (u.length <= 2) return u.join(' and ');
  return `${u.slice(0, 2).join(', ')} and ${u.length - 2} more`;
}

type Facts = Lane['facts'];

/**
 * What a row or goal did, in words built from the log when Claude gave none (Derived): the files it changed by name,
 * then what it did with git; with no file changed, what it did instead.
 */
export function doneSentence(changed: string[], f: Facts): string {
  const git = f.prs ? 'opened a pull request' : f.commits && f.pushes ? 'committed and pushed' : f.commits ? 'committed' : f.pushes ? 'pushed' : '';
  if (changed.length) return `Changed ${nameList(changed)}${git ? `; ${git}` : ''}`;
  if (git) return `${git[0].toUpperCase()}${git.slice(1)}; changed no files`;
  if (f.commands) return `Ran ${plural(f.commands, 'command')}; changed no files`;
  if (f.checks) return `Ran ${plural(f.checks, 'check')}; changed no files`;
  return f.prepSteps ? 'Looked into it and answered; changed no files' : 'Answered; changed no files';
}

/** The line under it: how much changed and how it ended, from the log (Derived). */
export function doneDetail(f: Facts, ended: Lane['ended'] | null): string {
  const size = f.filesChanged ? `${plural(f.filesChanged, 'file')} · +${f.added} −${f.removed}` : '';
  const end = !ended || !f.filesChanged ? '' : ended.word === 'Checked' ? '✓ passed after the last change' : ended.word === 'Failing' ? '✕ last check failed' : ended.word === 'Not checked' ? 'not checked after the last change' : '';
  return [size, end].filter(Boolean).join(' · ');
}

/**
 * A row's cards at every level, the counts behind its summaries, and its milestones. `did` is Claude's few words on
 * what was done, when there are any.
 */
function laneCards(s: Session, evs: TraceEvent[], report: TraceEvent | undefined, did: string | null): Built {
  const firstChange = evs.find((e) => changesFiles(e) && e.status !== 'error')?.seq ?? null;
  const groups = new Map<string, { column: LaneColumn; evs: TraceEvent[] }>();
  for (const e of evs) {
    if (!isStep(gistOf(e))) continue;
    const at = slot(e, firstChange);
    if (!at) continue;
    const k = `${at.column}:${at.group}`;
    const x = groups.get(k) ?? { column: at.column, evs: [] };
    x.evs.push(e);
    groups.set(k, x);
  }
  const cards: Record<LaneColumn, LaneCard[]> = { looked: [], did: [], checked: [], ended: [] };
  for (const [k, g] of groups) cards[g.column].push(cardFor(s, k.split(':')[1], g.column, g.evs));
  for (const c of ['looked', 'did', 'checked'] as const) cards[c].sort((a, b) => a.from - b.from);
  cards.ended = endings(s, evs, report);

  const display = (paths: string[]) => [...new Set(paths.map((p) => displayPath(s, p)))];
  const prep = [...groups].filter(([, g]) => g.column === 'looked').flatMap(([, g]) => g.evs).sort((a, b) => a.seq - b.seq);
  const changes = evs.filter((e) => changesFiles(e) && e.status !== 'error');
  const changed = display(changes.flatMap(changedPaths));
  const churn = churnOf(s);
  const added = changes.reduce((n, e) => n + (churn.get(e.id)?.added ?? 0), 0);
  const removed = changes.reduce((n, e) => n + (churn.get(e.id)?.removed ?? 0), 0);

  // the files it read, most relevant first: those this request went on to change, then the most-read
  const reads = new Map<string, { n: number; evs: TraceEvent[] }>();
  for (const e of groups.get('looked:look')?.evs ?? [])
    for (const f of display(readPaths(e))) {
      const r = reads.get(f) ?? { n: 0, evs: [] };
      r.n++;
      r.evs.push(e);
      reads.set(f, r);
    }
  const changedSet = new Set(changed);
  const ranked = [...reads].sort((a, b) => Number(changedSet.has(b[0])) - Number(changedSet.has(a[0])) || b[1].n - a[1].n);
  const thenChanged = ranked.filter(([f]) => changedSet.has(f)).length;

  // level 1–2: one "Preparing" card and one "Did" card; level 3: the files that mattered
  if (prep.length) {
    const files = ranked.length;
    cards.looked.unshift({
      key: 'looked:prep',
      column: 'looked',
      family: 'understand',
      title: 'Preparing',
      detail: `${plural(prep.length, 'step')}${files ? ` · read ${plural(files, 'file')}` : ''}`,
      eventIds: prep.map((e) => e.id),
      from: prep[0].seq,
      to: prep[prep.length - 1].seq,
      levels: [2, ranked.length ? 2 : 3], // "Looked at" starts at the Requests level
      certainty: 'Derived',
      summary: true,
    });
    if (ranked.length) {
      const top = ranked.slice(0, 4);
      const evsOf = [...new Set(top.flatMap(([, r]) => r.evs))].sort((a, b) => a.seq - b.seq);
      const names = shortNames(top.map(([f]) => f)).join(', ');
      cards.looked.splice(1, 0, {
        key: 'looked:files',
        column: 'looked',
        family: 'understand',
        title: `Read ${plural(ranked.length, 'file')}`,
        detail: `${names}${ranked.length > top.length ? ` +${ranked.length - top.length} more` : ''}${thenChanged ? ` · ${thenChanged} it then changed` : ''}`,
        eventIds: evsOf.map((e) => e.id),
        from: evsOf[0].seq,
        to: evsOf[evsOf.length - 1].seq,
        levels: [3, 3],
      });
    }
  }
  const gitCmds = (groups.get('did:git')?.evs ?? []).map((e) => commandOf(e.input) || '');
  const count = (re: RegExp) => gitCmds.filter((c) => re.test(c)).length;
  const git = { commits: count(/\bgit\s+(?:-C\s+\S+\s+)?commit\b/), pushes: count(/\bgit\s+(?:-C\s+\S+\s+)?push\b/), prs: count(/\bgh\s+pr\s+create\b/) };
  const commands = [...groups].filter(([k]) => k === 'did:run' || k === 'did:installing').reduce((n, [, g]) => n + g.evs.length, 0);
  const checks = [...groups].filter(([, g]) => g.column === 'checked').reduce((n, [, g]) => n + g.evs.length, 0);
  const facts = { prepSteps: prep.length, filesRead: ranked.length, filesChanged: changed.length, added, removed, ...git, commands, checks };
  const ended = endedOf(cards.ended);
  const didEvs = changes.length ? changes : [...groups].filter(([, g]) => g.column === 'did').flatMap(([, g]) => g.evs);
  if (did || evs.length)
    cards.did.unshift({
      key: 'did:summary',
      column: 'did',
      family: changed.length ? 'change' : 'talk',
      title: did || doneSentence(changed, facts),
      detail: doneDetail(facts, ended),
      eventIds: didEvs.map((e) => e.id),
      from: didEvs[0]?.seq ?? evs[0]?.seq ?? 0,
      to: didEvs[didEvs.length - 1]?.seq ?? evs[evs.length - 1]?.seq ?? 0,
      // stays through the Files level when the request changed no file, so the column isn't left empty there
      levels: [1, cards.did.some((c) => c.levels[0] <= 3) ? 2 : 3],
      certainty: did ? 'Inferred' : 'Derived',
      summary: true,
    });
  return { cards, facts, files: { read: ranked.map(([f]) => f), changed }, milestones: milestonesOf(evs) };
}

const span = (evs: TraceEvent[]): { start: number | null; end: number | null } => {
  const ts = evs.map((e) => e.ts).filter((t): t is number => t != null);
  return ts.length ? { start: Math.min(...ts), end: Math.max(...ts) } : { start: null, end: null };
};

const endedOf = (cards: LaneCard[]): Lane['ended'] => {
  const main = cards[0];
  if (!main) return { word: 'Nothing recorded', tone: 'unknown' };
  const word = main.key === 'ended:passed' ? 'Checked' : main.key === 'ended:failed' ? 'Failing' : main.key === 'ended:unchecked' ? 'Not checked' : 'No change';
  return { word, tone: main.tone ?? 'neutral' };
};

const promptOf = (e: TraceEvent | null | undefined): Lane['prompt'] => (e ? { id: e.id, text: (e.text ?? '').trim() } : null);

/**
 * The page's rows. With Claude's labels (`work.labelled` and `asks`), one row per request Claude split out, plus "Not
 * for any request" when some steps served none; otherwise one row per prompt.
 */
export function requestLanes(s: Session, story: Story, work: WorkMap, asks: readonly LaneAsk[] = []): Lane[] {
  const agent = (e: TraceEvent) => e.category !== 'prompt';
  if (work.labelled && asks.length) {
    // Every agent step lands in a row. A step Claude labelled goes to its request. One it didn't label (a long session
    // is shortened before it is sent, so Claude never sees some steps) goes to the request of the labelled step nearest
    // before it in the same prompt, else the nearest after; when Claude labelled nothing in that prompt, the prompt
    // gets a row of its own, as without Claude (Recorded).
    const byAsk = new Map<string | null, TraceEvent[]>();
    const push = (a: string | null, e: TraceEvent) => {
      const list = byAsk.get(a) ?? [];
      list.push(e);
      byAsk.set(a, list);
    };
    const known = new Set(asks.map((a) => a.id));
    const unseen: { task: Story['tasks'][number]; evs: TraceEvent[] }[] = [];
    const placedIn = new Map<string, number>(); // steps put in a row by position, per request
    for (const t of story.tasks) {
      const evs = t.eventIds.map((id) => s.byId.get(id)).filter((e): e is TraceEvent => !!e && agent(e));
      const askAt = evs.map((e) => (work.kindOf.has(e.id) ? (work.askOf.get(e.id) ?? null) : undefined)); // undefined: not labelled
      const named = askAt.filter((a): a is string => typeof a === 'string' && known.has(a));
      if (!named.length) {
        // nothing here was tied to a request: labelled steps serve none, and the rest make the prompt's own row
        const rest = evs.filter((_, i) => askAt[i] === undefined);
        evs.forEach((e, i) => askAt[i] === null && push(null, e));
        if (rest.some((e) => isStep(gistOf(e)))) unseen.push({ task: t, evs: rest });
        continue;
      }
      let before: string | null = null;
      evs.forEach((e, i) => {
        const a = askAt[i];
        if (typeof a === 'string' && known.has(a)) before = a;
        if (a !== undefined) return push(typeof a === 'string' && known.has(a) ? a : null, e);
        const after = askAt.slice(i + 1).find((x): x is string => typeof x === 'string' && known.has(x));
        const to = before ?? after ?? named[0];
        push(to, e);
        if (isStep(gistOf(e))) placedIn.set(to, (placedIn.get(to) ?? 0) + 1);
      });
    }
    // the agent's closing message for a prompt goes to the row that did that prompt's last labelled work
    const lastSeq = new Map<string, { seq: number; ask: string | null }>();
    for (const [a, evs] of byAsk)
      for (const e of evs) {
        const t = story.taskOfEvent.get(e.id);
        if (t && (lastSeq.get(t)?.seq ?? -1) < e.seq) lastSeq.set(t, { seq: e.seq, ask: a });
      }
    const reportsOf = (a: string | null) => story.tasks.filter((t) => t.report && lastSeq.get(t.id)?.ask === a).map((t) => t.report!);
    const rows: Lane[] = [];
    // message N is the Nth prompt in the log, counted as the digest counts them (@atv/profile buildDigest)
    const prompts = s.events.filter((e) => e.category === 'prompt').sort((a, b) => a.seq - b.seq);
    const make = (id: string | null, label: string, title: string, message: number | null) => {
      const evs = byAsk.get(id) ?? [];
      const reports = reportsOf(id);
      const kinds = new Map<SweTask, number>();
      for (const e of evs) {
        const k = work.kindOf.get(e.id)!;
        kinds.set(k, (kinds.get(k) ?? 0) + 1);
      }
      const did = (id && asks.find((a) => a.id === id)?.did) || null;
      const { cards, facts, files, milestones } = laneCards(s, evs, reports[reports.length - 1], did);
      rows.push({
        id: id ?? 'none',
        label,
        title,
        message,
        prompt: promptOf(message ? prompts[message - 1] : undefined),
        shared: false,
        certainty: 'Inferred',
        kinds: [...kinds].map(([kind, steps]) => ({ kind, steps })).sort((a, b) => b.steps - a.steps),
        steps: evs.length,
        from: evs[0]?.seq ?? 0,
        to: evs[evs.length - 1]?.seq ?? 0,
        ...span(evs),
        did,
        facts,
        files,
        milestones,
        placed: (id && placedIn.get(id)) || 0,
        ended: endedOf(cards.ended),
        cards,
      });
    };
    for (const a of asks) make(a.id, a.id, a.text, a.message || null);
    for (const { task: t, evs } of unseen) {
      const { cards, facts, files, milestones } = laneCards(s, evs, t.report, null);
      rows.push({
        id: `r${t.index}`,
        label: t.prompt ? `R${t.index}` : '—',
        title: t.prompt ? t.title : 'Before the first request',
        message: null,
        prompt: promptOf(t.prompt),
        shared: false,
        certainty: 'Recorded',
        kinds: [],
        steps: evs.filter((e) => isStep(gistOf(e))).length,
        from: evs[0].seq,
        to: evs[evs.length - 1].seq,
        ...span(t.prompt ? [t.prompt, ...evs] : evs),
        did: null,
        facts,
        files,
        milestones,
        placed: 0,
        ended: endedOf(cards.ended),
        cards,
      });
    }
    // in the order the work started; a request with no steps keeps its place after the one before it
    let prev = -1;
    const key = new Map<Lane, number>();
    for (const r of rows) key.set(r, (prev = r.steps ? r.from : prev + 0.001));
    const order = new Map(rows.map((r, i) => [r, i]));
    rows.sort((x, y) => key.get(x)! - key.get(y)! || order.get(x)! - order.get(y)!);
    if (byAsk.get(null)?.length) make(null, '—', 'Not for any request', null);
    const perMessage = new Map<number, number>();
    for (const r of rows) if (r.message) perMessage.set(r.message, (perMessage.get(r.message) ?? 0) + 1);
    for (const r of rows) r.shared = !!r.message && perMessage.get(r.message)! > 1;
    return rows;
  }
  return story.tasks
    .filter((t) => !t.answerOnly || t.prompt)
    .map((t) => {
      const evs = t.eventIds.map((id) => s.byId.get(id)).filter((e): e is TraceEvent => !!e && agent(e));
      const { cards, facts, files, milestones } = laneCards(s, evs, t.report, null);
      return {
        id: t.id,
        label: t.prompt ? `R${t.index}` : '—',
        title: t.prompt ? t.title : 'Before the first request',
        message: t.prompt ? t.index : null,
        prompt: promptOf(t.prompt),
        shared: false,
        certainty: 'Recorded' as const,
        kinds: [],
        steps: evs.filter((e) => isStep(gistOf(e))).length,
        from: t.startSeq,
        to: t.endSeq,
        ...span(t.prompt ? [t.prompt, ...evs] : evs),
        did: null,
        facts,
        files,
        milestones,
        placed: 0,
        ended: endedOf(cards.ended),
        cards,
      };
    });
}

/** A card's words for a screen reader or tooltip. */
export const cardText = (c: LaneCard) => `${c.title}. ${c.detail}.`;

// ── the outline: rows grouped by goal, and by day ─────────────────────────────────────────────────────────────

export interface GoalIn {
  id: string;
  title: string;
  did: string;
  asks: string[];
}

/** One goal's rows on one day. A goal that runs over midnight has a part on each day. */
export interface OutlineGoal {
  key: string; // unique on the page: day + goal id
  id: string;
  title: string;
  /** What was done toward it, in Claude's few words (Inferred); null without Claude. */
  did: string | null;
  /** How the rows were grouped: Inferred (Claude's goals) or Derived (breaks of an hour or more). */
  certainty: Certainty;
  lanes: Lane[];
  steps: number;
  from: number;
  to: number;
  start: number | null;
  /** The goal began on an earlier day, or goes on to a later one. */
  continued: boolean;
  continues: boolean;
  kinds: { kind: SweTask; steps: number }[];
  facts: Lane['facts'];
  milestones: Milestone[];
  /** The two cards the Goals level shows. */
  cards: { looked: LaneCard | null; did: LaneCard | null };
}

export interface OutlineDay {
  key: string; // "2026-11-09" in local time, or "undated"
  start: number | null;
  goals: OutlineGoal[];
  requests: number;
  steps: number;
  from: number;
  to: number;
}

export interface Outline {
  /** In order, oldest first (the page shows the newest first). One day when the log has no times. */
  days: OutlineDay[];
  lanes: Lane[];
  /** Claude grouped the requests into goals; otherwise they are grouped by breaks. */
  byClaude: boolean;
  /**
   * With Claude: messages it wasn't shown (a long session is shortened before it is sent), listed as their own rows,
   * and steps it didn't label, put in the row of the labelled steps around them.
   */
  unseen: number;
  placed: number;
}

/** A break this long between two requests starts a new group when Claude isn't grouping them. */
export const SITTING_GAP_MS = 60 * 60_000;

export const localDay = (ts: number): string => {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/**
 * The page's rows grouped by goal and by day. With Claude's goals, a goal is a run of consecutive requests Claude put
 * together, titled and summed up in its words; without, requests are grouped wherever you came back after an hour or
 * more, titled by the first request. `dayOf` names the day a time falls on (local time by default).
 */
export function storyOutline(s: Session, story: Story, work: WorkMap, opts: { asks?: readonly LaneAsk[]; goals?: readonly GoalIn[]; dayOf?: (ts: number) => string } = {}): Outline {
  const dayOf = opts.dayOf ?? localDay;
  const lanes = requestLanes(s, story, work, opts.asks ?? []);
  const byClaude = work.labelled && !!opts.asks?.length && !!opts.goals?.length;

  // 1. groups of rows, in order
  const groups: { id: string; title: string; did: string | null; certainty: Certainty; lanes: Lane[] }[] = [];
  if (byClaude) {
    const goalOf = new Map<string, GoalIn>();
    for (const g of opts.goals!) for (const id of g.asks) goalOf.set(id, g);
    const made = new Map<string, (typeof groups)[number]>();
    let cur: (typeof groups)[number] | null = null;
    for (const l of lanes) {
      const g = goalOf.get(l.id);
      if (g) {
        cur = made.get(g.id) ?? null;
        if (!cur) {
          cur = { id: g.id, title: g.title, did: g.did || null, certainty: 'Inferred', lanes: [] };
          made.set(g.id, cur);
          groups.push(cur);
        }
        cur.lanes.push(l);
      } else if (l.id === 'none' || !cur) {
        // steps for no request, or work before any goal: a line of its own
        const own: (typeof groups)[number] = { id: `row-${l.id}`, title: l.title, did: l.did, certainty: l.certainty, lanes: [l] };
        groups.push(own);
        if (l.id !== 'none') cur = own;
      } else {
        cur.lanes.push(l); // a message Claude wasn't shown stays with the goal under way
      }
    }
  } else {
    let prevEnd: number | null = null;
    for (const l of lanes) {
      const gap = prevEnd != null && l.start != null ? l.start - prevEnd : 0;
      if (!groups.length || gap >= SITTING_GAP_MS) groups.push({ id: `sitting-${groups.length + 1}`, title: l.title, did: null, certainty: 'Derived', lanes: [l] });
      else groups[groups.length - 1].lanes.push(l);
      if (l.end != null) prevEnd = l.end;
    }
  }

  // 2. split each group by the day its rows started on; a row with no time takes the day of the row before it (or,
  //    at the very start, the row after it)
  const dayOfLane = new Map<Lane, string>();
  let last: string | null = null;
  for (const l of lanes) {
    if (l.start != null) last = dayOf(l.start);
    if (last) dayOfLane.set(l, last);
  }
  const first = [...dayOfLane.values()][0] ?? 'undated';
  const days = new Map<string, OutlineDay>();
  for (const g of groups) {
    const parts = new Map<string, Lane[]>();
    for (const l of g.lanes) {
      const d = dayOfLane.get(l) ?? first;
      parts.set(d, [...(parts.get(d) ?? []), l]);
    }
    const keys = [...parts.keys()];
    keys.forEach((d, i) => {
      const ls = parts.get(d)!;
      const goal = goalPart(g, d, ls, i > 0, i < keys.length - 1);
      const day = days.get(d) ?? { key: d, start: null, goals: [], requests: 0, steps: 0, from: goal.from, to: goal.to };
      day.goals.push(goal);
      day.requests += ls.filter((l) => l.id !== 'none').length;
      day.steps += goal.steps;
      day.from = Math.min(day.from, goal.from);
      day.to = Math.max(day.to, goal.to);
      if (goal.start != null) day.start = day.start == null ? goal.start : Math.min(day.start, goal.start);
      days.set(d, day);
    });
  }
  const ordered = [...days.values()].sort((a, b) => a.from - b.from);
  for (const d of ordered) d.goals.sort((a, b) => a.from - b.from);
  const unseen = byClaude ? lanes.filter((l) => l.certainty === 'Recorded').length : 0;
  return { days: ordered, lanes, byClaude, unseen, placed: lanes.reduce((n, l) => n + l.placed, 0) };
}

function goalPart(g: { id: string; title: string; did: string | null; certainty: Certainty }, day: string, lanes: Lane[], continued: boolean, continues: boolean): OutlineGoal {
  const sum = (f: (l: Lane) => number) => lanes.reduce((n, l) => n + f(l), 0);
  const kinds = new Map<SweTask, number>();
  for (const l of lanes) for (const k of l.kinds) kinds.set(k.kind, (kinds.get(k.kind) ?? 0) + k.steps);
  const changedFiles = [...new Set(lanes.flatMap((l) => l.files.changed))];
  const facts: Facts = {
    prepSteps: sum((l) => l.facts.prepSteps),
    filesRead: new Set(lanes.flatMap((l) => l.files.read)).size,
    filesChanged: changedFiles.length,
    added: sum((l) => l.facts.added),
    removed: sum((l) => l.facts.removed),
    commits: sum((l) => l.facts.commits),
    pushes: sum((l) => l.facts.pushes),
    prs: sum((l) => l.facts.prs),
    commands: sum((l) => l.facts.commands),
    checks: sum((l) => l.facts.checks),
  };
  // where the goal ended: how the last request that changed files ended
  const lastChange = [...lanes].reverse().find((l) => l.facts.filesChanged);
  const withSteps = lanes.filter((l) => l.steps > 0);
  const from = withSteps.length ? Math.min(...withSteps.map((l) => l.from)) : lanes[0].from;
  const to = withSteps.length ? Math.max(...withSteps.map((l) => l.to)) : lanes[0].to;
  const starts = lanes.map((l) => l.start).filter((t): t is number => t != null);
  const card = (column: 'looked' | 'did', key: string): LaneCard[] => lanes.map((l) => l.cards[column].find((c) => c.key === key)).filter((c): c is LaneCard => !!c);
  const preps = card('looked', 'looked:prep');
  const dids = card('did', 'did:summary');
  const one = lanes.length === 1;
  // the goal's own "Did": Claude's words for the goal, or the row's when the goal is one request; else built from the log
  const didTitle = g.did || (one ? lanes[0].did : null) || doneSentence(changedFiles, facts);
  const claudeSaid = !!(g.did || (one && lanes[0].did));
  return {
    key: `${day}:${g.id}`,
    id: g.id,
    title: g.title,
    did: g.did,
    certainty: g.certainty,
    lanes,
    steps: sum((l) => l.steps),
    from,
    to,
    start: starts.length ? Math.min(...starts) : null,
    continued,
    continues,
    kinds: [...kinds].map(([kind, steps]) => ({ kind, steps })).sort((a, b) => b.steps - a.steps),
    facts,
    milestones: lanes.flatMap((l) => l.milestones),
    cards: {
      looked: preps.length
        ? { key: 'looked:prep', column: 'looked', family: 'understand', title: 'Preparing', detail: `${plural(facts.prepSteps, 'step')}${facts.filesRead ? ` · read ${plural(facts.filesRead, 'file')}` : ''}`, eventIds: preps.flatMap((c) => c.eventIds), from: preps[0].from, to: preps[preps.length - 1].to, levels: [1, 1], certainty: 'Derived', summary: true }
        : null,
      did: dids.length
        ? {
            key: 'did:summary',
            column: 'did',
            family: facts.filesChanged ? 'change' : 'talk',
            title: didTitle,
            detail: [doneDetail(facts, lastChange?.ended ?? null), one ? '' : plural(lanes.length, 'request')].filter(Boolean).join(' · '),
            eventIds: dids.flatMap((c) => c.eventIds),
            from: dids[0].from,
            to: dids[dids.length - 1].to,
            levels: [1, 1],
            certainty: claudeSaid ? 'Inferred' : 'Derived',
            summary: true,
          }
        : null,
    },
  };
}
