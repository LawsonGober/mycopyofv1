// Agent Trajectory Interchange Format (ATIF), the Harbor project's normalized trajectory schema.
// Spec: https://github.com/harbor-framework/harbor/blob/main/rfcs/0001-trajectory-format.md (v1.8).
//
// ATIF is an exchange format at the edge, next to the canonical model (types.ts), not a replacement for it:
// @atv/ingest exports a Session as a Trajectory (toTrajectory), and the work profiler reads trajectories, so a
// trajectory from any agent Harbor supports can be profiled. Only the text and image parts of v1.6+ multimodal
// content are typed here; this app never produces audio.

export const ATIF_VERSION = 'ATIF-v1.7';

export interface AtifTrajectory {
  schema_version: string; // e.g. "ATIF-v1.7"
  session_id?: string; // run-scoped; shared by a trajectory and its embedded subagents
  trajectory_id?: string; // document-scoped; required on embedded subagents
  agent: AtifAgent;
  steps: AtifStep[];
  notes?: string;
  final_metrics?: AtifFinalMetrics;
  continued_trajectory_ref?: string;
  extra?: Record<string, unknown>;
  subagent_trajectories?: AtifTrajectory[];
}

export interface AtifAgent {
  name: string; // "claude-code", "codex", …
  version: string;
  model_name?: string;
  tool_definitions?: { type: 'function'; function: { name: string; description?: string; parameters?: unknown } }[];
  extra?: Record<string, unknown>;
}

export interface AtifFinalMetrics {
  total_prompt_tokens?: number; // every input token, cached or not
  total_completion_tokens?: number;
  total_cached_tokens?: number; // the cached subset of total_prompt_tokens
  total_cost_usd?: number;
  total_steps?: number;
  extra?: Record<string, unknown>;
}

export type AtifSource = 'system' | 'user' | 'agent';

export interface AtifContentPart {
  type: 'text' | 'image' | 'audio';
  text?: string;
  source?: { media_type: string; path: string; duration_sec?: number };
}

export interface AtifStep {
  step_id: number; // 1-based, consecutive
  timestamp?: string; // ISO 8601
  source: AtifSource;
  model_name?: string; // agent steps only
  reasoning_effort?: string | number; // agent steps only
  message: string | AtifContentPart[]; // required; may be ""
  reasoning_content?: string; // agent steps only
  tool_calls?: AtifToolCall[]; // agent steps only
  observation?: AtifObservation;
  metrics?: AtifMetrics; // agent steps only
  llm_call_count?: number;
  is_copied_context?: boolean;
  extra?: Record<string, unknown>;
}

export interface AtifToolCall {
  tool_call_id: string;
  function_name: string;
  arguments: Record<string, unknown>; // a JSON object, possibly {}
  extra?: Record<string, unknown>;
}

export interface AtifObservation {
  results: AtifObservationResult[];
}

export interface AtifObservationResult {
  source_call_id?: string; // the tool_call_id it answers; absent for non-tool actions and system operations
  content?: string | AtifContentPart[];
  subagent_trajectory_ref?: AtifSubagentRef[];
  extra?: Record<string, unknown>;
}

export interface AtifSubagentRef {
  trajectory_id?: string; // embedded form: matches an entry of subagent_trajectories
  trajectory_path?: string | null; // file-ref form
  session_id?: string; // informational only
  extra?: Record<string, unknown>;
}

export interface AtifMetrics {
  prompt_tokens?: number; // all input tokens, cached and not
  completion_tokens?: number; // includes reasoning and tool calls
  cached_tokens?: number; // subset of prompt_tokens
  cost_usd?: number;
  prompt_token_ids?: number[];
  completion_token_ids?: number[];
  logprobs?: number[];
  extra?: Record<string, unknown>; // e.g. cache_creation_input_tokens, reasoning_tokens
}

/** Section VII: a system step that transforms the agent's context window declares it in extra.context_management. */
export interface AtifContextManagement {
  type: 'compaction' | 'pruning' | 'injection' | string;
  boundary: 'replace' | 'append' | 'truncate' | string;
}
