// The words every view uses for certainty, claims and outcomes. One table, so lenses differ in arrangement,
// not vocabulary. Status is always written as a word; colour (the tone) only reinforces it.
import type { Certainty, ClaimStatus, Outcome, Provenance } from './types.ts';

export type Tone = 'good' | 'bad' | 'warn' | 'neutral';

export const CERTAINTY: Record<Certainty, { label: Certainty; help: string }> = {
  Recorded: { label: 'Recorded', help: 'Straight from the log: an edit, read, command, test result, or the agent’s own words quoted.' },
  Derived: { label: 'Derived', help: 'Computed deterministically from recorded facts: diffs, hashes, call graphs, list-price cost.' },
  Inferred: { label: 'Inferred', help: 'A heuristic or model reading of the agent’s text. It can be wrong; never treat it as fact.' },
  Unknown: { label: 'Unknown', help: 'The log does not say.' },
};

export const CLAIM: Record<ClaimStatus, { label: string; tone: Tone; help: string }> = {
  verified: { label: 'Verified', tone: 'good', help: 'The log shows evidence that backs the claim.' },
  partly: { label: 'Partly true', tone: 'warn', help: 'Some of the claim is backed by the log; some is not.' },
  unverified: { label: 'Unverified', tone: 'neutral', help: 'Nothing in the log checks this claim either way.' },
  contradicted: { label: 'Contradicted', tone: 'bad', help: 'The log shows evidence against the claim.' },
  stale: { label: 'Stale', tone: 'warn', help: 'The evidence predates a later edit to the same code.' },
};

export const OUTCOME: Record<Outcome, { label: string; long: string; tone: Tone }> = {
  verified: { label: 'Verified', long: 'A check passed after these changes', tone: 'good' },
  failed: { label: 'Failed check', long: 'The next check after these changes failed', tone: 'bad' },
  reverted: { label: 'Undone', long: 'These changes were later reverted: a dead end', tone: 'warn' },
  unverified: { label: 'Not verified', long: 'No check ran after these changes', tone: 'neutral' },
  exploration: { label: 'Investigation', long: 'Gathered information; changed no code', tone: 'neutral' },
};

/**
 * The analysis records where a title came from; the screen shows a Certainty. Quoting the agent is Recorded (the
 * words are in the log; "Agent said" marks them as its claim, not ours). Grouping and titling are Inferred.
 */
export function certaintyOf(p: Provenance): Certainty {
  return p === 'inferred' ? 'Inferred' : 'Recorded';
}

/**
 * SWE task tags: the kind of software engineering work a step or chapter is doing. The LLM pass labels steps with
 * these (an `InferredAnnotation` with `field: 'task'`), and views use them to decide whether they apply
 * (web/src/views/define.ts). DRAFT: the LLM integration owns this list; add, rename or split tags as the classifier
 * needs. Tags not in this list are still carried through, so the classifier can try new ones before they are added.
 */
export const SWE_TASKS = {
  feature: { label: 'Building a feature', help: 'Adding new behaviour the person asked for.' },
  debug: { label: 'Debugging', help: 'Finding and fixing the cause of a failure or wrong behaviour.' },
  test: { label: 'Testing', help: 'Writing, running or changing tests.' },
  refactor: { label: 'Refactoring', help: 'Restructuring code without meaning to change behaviour.' },
  migration: { label: 'Migrating', help: 'Moving call sites to a new API, version or framework.' },
  review: { label: 'Reviewing', help: 'Reading and judging code or a diff, without changing it.' },
  explore: { label: 'Exploring', help: 'Reading the codebase to understand it.' },
  setup: { label: 'Setup and config', help: 'Installing, configuring, building or deploying.' },
  docs: { label: 'Documentation', help: 'Writing or updating docs and comments.' },
  performance: { label: 'Performance', help: 'Making something faster or lighter: latency, memory, benchmarks.' },
  security: { label: 'Security', help: 'Fixing or hardening security: vulnerabilities, auth, secrets, sanitization.' },
  ui: { label: 'UI and design', help: 'Changing what people see or interact with: layout, styling, screens.' },
} as const satisfies Record<string, { label: string; help: string }>;
export type SweTask = keyof typeof SWE_TASKS;
