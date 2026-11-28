// @atv/profile: what kind of work a session was, as task tags the views can read.
//
//   Session ──► toTrajectory (ATIF) ──┐
//          └──► sessionFacts ─────────┴──► buildDigest ──► Claude (server, opt-in) ──► parseProfile ──► profileAnnotations
//                                                     (requests split from messages; every agent step labelled)     └─► signals.tasks
// No network here: the server (server/profile.mjs) makes the API call with the prompt and schema from this package.
import type { AtifTrajectory, Session, SessionFacts } from '@atv/model';
import { toTrajectory } from '@atv/ingest';
import { buildTestReview, displayPath, type Story } from '@atv/evidence';
import { buildDigest, type DigestFile, type ProfileDigest } from './digest.ts';
import { fileKind, sessionFacts } from './facts.ts';

export * from './taxonomy.ts';
export * from './facts.ts';
export * from './digest.ts';
export * from './prompt.ts';
export * from './annotations.ts';

/** Everything the profiler needs from one analyzed session. */
export function profileInputs(s: Session, story: Story, opts: { maxChars?: number } = {}): { facts: SessionFacts; digest: ProfileDigest; trajectory: AtifTrajectory } {
  const facts = sessionFacts(s, story, buildTestReview(s));
  const files: DigestFile[] = s.files
    .filter((f) => f.editCount > 0 && f.versions.some((v) => v.eventId && !v.sideEffect))
    .map((f) => {
      const own = f.versions.filter((v) => v.eventId && !v.sideEffect);
      const path = displayPath(s, f.path);
      return { path, kind: fileKind(path), added: own.reduce((n, v) => n + v.added, 0), removed: own.reduce((n, v) => n + v.removed, 0), created: f.created, deleted: f.deleted, edits: f.editCount };
    });
  const trajectory = toTrajectory(s);
  const digest = buildDigest(trajectory, facts, { files, maxChars: opts.maxChars });
  return { facts, digest, trajectory };
}
