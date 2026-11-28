// @atv/ingest: the only package that reads vendor log formats.
export { ADAPTERS, detectFormat, ingest, type IngestedLog, type IngestOptions, type SourceInfo } from './ingest.ts';
export type { Adapter, RawRecord } from './adapter.ts';
export { skipReport, type SkipReport } from './health.ts';
export { redactHome } from './redact.ts';
export { headerSize, imageRef, imagesIn } from './images.ts';
export type { ParsedLog } from './events.ts';
// Format-neutral helpers the evidence layer shares (paths, prose, hashing, shell classification).
export * from './util.ts';
export { analyzeShell, backgroundIdOf, commandOf, looksTruncated, testVerdict, unwrapShell, type ShellInfo, type ShellKind } from './shell.ts';
// ATIF (Harbor's trajectory interchange format): export a session, and check any trajectory against the spec's rules.
export { toTrajectory, type TrajectoryOptions, type TrajectorySource } from './atif/export.ts';
export { validateTrajectory } from './atif/validate.ts';
// Knowledge files (CLAUDE.md, AGENTS.md, Claude Code's memory folder): where they live and how they are laid out.
export { claudeInstructions, claudeProjectSlug, codexInstructions, indexedMemories, knowledgeFileOf, parseMemoryNote, slugMatches, type KnowledgeFile, type MemoryNote } from './knowledge.ts';
