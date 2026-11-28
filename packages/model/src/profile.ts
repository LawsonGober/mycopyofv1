// What the developer was trying to get done in a session, as Claude reads it from a digest of the session.
//
// It reaches the views as annotations: @atv/profile turns each labelled step into `InferredAnnotation`s (field 'task'
// for its kind of work, field 'request' for the ask it serves), and `sessionSignals` groups the task tags into
// `signals.tasks`, which each view's `relevance` reads (docs/LLM_INTEGRATION.md). The kind of work is Inferred and
// labelled so; whether a view has anything to show (did a test run? did a file change?) stays Derived, computed from
// the log.
import type { Category } from './types.ts';
import type { SweTask } from './vocabulary.ts';

/** A kind of software-engineering work: a SWE_TASKS key, or 'other' when none fits (never turned into a tag). */
export type WorkCategory = SweTask | 'other';

export interface WorkProfile {
  /** One sentence: what the developer was trying to accomplish. Inferred. */
  goal: string;
  primary: WorkCategory;
  /**
   * Every kind of work present, weights summing to 1, most weight first. `summary` says in plain words what that work
   * was and how it ended; `findings` is everything Claude found for it, each tied to the steps it rests on. Inferred.
   */
  categories: { category: WorkCategory; weight: number; summary: string; findings: TaskFinding[] }[];
  /**
   * What the developer actually asked for: each message they typed, split into separate asks ("build this and change
   * the tests" is two). Ids are the message number plus a letter: 1a, 1b, 2a … (0a… for work before the first
   * recorded message). Inferred.
   */
  asks: { id: string; message: number; text: string; kind: WorkCategory; /** What the agent did for it, in a few words. Inferred. */ did: string }[];
  /**
   * The larger things the developer was after: each goal is a run of consecutive asks, and a new goal starts where the
   * developer pivots. Every ask is in exactly one goal. `did` says in a few words what the agent did toward it. Inferred.
   */
  goals: { id: string; title: string; did: string; asks: string[] }[];
  /**
   * Every agent step labelled, as runs of consecutive ATIF steps (from–to inclusive): the kind of work the run is, and
   * the ask it serves (null for work that serves none, e.g. housekeeping). Inferred.
   */
  steps: { from: number; to: number; ask: string | null; kind: WorkCategory }[];
  /** How many of the session's agent steps the labels cover (Derived by the answer check). */
  coverage: { labelled: number; total: number };
  confidence: 'high' | 'medium' | 'low';
  source: ProfileSource;
}

/**
 * One thing Claude found about a kind of work: a plain sentence with no step numbers in it, and the run of ATIF agent
 * steps it rests on (from–to inclusive). The steps are null when Claude named none the session has. Inferred.
 */
export interface TaskFinding {
  text: string;
  from: number | null;
  to: number | null;
}

export interface ProfileSource {
  kind: 'claude';
  model?: string; // the Claude model that produced it
  promptVersion: number;
  at?: string; // ISO time it was produced
  cached?: boolean; // served from the local cache, not a new API call
}

/** Facts about a session that decide whether a view or component has anything to show. All Derived from the log. */
export interface SessionFacts {
  steps: number;
  requests: number;
  answerOnlyRequests: number; // requests where the agent only replied
  activeMs: number | null;
  counts: Partial<Record<Category, number>>;
  filesChanged: number;
  filesCreated: number;
  filesDeleted: number;
  linesAdded: number;
  linesRemoved: number;
  fileKinds: Partial<Record<FileKind, number>>; // changed files by kind
  testRuns: number;
  testRunsFailed: number;
  lastTest: 'pass' | 'fail' | null;
  testFileEdits: number;
  weakeningTestEdits: number;
  editsAfterLastTest: number;
  failedSteps: number; // tool calls that returned an error
  failedChecks: number; // test or build runs that failed
  reversions: number;
  loops: number;
  deadEnds: number;
  commits: number;
  pushes: number;
  pullRequests: number;
  installs: number;
  delegations: number;
  subagents: number;
  modelCalls: number;
  recordedCost: boolean;
}

export type FileKind = 'code' | 'test' | 'ui' | 'config' | 'deps' | 'ci' | 'docs' | 'migration' | 'other';
