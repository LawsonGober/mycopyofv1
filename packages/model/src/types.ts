// The normalized model every view reads. Adapters in @atv/ingest turn vendor records (Claude Code, Codex…)
// into TraceEvents; @atv/evidence adds file histories, chapters, ideas and findings on top. Nothing outside
// @atv/ingest may read a vendor format.
//
// The shape follows the blueprint's OpenTelemetry GenAI spans (docs/BLUEPRINT.md §3): every step carries
// agent_id / parent_agent_id, a kind, pre/post content hashes for the files it changed, and a reference back
// to the raw record, so an OTLP-JSON exporter (or the blueprint's daemon) can be added without touching views.

export type AgentKind = 'claude-code' | 'codex' | 'unknown';

/** What an event is for. Drives color, icon and grouping everywhere. */
export type Category =
  | 'prompt' // the person asked for something
  | 'explore' // read, list, search: building understanding
  | 'edit' // changed a file
  | 'run' // ran a command (build, script, install, wait)
  | 'test' // ran something that checks correctness
  | 'plan' // updated a plan / todo list
  | 'delegate' // started or waited on a sub-agent
  | 'message' // the agent said something
  | 'thinking' // the agent's reasoning (when the log has it)
  | 'system'; // harness notes: session start, compaction, skills

/** A step's kind. The same union as Category: the name the blueprint's span model uses. */
export type StepKind = Category;

/**
 * Where a title or link came from, inside the analysis. 'stated' means quoted from the agent's visible text,
 * 'reasoning' from a thinking block. Views never show these words: they map them to a Certainty with
 * `certaintyOf` (the four labels below are the only certainty vocabulary on screen).
 */
export type Provenance = 'recorded' | 'stated' | 'reasoning' | 'inferred';

/**
 * How we know something. Always shown as a text label, never by colour alone.
 *  - Recorded: straight from the log (edits, reads, commands, test results, the agent's own words).
 *  - Derived:  deterministic analysis of recorded facts (diffs, hashes, call graphs, cost from list prices).
 *  - Inferred: a heuristic or language-model reading of the agent's text. Never presented as fact.
 *  - Unknown:  the log does not say. Shown as such; never guessed silently.
 */
export type Certainty = 'Recorded' | 'Derived' | 'Inferred' | 'Unknown';

/** Outcome of checking one of the agent's claims against the log. */
export type ClaimStatus = 'verified' | 'partly' | 'unverified' | 'contradicted' | 'stale';

/** A pointer back to the raw log record a step came from (1-based line numbers). */
export interface RawRef {
  file: string;
  line: number;
  /** The record that carried the tool's result, when it is a different line. */
  resultLine?: number;
}

/** Content hashes of one file around one step: equal hashes across steps reveal A → B → A reversions. */
export interface StepFileHash {
  path: string;
  pre: string | null; // null when the file's content before the step is unknown
  post: string | null; // null when the content after is unknown (fragment-only edit) or the file was deleted
}

export type FileOp = 'read' | 'search' | 'create' | 'edit' | 'delete' | 'move';

export interface FileTouch {
  path: string;
  op: FileOp;
}

export interface UnifiedHunk {
  oldStart: number | null;
  newStart: number | null;
  lines: string[]; // ' ctx' | '-old' | '+new'
}

/** One change to one file, as the log describes it (before we try to apply it). */
export interface EditOp {
  path: string;
  kind: 'write' | 'replace' | 'patch' | 'hunks' | 'delete' | 'opaque' | 'sed';
  content?: string; // full new content (write / create)
  oldStr?: string;
  newStr?: string;
  replaceAll?: boolean;
  hunks?: UnifiedHunk[]; // patch / structuredPatch / bashEditDiff
  baseline?: string | null; // the file before this edit, when the log records it (Claude originalFile)
  movedTo?: string;
  approx?: boolean; // reconstructed from a shell command, may not be exact
  create?: boolean;
  group?: EditOp[]; // several replacements to the same file in one call
  append?: boolean; // write appends (cat >> f)
  sideEffect?: boolean; // changed by a git / build / install command, not written by the agent
  subs?: { re: string; to: string; flags: string; ere: boolean }[]; // sed substitutions
}

export type EventStatus = 'ok' | 'error' | 'pending' | 'none';

export interface TraceEvent {
  id: string;
  seq: number; // position in the trace, 0-based
  agentId: string; // 'main' for the top-level agent; the subagent's id (or 'sidechain') for delegated work
  parentAgentId: string | null; // null for the top-level agent
  raw?: RawRef;
  ts: number | null;
  category: Category;
  tool?: string;
  title: string; // short, human: "Edited solution.py"
  subtitle?: string; // command, pattern, path…
  purpose?: string; // the agent's own one-line note for this call (Bash description, update_plan explanation…)
  text?: string; // prompt / message / thinking text
  input?: unknown;
  output?: string;
  status: EventStatus;
  exitCode?: number | null;
  testResult?: 'pass' | 'fail' | null;
  touches: FileTouch[];
  edits: EditOp[];
  sidechain?: boolean;
  messageId?: string;
  backgroundId?: string; // shell started in background → later waits link here
  shellKind?: string; // for shell calls: test / explore / build / install / bench / vcs / edit / run
  waitsFor?: string; // this event waits on a background task id
  images?: ImageRef[]; // images in this step's prompt or tool result, which the text in `output` shows only as "[image]"
  // ── added by analysis ──
  reasonIds: string[]; // narration / thinking that most plausibly explains this action (inferred)
  chapterId?: string;
  goalId?: string;
  versions: { path: string; v: number }[]; // file versions this event produced
  hashes: StepFileHash[]; // pre/post content hash per file this event changed (Derived)
  flags: EventFlag[];
}

/**
 * An image the model was shown: a screenshot the agent read, or one pasted into a prompt. Its token cost depends on
 * its pixel size, so the adapter records the size the log gives (Claude Code logs the size it sent) or reads it from
 * the image's own header.
 */
export interface ImageRef {
  mediaType?: string;
  bytes: number; // size of the encoded image as it appears in the log
  width?: number; // pixels, as sent to the model when the log says so
  height?: number;
  sizeFrom: 'log' | 'header' | 'unknown'; // where width and height came from
  /** The image itself (data:<mediaType>;base64,…) for the step drawer. Absent when the log only links it (nothing is fetched) or it is too big to hold. */
  dataUrl?: string;
}

export type EventFlag = 'failed-edit' | 'dead-end' | 'reverts' | 'retry' | 'loop' | 'rewrite' | 'unapplied' | 'approx';

export interface FileVersion {
  v: number; // 0 = what the file looked like before the agent changed it (if known)
  eventId: string | null;
  seq: number;
  ts: number | null;
  sessionKey: string;
  /**
   * The union of every fork's kinds (retrace lacks 'between' and 'disk'). Single-session views only see the first
   * six; 'between' (changed outside any log, seen when a later session read it) and 'disk' (the file as it is now)
   * come from multi-session analysis.
   */
  kind: 'baseline' | 'create' | 'write' | 'edit' | 'delete' | 'shell' | 'between' | 'disk';
  /** Full content when we could reconstruct it; null when only a fragment is known. */
  content: string | null;
  /** When the full file is unknown: the snippet that changed. */
  fragment?: { before: string; after: string };
  hash: string | null;
  added: number;
  removed: number;
  approx?: boolean;
  sideEffect?: boolean; // made by a git / build / install command
  revertOf?: number; // this version's content equals an earlier version
  deadEnd?: boolean; // this version was later undone (it sits on an abandoned branch)
  functions: string[]; // enclosing functions of the changed lines (inferred)
  chapterId?: string; // the chapter (stretch of work) that made it
  ideaId?: string; // the idea (goal-level group of code changes) it belongs to
}

export interface FileHistory {
  path: string; // absolute (as logged)
  display: string; // relative to the session cwd when possible
  versions: FileVersion[];
  readIds: string[];
  editCount: number;
  created: boolean;
  deleted: boolean;
}

export type Outcome = 'verified' | 'failed' | 'reverted' | 'unverified' | 'exploration';

export interface ChapterFile {
  path: string;
  display: string;
  added: number;
  removed: number;
  functions: string[];
  versions: number[];
}

/** A stretch of work that follows one stated intention, in time order. The Timeline's zoomed-out unit. */
export interface Chapter {
  id: string;
  index: number;
  title: string;
  titleSource: Provenance; // 'stated' if from the agent's words, 'inferred' if built from actions
  trigger?: string; // what the agent had just observed, in its own words ("The partials version regressed…")
  statements: string[]; // event ids of agent messages (its own words)
  thoughts: string[]; // event ids of thinking blocks
  eventIds: string[]; // actions in this chapter
  startSeq: number;
  endSeq: number;
  files: ChapterFile[];
  outcome: Outcome;
  outcomeEventId?: string; // the test that verified/failed it
  revertedBy?: string; // chapter id that undid it
  goalId?: string;
  promptId?: string;
  ideaId?: string; // the idea this chapter's code changes belong to
  counts: Partial<Record<Category, number>>;
}

/** What the agent was trying to achieve for a prompt: the code-changing chapters that serve one goal. */
export interface Idea {
  id: string;
  index: number;
  title: string;
  titleSource: Provenance;
  summary?: string; // what prompted it, in the agent's words
  chapterIds: string[]; // in time order
  promptId?: string;
  goalId?: string; // the plan step, when the agent planned
  files: ChapterFile[];
  keywords: string[]; // distinctive words and functions (inferred)
  outcome: Outcome;
  outcomeEventId?: string;
  requirement?: number; // index into the session's requirements (inferred link)
  startSeq: number;
  endSeq: number;
  churn: number; // lines added + removed across all its versions
}

export interface Goal {
  id: string;
  title: string;
  source: 'plan' | 'prompt';
  status: 'done' | 'active' | 'pending' | 'unknown';
  chapterIds: string[];
  promptId?: string;
}

export type FindingKind = 'dead-end' | 'fix-loop' | 'retry' | 'failed-edit' | 'rewrite' | 'unverified-claim';

export interface Finding {
  id: string;
  kind: FindingKind;
  title: string;
  detail: string;
  startSeq: number;
  endSeq: number;
  eventIds: string[];
  path?: string;
  lane?: number; // subway lane, assigned for branch rendering
}

export interface ParseIssue {
  line: number;
  reason: string;
  preview: string;
}

export interface LogHealth {
  lines: number;
  records: number;
  bad: ParseIssue[]; // lines that are not JSON objects, or cut off: skipped
  unknownTypes: Record<string, number>; // record types this adapter does not know: skipped
  unknownLines: number[]; // where those unknown records are (first 500)
  redactions: number; // home-directory paths replaced by ~ on load
  orphanResults: number; // results with no matching call
  missingResults: number; // calls that never got a result
  encryptedReasoning: number; // reasoning blocks we could not read
  truncatedOutputs: number;
  notes: string[];
}

export interface Requirement {
  index: number;
  text: string;
  ideaIds: string[];
}

/** One model call's tokens, as the log records them. Fresh input excludes cache reads and writes. */
export interface UsageCall {
  id: string;
  ts: number | null;
  model?: string;
  messageId?: string;
  fresh: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  output: number; // includes reasoning
  reasoning: number;
  sidechain?: boolean;
  /** What made the call, as the harness records it (Claude Code's querySource: repl_main_thread, sdk, agent:…). */
  source?: string;
  contextWindow?: number; // when the log says how big the model's window was
}

/** The harness's own running cost, when the log carries it (Claude Code's cost-state record). */
export interface RecordedCost {
  totalUSD: number;
  byModel: { model: string; costUSD: number; input: number; output: number; thinking: number; cacheRead: number; cacheWrite: number }[];
  apiMs?: number;
  toolMs?: number;
  unknownModelCost?: boolean;
  atCalls: number; // how many model calls the transcript had when the harness saved this
  ts: number | null;
}

/** Subscription plan and rate-limit use, when the log carries it (Codex token_count records). */
export interface PlanInfo {
  plan?: string;
  limits: { name: string; usedPercent: number; windowMinutes: number; resetsAt?: number }[];
}

export interface Session {
  key: string;
  /**
   * Set when this session is a period of a longer one (picked on "What happened?"): which steps of the whole session it
   * holds (0-based, inclusive) and how many the whole session has. Steps inside are numbered from the period's start.
   */
  scope?: { from: number; to: number; total: number };
  source: { name: string; size: number; origin?: string };
  /** The format adapter that read this log, and its version (see @atv/ingest ADAPTERS). */
  adapter: { id: string; version: number };
  agent: AgentKind;
  harness?: string;
  model?: string;
  title: string;
  cwd?: string;
  startedAt: number | null;
  endedAt: number | null;
  events: TraceEvent[];
  byId: Map<string, TraceEvent>;
  files: FileHistory[];
  chapters: Chapter[];
  ideas: Idea[];
  goals: Goal[];
  findings: Finding[];
  requirements: Requirement[];
  health: LogHealth;
  stats: SessionStats;
  usage: UsageCall[];
  recordedCost?: RecordedCost;
  plan?: PlanInfo;
  /**
   * The instruction and memory files the harness put in the agent's context, as the log records them (Claude Code's
   * `instructions` attachment, Codex's AGENTS.md block). Undefined when the log doesn't say: Unknown, not "none".
   */
  loadedContext?: LoadedContext[];
}

/**
 * Where a knowledge file sits. The files that tell an agent about a project, or that it keeps about one:
 *  - instructions: CLAUDE.md, CLAUDE.local.md, AGENTS.md (written by people, sometimes by the agent)
 *  - memory-index: the agent's own memory index (Claude Code's MEMORY.md), loaded at the start of each session
 *  - memory: one memory file, read only when the agent opens it
 */
export type KnowledgeKind = 'instructions' | 'memory-index' | 'memory';

/** Whose knowledge it is: this project's, or the person's for every project (~/.claude/CLAUDE.md). */
export type KnowledgeScope = 'project' | 'user';

/** One file the harness loaded into the agent's context before it started work (Recorded). */
export interface LoadedContext {
  path: string; // as logged, home directory shown as ~
  kind: KnowledgeKind;
  scope: KnowledgeScope;
  /** The harness's own label for the layer (Claude Code: Project, User, Local, AutoMem, Managed …). */
  layer: string;
  content: string;
  chars: number;
  hash: string;
  /** The raw line the record came from. */
  line?: number;
}

export interface SessionStats {
  durationMs: number | null; // wall clock, first to last event
  activeMs: number | null; // time the agent was working (gaps over 5 min don't count)
  actions: number;
  filesChanged: number; // edited with the agent's own edit tools or scripts it wrote
  filesChangedByCommands: number; // only changed as a side effect of commands (git checkout, builds)
  filesRead: number;
  added: number;
  removed: number;
  testsPassed: number;
  testsFailed: number;
  errors: number;
  deadEnds: number;
  loops: number;
  lastTest: 'pass' | 'fail' | null;
  counts: Partial<Record<Category, number>>;
}

/**
 * An Inferred annotation from a per-session annotation file (a later LLM pass, cached per session). The MVP ships
 * no LLM: views read these through one typed interface and always label them Inferred.
 */
export interface InferredAnnotation {
  target: { kind: 'event' | 'chapter' | 'idea' | 'claim'; id: string };
  field: string; // e.g. 'hypothesis', 'requirement', 'phase', 'claim'
  value: string;
  model?: string; // which model produced it
  at?: string; // ISO time it was produced
}

export interface AnnotationFile {
  sessionKey: string;
  annotations: InferredAnnotation[];
}
