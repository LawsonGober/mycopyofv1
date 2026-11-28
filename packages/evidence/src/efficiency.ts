// Efficiency: what the session's tokens, money and time bought.
//   • Per request: cost, tokens and active time against the code it produced and how much of that code survived.
//   • Where the effort went: each model call is filed under new work, fixing bugs, abandoned approaches or answering
//     questions, by the step it belongs to.
//   • Bugs: each error the agent's changes most likely caused, when it surfaced, who found it (a check or you), and
//     what fixing it cost.
// Cost and token counts come from sessionCost (Recorded tokens × list price). Code kept is Derived by comparing
// each request's added lines with the files at the end of the session. Which change caused a bug is a ranking.
import type { Session } from '@atv/model';
import type { SessionCost } from './cost.ts';
import type { DecisionTree } from './decisions.ts';
import { lineDiff, splitLines } from './diff.ts';
import type { ErrorModel, ErrorThread } from './errors.ts';
import { isDocPath } from './gist.ts';
import type { Story, Task } from './story.ts';

export type Bucket = 'new' | 'fixing' | 'abandoned' | 'questions';
export const BUCKET: Record<Bucket, { label: string; help: string }> = {
  new: { label: 'New work', help: 'Building what you asked for' },
  fixing: { label: 'Fixing bugs', help: 'From a failure (or your report) until it was fixed' },
  abandoned: { label: 'Abandoned approaches', help: 'Work on approaches it later gave up' },
  questions: { label: 'Answering questions', help: 'Requests it answered without changing code' },
};

export interface RequestRow {
  task: Task;
  cost: number;
  tokens: number;
  calls: number;
  activeMs: number;
  written: number; // lines added (excluding docs)
  removed: number;
  kept: number; // added lines still in the files at the end
  bugsCaused: string[]; // error ids most likely introduced by this request's changes
  bugsFound: string[]; // errors that surfaced during it
}

export interface BugRow {
  t: ErrorThread;
  causedIn?: Task; // the request whose change ranks first as the cause
  foundBy: 'check' | 'you';
  foundSeq: number;
  fixedSeq?: number;
  timeToFixMs: number | null;
  costToFix: number;
  tokensToFix: number;
  attempts: number;
}

export interface Efficiency {
  rows: RequestRow[];
  buckets: Record<Bucket, { cost: number; tokens: number; ms: number; calls: number }>;
  bugs: BugRow[];
  totals: { cost: number; tokens: number; activeMs: number; written: number; kept: number; removed: number };
}

export function buildEfficiency(s: Session, story: Story, tree: DecisionTree, errors: ErrorModel, cost: SessionCost): Efficiency {
  const seqOf = (id?: string) => (id ? (s.byId.get(id)?.seq ?? -1) : -1);
  const taskOfSeq = (seq: number) => story.tasks.find((t) => t.startSeq <= seq && seq <= t.endSeq);

  // ranges of steps by what they were for
  const abandoned: [number, number][] = [...tree.byId.values()].filter((d) => d.inAbandoned).map((d) => [d.startSeq, d.endSeq]);
  // where fixing a problem ends: when it passes again; for a bug you reported, the end of the request you last
  // reported it in (the agent's answer to it); otherwise the last attempt at it
  const fixEnd = (t: ErrorModel['threads'][number]) =>
    t.fixedAt?.seq ?? (t.kind === 'reported' ? Math.max(...t.occurrences.map((o) => story.tasks.find((x) => x.id === story.taskOfEvent.get(o.eventId))?.endSeq ?? o.seq)) : t.attempts.length ? t.attempts[t.attempts.length - 1].seqTo : t.occurrences[0].seq);
  const fixing: [number, number][] = [];
  for (const t of errors.threads) fixing.push([t.occurrences[0].seq, fixEnd(t)]);
  const inAny = (rs: [number, number][], seq: number) => rs.some(([a, b]) => seq >= a && seq <= b);
  const bucketOf = (seq: number): Bucket => {
    if (inAny(abandoned, seq)) return 'abandoned';
    if (inAny(fixing, seq)) return 'fixing';
    if (taskOfSeq(seq)?.answerOnly) return 'questions';
    return 'new';
  };

  const buckets: Efficiency['buckets'] = { new: { cost: 0, tokens: 0, ms: 0, calls: 0 }, fixing: { cost: 0, tokens: 0, ms: 0, calls: 0 }, abandoned: { cost: 0, tokens: 0, ms: 0, calls: 0 }, questions: { cost: 0, tokens: 0, ms: 0, calls: 0 } };
  const perTask = new Map<string, { cost: number; tokens: number; calls: number }>();
  for (const c of cost.calls) {
    const seq = seqOf(c.eventId);
    const b = bucketOf(seq);
    buckets[b].cost += c.total ?? 0;
    buckets[b].tokens += c.prompt + c.output;
    buckets[b].calls++;
    if (c.taskId) {
      const x = perTask.get(c.taskId) || { cost: 0, tokens: 0, calls: 0 };
      x.cost += c.total ?? 0;
      x.tokens += c.prompt + c.output;
      x.calls++;
      perTask.set(c.taskId, x);
    }
  }
  // active time: gaps between consecutive events, capped at five minutes, filed like the calls
  const active = new Map<string, number>();
  for (let i = 1; i < s.events.length; i++) {
    const a = s.events[i - 1];
    const b = s.events[i];
    if (a.ts == null || b.ts == null || b.ts <= a.ts) continue;
    const gap = Math.min(b.ts - a.ts, 5 * 60000);
    const tid = story.taskOfEvent.get(b.id);
    if (tid) active.set(tid, (active.get(tid) || 0) + gap);
    buckets[bucketOf(b.seq)].ms += gap;
  }

  // lines written and kept, per request: the request's changes compared with each file at the end
  const finalOf = new Map(s.files.map((f) => [f.path, [...f.versions].reverse().find((v) => v.kind !== 'disk' && v.kind !== 'between')]));
  const written = new Map<string, { written: number; kept: number; removed: number }>();
  for (const f of s.files) {
    if (isDocPath(f.path)) continue;
    const end = finalOf.get(f.path);
    const endLines = end?.content != null && end.kind !== 'delete' ? count(splitLines(end.content)) : end?.kind === 'delete' ? new Map<string, number>() : null;
    for (const t of story.tasks) {
      const vs = f.versions.filter((v) => v.eventId && v.seq >= t.startSeq && v.seq <= t.endSeq && v.kind !== 'baseline' && !v.sideEffect);
      if (!vs.length) continue;
      const before = f.versions[vs[0].v - 1];
      const after = vs[vs.length - 1];
      const w = written.get(t.id) || { written: 0, kept: 0, removed: 0 };
      if (after.content != null && (before?.content != null || vs[0].kind === 'create')) {
        const d = lineDiff(before?.content ?? '', after.content);
        const add = d.filter((l) => l.t === '+' && l.text.trim()).map((l) => l.text.trim());
        w.written += add.length;
        w.removed += d.filter((l) => l.t === '-' && l.text.trim()).length;
        if (endLines) {
          const pre = count(splitLines(before?.content ?? ''));
          const used = new Map<string, number>();
          for (const l of add) {
            const u = used.get(l) || 0;
            if ((endLines.get(l) || 0) - (pre.get(l) || 0) - u > 0) {
              w.kept++;
              used.set(l, u + 1);
            }
          }
        } else w.kept += add.length; // the end state is unknown: don't count it as lost
      } else {
        const add = vs.reduce((n, v) => n + v.added, 0);
        w.written += add;
        w.kept += add;
        w.removed += vs.reduce((n, v) => n + v.removed, 0);
      }
      written.set(t.id, w);
    }
  }

  // bugs: which request's change most likely caused each, and what fixing it took
  const bugs: BugRow[] = [];
  for (const t of errors.threads) {
    // the same bar as the Errors view: only a suspect that clearly stands out counts as the cause
    const causedIn = t.introduced ? taskOfSeq(t.introduced.seq) : undefined;
    const fixedSeq = t.fixedAt?.seq;
    const firstTs = t.occurrences[0].ts;
    const fixTs = t.fixedAt?.ts ?? null;
    let c = 0;
    let tk = 0;
    // the same stretch as "Fixing bugs" in the effort split, so a reported bug isn't costed at $0
    const end = fixEnd(t);
    for (const call of cost.calls) {
      const seq = seqOf(call.eventId);
      if (seq >= t.occurrences[0].seq && seq <= end) {
        c += call.total ?? 0;
        tk += call.prompt + call.output;
      }
    }
    bugs.push({ t, causedIn, foundBy: t.kind === 'reported' ? 'you' : 'check', foundSeq: t.occurrences[0].seq, fixedSeq, timeToFixMs: firstTs != null && fixTs != null ? fixTs - firstTs : null, costToFix: c, tokensToFix: tk, attempts: t.attempts.length });
  }

  const rows: RequestRow[] = story.tasks.map((t) => {
    const p = perTask.get(t.id) || { cost: 0, tokens: 0, calls: 0 };
    const w = written.get(t.id) || { written: 0, kept: 0, removed: 0 };
    return {
      task: t,
      ...p,
      activeMs: active.get(t.id) || 0,
      written: w.written,
      removed: w.removed,
      kept: Math.min(w.kept, w.written),
      bugsCaused: bugs.filter((b) => b.causedIn?.id === t.id).map((b) => b.t.id),
      bugsFound: bugs.filter((b) => taskOfSeq(b.foundSeq)?.id === t.id).map((b) => b.t.id),
    };
  });

  const totals = {
    cost: cost.cost.total,
    tokens: cost.tokens.total,
    activeMs: rows.reduce((n, r) => n + r.activeMs, 0),
    written: rows.reduce((n, r) => n + r.written, 0),
    kept: rows.reduce((n, r) => n + r.kept, 0),
    removed: rows.reduce((n, r) => n + r.removed, 0),
  };
  return { rows, buckets, bugs, totals };
}

function count(lines: string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const l of lines) {
    const k = l.trim();
    if (k) m.set(k, (m.get(k) || 0) + 1);
  }
  return m;
}
