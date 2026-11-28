// Normalized events → a fully analyzed Session. Reads only @atv/model shapes: the vendor format was handled by
// @atv/ingest, so nothing here knows which agent wrote the log.
import type { Category, Session, SessionStats } from '@atv/model';
import { ingest, type IngestedLog, type IngestOptions, type SourceInfo } from '@atv/ingest';
import { buildFileHistories } from './files.ts';
import { detectFindings } from './findings.ts';
import { buildChapters, isAction, linkReasons } from './chapters.ts';
import { buildIdeas, linkRequirements } from './ideas.ts';

/** Ingest and analyze in one call: what the web app, scripts and tests use. */
export function buildSession(text: string, src: SourceInfo, key: string, opts?: IngestOptions): Session {
  return analyzeSession(ingest(text, src, opts), key);
}

export function analyzeSession(log: IngestedLog, key: string): Session {
  const parsed = log;
  const src = log.source;
  const health = log.health;
  const events = log.events;

  const files = buildFileHistories(events, parsed.seen, parsed.cwd, key);
  linkReasons(events);
  const findings = detectFindings(events, files);
  const { chapters, goals } = buildChapters(events, files);
  const ideas = buildIdeas(chapters, events, goals);
  // versions remember which idea they serve
  const chapterIdea = new Map(chapters.map((c) => [c.id, c.ideaId]));
  for (const f of files) for (const v of f.versions) if (v.chapterId) v.ideaId = chapterIdea.get(v.chapterId);
  const prompts = events.filter((e) => e.category === 'prompt');
  const requirements = linkRequirements(prompts, ideas, chapters, events);

  // pre/post content hash per file each step changed (blueprint span shape; Derived)
  const byPath = new Map(files.map((f) => [f.path, f]));
  for (const e of events) {
    e.hashes = e.versions.map(({ path, v }) => {
      const vs = byPath.get(path)?.versions || [];
      const i = vs.findIndex((x) => x.v === v);
      const post = vs[i];
      const pre = i > 0 ? vs[i - 1] : undefined;
      return { path, pre: pre?.hash ?? null, post: post && post.kind !== 'delete' ? post.hash : null };
    });
  }

  const byId = new Map(events.map((e) => [e.id, e]));
  const ts = events.map((e) => e.ts).filter((t): t is number => t != null);
  const session: Session = {
    key,
    source: { name: src.name, size: src.size, origin: src.origin },
    adapter: log.adapter,
    agent: parsed.agent,
    harness: src.harness || parsed.harness,
    model: parsed.model,
    title: src.title || parsed.title || src.name,
    cwd: parsed.cwd,
    startedAt: ts.length ? Math.min(...ts) : null,
    endedAt: ts.length ? Math.max(...ts) : null,
    events,
    byId,
    files: files.sort((a, b) => b.editCount - a.editCount || a.display.localeCompare(b.display)),
    chapters,
    ideas,
    goals,
    findings,
    requirements,
    health,
    stats: {} as SessionStats,
    usage: parsed.usage || [],
    recordedCost: parsed.recordedCost,
    plan: parsed.plan,
    loadedContext: parsed.loadedContext,
  };
  session.stats = computeStats(session);
  return session;
}

function computeStats(s: Session): SessionStats {
  const counts: Partial<Record<Category, number>> = {};
  for (const e of s.events) counts[e.category] = (counts[e.category] || 0) + 1;
  const tests = s.events.filter((e) => e.category === 'test' && e.testResult);
  const changed = s.files.filter((f) => f.versions.some((v) => v.kind !== 'baseline' && !v.sideEffect && (v.kind !== 'shell' || v.content != null)));
  const byCommands = s.files.filter((f) => f.editCount > 0 && !changed.includes(f));
  let active = 0;
  let prev: number | null = null;
  for (const e of s.events) {
    if (e.ts == null) continue;
    if (prev != null && e.ts > prev) active += Math.min(e.ts - prev, 5 * 60000);
    prev = e.ts;
  }
  return {
    durationMs: s.startedAt != null && s.endedAt != null ? s.endedAt - s.startedAt : null,
    activeMs: s.startedAt != null ? active : null,
    actions: s.events.filter(isAction).length,
    filesChanged: changed.length,
    filesChangedByCommands: byCommands.length,
    filesRead: s.files.filter((f) => f.readIds.length && !f.editCount).length,
    added: changed.reduce((n, f) => n + f.versions.reduce((m, v) => m + (v.kind === 'baseline' ? 0 : v.added), 0), 0),
    removed: changed.reduce((n, f) => n + f.versions.reduce((m, v) => m + (v.kind === 'baseline' ? 0 : v.removed), 0), 0),
    testsPassed: tests.filter((t) => t.testResult === 'pass').length,
    testsFailed: tests.filter((t) => t.testResult === 'fail').length,
    errors: s.events.filter((e) => e.status === 'error').length,
    deadEnds: s.findings.filter((f) => f.kind === 'dead-end').length,
    loops: s.findings.filter((f) => f.kind === 'fix-loop' || f.kind === 'retry').length,
    lastTest: tests.length ? tests[tests.length - 1].testResult! : null,
    counts,
  };
}
