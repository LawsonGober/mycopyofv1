// A period of a session: the steps between two points the developer picked on "What happened?", analyzed as if they
// were the whole log, so every other page can look at just that stretch of a very large session.
//
// Steps are renumbered from 1 inside the period (the analysis indexes steps by position); `Session.scope` keeps the
// offset, so the shell can say where the period sits in the whole session. Files changed before the period start
// from what the period itself shows of them. Token usage is kept for the model calls that made the period's steps.
import type { IngestedLog } from '@atv/ingest';
import type { TraceEvent } from '@atv/model';

export interface Period {
  /** First and last step of the period, as positions in the whole session (0-based seq). */
  from: number;
  to: number;
}

/**
 * The part of an ingested log inside `p`. Takes a freshly ingested log (analysis changes events in place), so ingest the
 * text again rather than reusing a log a session was already built from.
 */
export function scopeLog(log: IngestedLog, p: Period): IngestedLog {
  const total = log.events.length;
  const from = Math.max(0, Math.min(p.from, total - 1));
  const to = Math.max(from, Math.min(p.to, total - 1));
  const events: TraceEvent[] = log.events.slice(from, to + 1);
  events.forEach((e, i) => (e.seq = i));
  const ids = new Set(events.map((e) => e.id));
  // a background shell started before the period has nothing to wait for inside it
  for (const e of events) if (e.waitsFor && !events.some((x) => x.backgroundId === e.waitsFor)) delete e.waitsFor;

  const messages = new Set(events.map((e) => e.messageId).filter((m): m is string => !!m));
  const stamps = events.map((e) => e.ts).filter((t): t is number => t != null);
  const t0 = stamps.length ? Math.min(...stamps) : null;
  const t1 = stamps.length ? Math.max(...stamps) : null;
  const usage = (log.usage ?? []).filter((u) => (u.messageId ? messages.has(u.messageId) : u.ts != null && t0 != null && t1 != null && u.ts >= t0 && u.ts <= t1));

  const seen = new Map([...log.seen].filter(([id]) => ids.has(id)));
  return {
    ...log,
    events,
    usage,
    seen,
    recordedCost: undefined, // the harness's figure is for the whole session
    health: { ...log.health, notes: [...log.health.notes] },
  };
}
