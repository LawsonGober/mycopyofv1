// Can I merge this? Everything the Merge view shows, computed once from the session and its Evidence:
//   - queue: every risk signal from the Evidence cards as its own item, with the signal's fixed weight and a
//     severity (Critical / High / Medium / Low), riskiest first. Each item zooms in: `where` names the exact files
//     (or claims, or steps) the risk is about and why each one is on the list;
//   - files: each file the session changed or read, with the kind of change, its worst severity, and the outcome of
//     the idea that last touched it (the treemap's fill and outline);
//   - ideas: each idea with the SWE task it served, the request it answered, its outcome and its worst severity;
//   - claims: the agent's claims, flattened, with how many the log leaves unchecked;
//   - verdict: one line. Never a clean bill of health: unchecked claims are always counted.
// Deterministic. Weights come from SIGNAL in evidence.ts (plus the two review-only kinds below), so every view
// ranks the same way.
import type { Certainty, Idea, Outcome, Session, SweTask } from '@atv/model';
import { splitLines } from './diff.ts';
import { SIGNAL, type ChangedFile, type Claim, type Evidence, type Level, type SignalKind, type TaskEvidence } from './evidence.ts';
import { isDocPath, isTestPath } from './gist.ts';
import { displayPath, type Story } from './story.ts';
import { buildTestMap } from './testmap.ts';
import { buildTestReview } from './testreview.ts';

// ── severity ─────────────────────────────────────────────────────────
// Four levels a reviewer already knows from bug trackers. Each is a band of the fixed signal weights, so the
// order never changes; the words and the help say what to do about it.

export type Severity = 'critical' | 'high' | 'medium' | 'low';
export const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low'];
export const SEVERITY: Record<Severity, { label: string; tone: 'bad' | 'warn' | 'good' | 'neutral'; min: number; help: string }> = {
  critical: { label: 'Critical', tone: 'bad', min: 80, help: 'Broken, or the agent’s summary is wrong. Don’t merge yet.' },
  high: { label: 'High', tone: 'bad', min: 60, help: 'Nothing proves this works. Test it before merging.' },
  medium: { label: 'Medium', tone: 'warn', min: 35, help: 'Reaches further than the agent checked. Read closely.' },
  low: { label: 'Low', tone: 'neutral', min: 0, help: 'Good to know. Won’t block a merge on its own.' },
};
export const severityOf = (weight: number): Severity => (weight >= 80 ? 'critical' : weight >= 60 ? 'high' : weight >= 35 ? 'medium' : 'low');

/** Review-only risks the Evidence cards don't carry: everyday things a reviewer checks, read from paths and diff size. */
export type ReviewKind = 'sensitive-files' | 'large-change' | TestReviewKind;
/** Test risks only the run-by-run results can show (testmap.ts); the others the Evidence signals already cover. */
export type TestReviewKind = 'claim-vs-tests' | 'green-by-test' | 'fewer-tests' | 'mock-subject' | 'untested-change';
const FROM_TESTS: TestReviewKind[] = ['claim-vs-tests', 'green-by-test', 'fewer-tests', 'mock-subject', 'untested-change'];
export const REVIEW_SIGNAL: Record<ReviewKind, { label: string; weight: number }> = {
  'sensitive-files': { label: 'Touches dependencies, config, CI, auth or the database', weight: 50 },
  'large-change': { label: 'A file changed too much to skim', weight: 30 },
  // same weights as TEST_RISK in testmap.ts
  'claim-vs-tests': { label: 'The summary says the tests pass, but some were weakened or skipped', weight: 90 },
  'green-by-test': { label: 'A test passed only after the test itself changed', weight: 75 },
  'fewer-tests': { label: 'A later run had fewer tests or more skips', weight: 70 },
  'mock-subject': { label: 'A mock replaces the code the test checks', weight: 65 },
  'untested-change': { label: 'Changed code that no test in the log checks', weight: 60 },
};
export const signalInfo = (k: SignalKind | ReviewKind) => (k in REVIEW_SIGNAL ? REVIEW_SIGNAL[k as ReviewKind] : SIGNAL[k as SignalKind]);

/** Files whose changes reach past the code: what gets installed, how it builds and deploys, who can log in, what's stored. */
const SENSITIVE: { re: RegExp; why: string }[] = [
  { re: /(^|\/)(package(-lock)?\.json|yarn\.lock|pnpm-lock\.yaml|requirements[^/]*\.txt|pyproject\.toml|poetry\.lock|Pipfile(\.lock)?|Cargo\.(toml|lock)|go\.(mod|sum)|Gemfile(\.lock)?|composer\.(json|lock)|pubspec\.yaml|[^/]+\.csproj|Packages\/manifest\.json|build\.gradle(\.kts)?|pom\.xml)$/i, why: 'Dependency manifest: changes what gets installed.' },
  { re: /(^|\/)(\.github\/workflows\/|\.gitlab-ci\.yml|\.circleci\/|Jenkinsfile|azure-pipelines\.yml)/i, why: 'CI pipeline: changes how every change is checked.' },
  { re: /(^|\/)(Dockerfile[^/]*|docker-compose[^/]*\.ya?ml|[^/]+\.tf|k8s\/|helm\/|Procfile|vercel\.json|netlify\.toml)$/i, why: 'Build or deployment config.' },
  { re: /(^|\/)(\.env[^/]*|[^/]*secrets?[^/]*|[^/]*credentials?[^/]*)$/i, why: 'May hold secrets or environment settings.' },
  { re: /(^|\/)(migrations?\/|[^/]*schema\.(sql|prisma|graphql)$|[^/]+\.prisma$)/i, why: 'Database schema or migration: hard to undo once deployed.' },
  { re: /(^|\/)[^/]*(auth|login|password|passwd|credential|crypto|permission|security|oauth|jwt|rbac)[^/]*$/i, why: 'Authentication or security code.' },
  { re: /(^|\/)(tsconfig[^/]*\.json|vite\.config\.[jt]s|webpack\.config\.[jt]s|babel\.config\.[jt]s|\.eslintrc[^/]*|ProjectSettings\/[^/]+\.asset)$/i, why: 'Project-wide build or tool settings.' },
];
export const sensitiveWhy = (display: string): string | null => SENSITIVE.find((x) => x.re.test(display))?.why ?? null;
/** Lines changed in one file above which reading the diff takes real time. */
export const LARGE_CHANGE = 300;

export type ChangeKind = 'added' | 'modified' | 'deleted' | 'read';

export const CHANGE: Record<ChangeKind, { label: string; help: string }> = {
  added: { label: 'Added', help: 'Created in this session' },
  modified: { label: 'Modified', help: 'Existed before and was changed' },
  deleted: { label: 'Deleted', help: 'Removed by the end of the session' },
  read: { label: 'Only read', help: 'Opened but never changed' },
};

export interface MergeFile {
  path: string;
  display: string;
  change: ChangeKind;
  temporary: boolean; // created and deleted again in this session
  scripted: boolean; // every change came from a command or script, so the diff is reconstructed or unknown
  lines: number | null; // length at the end of the session (or before deletion), when the content is known
  added: number;
  removed: number;
  editIds: string[]; // steps that changed it, in order
  readIds: string[];
  ideaId: string | null; // the idea that last changed it
  outcome: Outcome | null; // that idea's outcome
  undone: boolean; // some of its versions were later reverted
  isTest: boolean;
  queueIds: string[]; // review-queue items that point at it
  severity: Severity | null; // worst item that names this file (items about a whole request don't count)
}

/** One place a risk lands: a file, a claim or a step, with why it is on the list. */
export interface Where {
  path: string | null; // the file, when it is about one
  display: string; // the file's display path, the claim's words or the step's title
  why: string;
  eventIds: string[];
  added?: number;
  removed?: number;
  kind: 'file' | 'claim' | 'step';
}

export interface QueueItem {
  id: string;
  kind: SignalKind | ReviewKind;
  weight: number;
  level: Exclude<Level, 'clear'>;
  severity: Severity;
  label: string; // the signal's fixed wording
  text: string; // what the log shows, for this task
  certainty: Certainty;
  eventIds: string[];
  taskId: string;
  taskIndex: number;
  /** Files the signal is about. For signals about the whole request (claims, no summary) every file it changed. */
  files: string[];
  broad: boolean;
  ideaIds: string[];
  /** The zoomed-in view: exactly which files, claims or steps, and why each one. Empty when the log can't say. */
  where: Where[];
}

export interface MergeIdea {
  idea: Idea;
  taskId: string | null;
  risk: number; // weight of the heaviest queue item touching it; 0 when nothing does
  level: Level;
  severity: Severity | null;
  top: QueueItem | null;
  itemIds: string[];
  files: string[]; // paths
  /** The SWE task the idea served, from its files and the words of its request. A heuristic: always Inferred. */
  swe: { task: SweTask; why: string };
  /** The request it answered, in the person's words (Recorded). */
  request: { index: number; asked: string } | null;
}

export interface MergeClaim {
  claim: Claim;
  taskId: string;
  taskIndex: number;
}

export interface MergeReview {
  files: MergeFile[];
  queue: QueueItem[];
  ideas: MergeIdea[];
  claims: MergeClaim[];
  claimCounts: Record<Claim['status'], number> & { total: number; unchecked: number };
  severityCounts: Record<Severity, number>;
  verdict: { word: string; tone: 'bad' | 'warn' | 'good' | 'neutral'; line: string; sub: string };
  cards: Map<string, TaskEvidence>; // task id → its Evidence card
}

const WHOLE_TASK = new Set<SignalKind | ReviewKind>(['unverified-claims', 'hidden-edits', 'no-report', 'contradicted']);

export const levelOf = (weight: number): Exclude<Level, 'clear'> => (weight >= 75 ? 'blocking' : weight >= 35 ? 'look' : 'low');

const quote = (t: string) => {
  const x = t.replace(/\s+/g, ' ').trim();
  return `“${x.length > 140 ? x.slice(0, 137) + '…' : x}”`;
};
const steps = (seqs: number[]) => {
  const u = [...new Set(seqs)].sort((a, b) => a - b).map((n) => n + 1);
  return u.length === 1 ? `step ${u[0]}` : u.length <= 3 ? `steps ${u.slice(0, -1).join(', ')} and ${u[u.length - 1]}` : `${u.length} steps, the last at step ${u[u.length - 1]}`;
};
const firstLine = (t: string | undefined) => (t || '').split('\n').map((l) => l.trim()).find(Boolean)?.slice(0, 140) ?? '';
/** The line of a failed step's output that says what went wrong: an error or failure line, else the first line with words. */
const errorLine = (t: string | undefined) => {
  const lines = (t || '').split('\n').map((l) => l.trim()).filter((l) => /[a-z]{2}/i.test(l) && !/^[=\-_*#~ ]+[^=\-_*#~]*[=\-_*#~ ]+$/.test(l) || /error|fail/i.test(l));
  return (lines.find((l) => /\b(error|failed|failure|exception|not found|denied|cannot|can't|unable)\b|FAILED|^E\s/i.test(l)) ?? lines[0] ?? '').slice(0, 140);
};

/**
 * Zoom in on one signal: which files (or claims, or steps) it is about, and why each one is on the list. This is what
 * turns "changed 32 files and ran no test" into the 32 files, each with the step that last changed it.
 */
function whereOf(s: Session, te: TaskEvidence, kind: SignalKind, eventIds: string[]): Where[] {
  const seqOf = (id: string) => s.byId.get(id)?.seq ?? -1;
  const lastSeq = (f: ChangedFile) => Math.max(-1, ...f.eventIds.map(seqOf));
  const fileRow = (f: ChangedFile, why: string, ids = f.eventIds): Where => ({ path: f.path, display: f.display, why, eventIds: ids, added: f.added, removed: f.removed, kind: 'file' });
  const byRecency = (fs: ChangedFile[]) => [...fs].sort((a, b) => lastSeq(b) - lastSeq(a));
  // biggest change first: where a reviewer spends the time, and Unity .meta files or folders sink to the bottom
  const bySize = (fs: ChangedFile[]) => [...fs].sort((a, b) => b.added + b.removed - (a.added + a.removed) || lastSeq(b) - lastSeq(a));
  const code = te.changed.filter((f) => !isDocPath(f.display));
  const claimRows = (cs: Claim[]): Where[] => cs.map((c) => ({ path: null, display: quote(c.text), why: c.why, eventIds: c.eventIds, kind: 'claim' }));
  const filesOfEvents = (ids: string[], why: (f: ChangedFile, at: number[]) => string) => {
    const idset = new Set(ids);
    return byRecency(te.changed.filter((f) => f.eventIds.some((x) => idset.has(x)))).map((f) => {
      const at = f.eventIds.filter((x) => idset.has(x)).map(seqOf);
      return fileRow(f, why(f, at), f.eventIds.filter((x) => idset.has(x)));
    });
  };
  const check = te.lastCheck;
  const checkName = check ? firstLine(check.subtitle) || check.title : '';
  switch (kind) {
    case 'contradicted':
      return claimRows(te.claims.filter((c) => c.status === 'contradicted'));
    case 'unverified-claims':
      return claimRows(te.claims.filter((c) => c.status === 'unverified' || c.status === 'partly'));
    case 'hidden-edits':
      return claimRows(te.claims.filter((c) => c.kind === 'file' && c.status === 'unverified' && c.certainty === 'Unknown'));
    case 'check-failed':
      return bySize(code).map((f) => fileRow(f, `Last changed at step ${lastSeq(f) + 1}, before ${checkName || 'the check'} failed at step ${(check?.seq ?? 0) + 1}.`));
    case 'tests-weakened': {
      const out = new Map<string, Where>();
      for (const w of te.weakened) {
        const f = te.changed.find((c) => c.path === w.path);
        const why = w.detail.startsWith(w.display) ? w.detail.slice(w.display.length).replace(/^[:\s]+/, '') : w.detail;
        const had = out.get(w.path);
        if (had) {
          had.why += ' ' + why;
          had.eventIds.push(w.eventId);
        } else out.set(w.path, { path: w.path, display: w.display, why, eventIds: [w.eventId], added: f?.added, removed: f?.removed, kind: 'file' });
      }
      return [...out.values()];
    }
    case 'no-check': {
      const ran = te.checks.length ? te.checks[te.checks.length - 1] : null;
      return bySize(code).map((f) => fileRow(f, ran ? `Last changed at step ${lastSeq(f) + 1}; the last test or build ran before that, at step ${ran.seq + 1}.` : `Last changed at step ${lastSeq(f) + 1}; nothing in this request tested or built it.`));
    }
    case 'edits-after-check':
      return filesOfEvents(eventIds, (_f, at) => `Changed at ${steps(at)}, after the last passing check.`);
    case 'never-passed':
      return filesOfEvents(eventIds, (_f, at) => `Changed at ${steps(at)} while the check kept failing.`);
    case 'abandoned-leftovers':
      return filesOfEvents(eventIds, () => 'Part of an approach the agent gave up on; its changes were still there afterwards.');
    case 'dead-end':
      return filesOfEvents(eventIds, (_f, at) => `Changed at ${steps(at)}, then undone later.`);
    case 'unopened-dependents':
      return te.unopened.flatMap((u) => {
        const f = te.changed.find((c) => c.display === u.file);
        const names = u.dependents.slice(0, 4).join(', ') + (u.dependents.length > 4 ? ` and ${u.dependents.length - 4} more` : '');
        return f ? [fileRow(f, `Imported by ${names}. The agent never opened ${u.dependents.length > 1 ? 'them' : 'it'}.`)] : [];
      });
    case 'unread-edit':
      return byRecency(te.changed.filter((f) => !f.readFirst && f.op === 'edit' && !f.scripted)).map((f) => {
        const first = Math.min(...f.eventIds.map(seqOf));
        return fileRow(f, `Edited at step ${first + 1} without reading it first: the agent changed a file it hadn’t seen.`);
      });
    case 'errors':
      return eventIds.slice(0, 12).flatMap((id) => {
        const e = s.byId.get(id);
        if (!e) return [];
        return [{ path: e.touches[0]?.path ?? null, display: `Step ${e.seq + 1}: ${e.title}`, why: errorLine(e.output) || 'Ended in an error.', eventIds: [id], kind: 'step' as const }];
      });
    case 'no-report':
      return [];
  }
  return [];
}

/** The SWE task an idea served, from its files first (they are Recorded) and then the words of its request. */
export function sweTaskOf(files: string[], words: string): { task: SweTask; why: string } {
  const code = files.filter((f) => !isDocPath(f));
  const t = words.toLowerCase();
  const hit = (re: RegExp) => t.match(re)?.[0];
  if (files.length && code.length === 0) return { task: 'docs', why: 'Every file it changed is documentation.' };
  if (code.length && code.every((f) => isTestPath(f))) return { task: 'test', why: 'Every file it changed is a test.' };
  if (code.length && code.every((f) => sensitiveWhy(f) && !/auth|login|password|passwd|credential|crypto|permission|security|oauth|jwt|rbac/i.test(f))) return { task: 'setup', why: 'It only changed dependency, build or config files.' };
  let w = hit(/\b(fix(e[sd])?|bugs?|errors?|crash(es|ed)?|broken|fail(s|ed|ing)?|issues?|regression|wrong|doesn[’']?t work)\b/);
  if (w) return { task: 'debug', why: `The request talks about a problem (“${w}”).` };
  w = hit(/\b(refactor\w*|renam\w*|clean ?up|extract\w*|reorgani[sz]\w*|restructur\w*|simplif\w*|dedup\w*|split up)\b/);
  if (w) return { task: 'refactor', why: `The request asks to restructure code (“${w}”).` };
  w = hit(/\b(migrat\w*|upgrad\w*|port(ing)? to|switch(ing)? to|move to)\b/);
  if (w) return { task: 'migration', why: `The request asks to move to something new (“${w}”).` };
  w = hit(/\b(tests?|coverage|specs?)\b/);
  if (w && code.filter((f) => isTestPath(f)).length * 2 > code.length) return { task: 'test', why: `The request is about tests (“${w}”), and it changed test files.` };
  w = hit(/\b(readme|docs?|documentation|comments?)\b/);
  if (w && files.some((f) => isDocPath(f))) return { task: 'docs', why: `The request is about docs (“${w}”).` };
  return { task: 'feature', why: 'Changed code; the request reads as new behaviour, with no bug or cleanup wording.' };
}

export function buildMergeReview(s: Session, story: Story, ev: Evidence): MergeReview {
  const chapterById = new Map(s.chapters.map((c) => [c.id, c]));
  const ideaById = new Map(s.ideas.map((i) => [i.id, i]));
  const ideaOfEvent = new Map<string, string>();
  for (const i of s.ideas) for (const cid of i.chapterIds) for (const eid of chapterById.get(cid)?.eventIds || []) ideaOfEvent.set(eid, i.id);
  const taskOfIdea = (i: Idea): string | null => {
    for (const cid of i.chapterIds) for (const eid of chapterById.get(cid)?.eventIds || []) {
      const t = story.taskOfEvent.get(eid);
      if (t) return t;
    }
    return null;
  };
  const ideasOf = (te: TaskEvidence, eventIds: string[], files: Set<string>) => [
    ...new Set([
      ...eventIds.map((id) => ideaOfEvent.get(id)).filter((x): x is string => !!x),
      ...s.ideas.filter((i) => taskOfIdea(i) === te.task.id && i.files.some((f) => files.has(f.path))).map((i) => i.id),
    ]),
  ];

  // ── the queue: one item per signal ──
  const queue: QueueItem[] = [];
  const push = (te: TaskEvidence, kind: SignalKind | ReviewKind, text: string, certainty: Certainty, eventIds: string[], files: string[], broad: boolean, where: Where[]) => {
    const { label, weight } = signalInfo(kind);
    const ideaIds = ideasOf(te, eventIds, new Set(files));
    queue.push({ id: `${te.task.id}:${kind}`, kind, weight, level: levelOf(weight), severity: severityOf(weight), label, text, certainty, eventIds, taskId: te.task.id, taskIndex: te.task.index, files, broad, ideaIds, where });
  };
  for (const te of ev.tasks) {
    const taskFiles = te.changed.map((f) => f.path);
    for (const g of te.signals) {
      const where = whereOf(s, te, g.kind, g.eventIds);
      let files = [...new Set(g.eventIds.flatMap((id) => s.byId.get(id)?.versions.map((v) => v.path) || []))];
      const named = where.filter((w) => w.kind === 'file' && w.path).map((w) => w.path!);
      if (g.kind === 'unopened-dependents' || g.kind === 'unread-edit' || g.kind === 'no-check' || g.kind === 'check-failed' || g.kind === 'tests-weakened') files = named;
      // signals about the request as a whole (its claims, its summary) point at every file it changed
      const broad = !files.length && WHOLE_TASK.has(g.kind);
      if (broad) files = taskFiles;
      push(te, g.kind, g.text, g.certainty, g.eventIds, files, broad, where);
    }
    // review-only risks: what a reviewer checks first in any diff, whatever the log says about tests
    const sensitive = te.changed.map((f) => ({ f, why: sensitiveWhy(f.display) })).filter((x) => x.why);
    if (sensitive.length) {
      const where = sensitive.map(({ f, why }): Where => ({ path: f.path, display: f.display, why: why!, eventIds: f.eventIds, added: f.added, removed: f.removed, kind: 'file' }));
      push(te, 'sensitive-files', `${sensitive.length} changed file${sensitive.length > 1 ? 's' : ''} reach past the code: ${sensitive.slice(0, 3).map((x) => x.f.display.split(/[\\/]/).pop()).join(', ')}${sensitive.length > 3 ? ` and ${sensitive.length - 3} more` : ''}.`, 'Derived', sensitive.flatMap((x) => x.f.eventIds), sensitive.map((x) => x.f.path), false, where);
    }
    const large = te.changed.filter((f) => f.added + f.removed >= LARGE_CHANGE).sort((a, b) => b.added + b.removed - (a.added + a.removed));
    if (large.length) {
      const where = large.map((f): Where => ({ path: f.path, display: f.display, why: `${f.added + f.removed} lines changed (+${f.added} −${f.removed})${f.op === 'create' ? ' in a new file' : ''}. Read it in parts, or ask for a smaller change.`, eventIds: f.eventIds, added: f.added, removed: f.removed, kind: 'file' }));
      push(te, 'large-change', `${large.length} file${large.length > 1 ? 's' : ''} with ${LARGE_CHANGE}+ lines changed, the largest ${large[0].display.split(/[\\/]/).pop()} (+${large[0].added} −${large[0].removed}).`, 'Derived', large.flatMap((f) => f.eventIds), large.map((f) => f.path), false, where);
    }
  }
  // test risks only the run-by-run results show (a test passing only after its own edit, a shrinking suite, a mock over
  // the code under test, code no test checks): one item per kind per request, each instance a row
  const tr = buildTestReview(s);
  const tm = buildTestMap(s, tr, null);
  const teOfEvent = (id: string) => {
    const t = story.taskOfEvent.get(id);
    return t ? teById.get(t) : undefined;
  };
  const teById = new Map(ev.tasks.map((t) => [t.task.id, t]));
  const groups = new Map<string, { te: TaskEvidence; kind: TestReviewKind; rows: Where[]; eventIds: string[]; files: string[] }>();
  for (const x of tm.risks) {
    const kind = x.kind as TestReviewKind;
    if (!FROM_TESTS.includes(kind)) continue;
    const ids = [...x.eventIds, ...x.editIds.map((id) => tr.byId.get(id)?.eventId ?? '')].filter(Boolean);
    const pathsOf = (evIds: string[]) => [...new Set(evIds.flatMap((id) => s.byId.get(id)?.versions.map((v) => v.path) ?? []))];
    const add = (te: TaskEvidence | undefined, row: Where, evIds: string[], paths: string[]) => {
      if (!te) return;
      const g = groups.get(`${te.task.id}:${kind}`) ?? { te, kind, rows: [], eventIds: [], files: [] };
      g.rows.push(row);
      g.eventIds.push(...evIds);
      g.files.push(...paths);
      groups.set(`${te.task.id}:${kind}`, g);
    };
    if (kind === 'untested-change') {
      // one row per file, under the request that changed it
      for (const p of pathsOf(ids)) {
        const mine = ids.filter((id) => s.byId.get(id)?.versions.some((v) => v.path === p));
        const tes = [...new Set(mine.map(teOfEvent).filter((t): t is TaskEvidence => !!t))];
        for (const te of tes) {
          const own = mine.filter((id) => teOfEvent(id) === te);
          add(te, { path: p, display: displayPath(s, p).split(/[\\/]/).pop()!, why: 'No test file in the log imports it or is named after it.', eventIds: own, kind: 'file' }, own, [p]);
        }
      }
      continue;
    }
    const paths = [...new Set([...x.editIds.map((id) => tr.byId.get(id)?.path), ...pathsOf(ids)].filter((p): p is string => !!p))];
    const subject = x.rowIds.length === 1 ? (tr.rows.find((r) => r.id === x.rowIds[0])?.name ?? '') : x.areas.join(', ');
    add(ids.map(teOfEvent).find(Boolean), { path: paths[0] ?? null, display: subject || x.label, why: x.text, eventIds: ids, kind: paths.length ? 'file' : 'step' }, ids, paths);
  }
  for (const g of groups.values()) {
    const n = g.rows.length;
    const names = g.rows.slice(0, 3).map((w) => w.display).join(', ') + (n > 3 ? ` and ${n - 3} more` : '');
    const text =
      g.kind === 'green-by-test' ? `${n} test${n > 1 ? 's' : ''} passed only after ${n > 1 ? 'their' : 'its'} own test changed: ${names}.`
      : g.kind === 'untested-change' ? `No test in the log checks ${names}.`
      : g.kind === 'mock-subject' ? `A mock stands in for the code under test: ${names}.`
      : g.rows[0].why;
    push(g.te, g.kind, text, g.kind === 'fewer-tests' ? 'Recorded' : 'Derived', [...new Set(g.eventIds)], [...new Set(g.files)], false, g.rows);
  }
  queue.sort((a, b) => b.weight - a.weight || a.taskIndex - b.taskIndex);

  // ── files ──
  const files: MergeFile[] = [];
  for (const f of s.files) {
    const vers = f.versions.filter((v) => v.kind !== 'baseline');
    const readIds = f.readIds;
    if (!vers.length && !readIds.length) continue;
    const last = vers[vers.length - 1];
    const deleted = last?.kind === 'delete';
    const created = f.created || vers[0]?.kind === 'create';
    const change: ChangeKind = !vers.length ? 'read' : deleted ? 'deleted' : created ? 'added' : 'modified';
    const known = [...f.versions].reverse().find((v) => v.content != null && v.kind !== 'delete');
    const ideaId = [...vers].reverse().find((v) => v.ideaId)?.ideaId ?? null;
    files.push({
      path: f.path,
      display: displayPath(s, f.path),
      change,
      temporary: deleted && created,
      scripted: vers.length > 0 && vers.every((v) => v.content == null && (v.approx || v.kind === 'shell' || v.sideEffect)),
      lines: known?.content != null ? splitLines(known.content).length : null,
      added: vers.reduce((n, v) => n + v.added, 0),
      removed: vers.reduce((n, v) => n + v.removed, 0),
      editIds: [...new Set(vers.map((v) => v.eventId).filter((x): x is string => !!x))],
      readIds,
      ideaId,
      outcome: ideaId ? (ideaById.get(ideaId)?.outcome ?? null) : null,
      undone: vers.some((v) => v.deadEnd),
      isTest: isTestPath(displayPath(s, f.path)),
      queueIds: [],
      severity: null,
    });
  }
  const fileByPath = new Map(files.map((f) => [f.path, f]));
  for (const q of queue)
    for (const p of q.files) {
      const mf = fileByPath.get(p);
      if (!mf) continue;
      mf.queueIds.push(q.id);
      // queue is riskiest first, so the first item that names a file sets its severity
      if (!q.broad && !mf.severity) mf.severity = q.severity;
    }

  // ── ideas ──
  const ideas: MergeIdea[] = s.ideas.map((idea) => {
    const items = queue.filter((q) => q.ideaIds.includes(idea.id));
    const top = items[0] ?? null;
    const taskId = taskOfIdea(idea);
    const te = taskId ? teById.get(taskId) : undefined;
    const paths = idea.files.map((f) => f.display);
    return {
      idea,
      taskId,
      risk: top?.weight ?? 0,
      level: top ? top.level : 'clear',
      severity: top ? top.severity : null,
      top,
      itemIds: items.map((q) => q.id),
      files: idea.files.map((f) => f.path),
      swe: sweTaskOf(paths, [te?.asked, idea.title, idea.summary].filter(Boolean).join('\n')),
      request: te ? { index: te.task.index, asked: te.asked } : null,
    };
  });

  // ── claims ──
  const claims: MergeClaim[] = ev.tasks.flatMap((te) => te.claims.map((claim) => ({ claim, taskId: te.task.id, taskIndex: te.task.index })));
  const count = (st: Claim['status']) => claims.filter((c) => c.claim.status === st).length;
  const claimCounts = { verified: count('verified'), partly: count('partly'), unverified: count('unverified'), contradicted: count('contradicted'), stale: count('stale'), total: claims.length, unchecked: count('unverified') };
  const severityCounts = { critical: 0, high: 0, medium: 0, low: 0 } as Record<Severity, number>;
  for (const q of queue) severityCounts[q.severity]++;

  // ── verdict ──
  const unchecked = claimCounts.unchecked + claimCounts.partly;
  const tail = claims.length ? `${unchecked} of ${claims.length} claim${claims.length === 1 ? '' : 's'} the log can’t fully confirm.` : ev.tasks.length ? 'The agent made no claims the log could check.' : '';
  const worst = SEVERITIES.find((k) => severityCounts[k] > 0);
  const lead = worst ? queue.find((q) => q.severity === worst)! : null;
  const more = (k: Severity) => (severityCounts[k] > 1 ? `, and ${severityCounts[k] - 1} more ${SEVERITY[k].label.toLowerCase()} risk${severityCounts[k] > 2 ? 's' : ''}` : '');
  const verdict: MergeReview['verdict'] = !ev.tasks.length
    ? { word: 'Nothing to merge', tone: 'neutral', line: 'The agent only answered questions. No code changed.', sub: tail }
    : worst === 'critical'
      ? { word: 'Not yet', tone: 'bad', line: `${lead!.label}${more('critical')}.`, sub: tail }
      : worst === 'high'
        ? { word: 'Review first', tone: 'bad', line: `No critical risks, but ${lead!.label.toLowerCase()}${more('high')}.`, sub: tail }
        : worst === 'medium'
          ? { word: 'After a look', tone: 'warn', line: `No critical or high risks. Start with: ${lead!.label.toLowerCase()}${more('medium')}.`, sub: tail }
          : { word: 'As far as the log shows', tone: 'good', line: 'Only low risks. That is not the same as the code being correct.', sub: tail };

  return { files, queue, ideas, claims, claimCounts, severityCounts, verdict, cards: new Map(ev.tasks.map((t) => [t.task.id, t])) };
}
