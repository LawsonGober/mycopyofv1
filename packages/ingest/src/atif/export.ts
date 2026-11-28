// Canonical session → ATIF trajectory (Harbor RFC 0001). The mapping follows Harbor's own Claude Code converter
// (src/harbor/agents/installed/claude_code.py) so trajectories from both tools line up:
//  - one agent step per model call: every text, reasoning and tool-call event sharing a message id is one step, its
//    tool results are the step's observation, and the call's token usage is the step's metrics;
//  - a log with no message ids (Codex) starts a new step where a usage record shows a model call ended, or when the
//    agent speaks after a tool ran; each such call's usage is matched to its step by time;
//  - subagent (sidechain) steps stay in time order, tagged extra.agent_id / extra.is_sidechain, as Harbor does;
//  - a context compaction is a system step with extra.context_management = { type: 'compaction', boundary: 'replace' };
//  - prompt_tokens counts every input token (fresh + cache reads + cache writes), cached_tokens the cache reads.
// What ATIF has no field for (our step kind, file touches, test verdicts, the raw line) goes in `extra`, so nothing is
// lost and consumers that don't know our keys can ignore them. Every step's extra.event_ids lists the canonical
// events it came from, so a label on an ATIF step can be traced back to the model the views read.
import { ATIF_VERSION, type AtifObservationResult, type AtifStep, type AtifToolCall, type AtifTrajectory, type Session, type TraceEvent, type UsageCall } from '@atv/model';

export type TrajectorySource = Pick<Session, 'key' | 'agent' | 'events' | 'usage' | 'adapter' | 'health'> & Partial<Pick<Session, 'harness' | 'model' | 'cwd' | 'title' | 'recordedCost'>>;

export interface TrajectoryOptions {
  /** Cut each tool output to this many characters (head and tail kept). Default: keep everything. */
  maxOutputChars?: number;
}

const AGENT_SIDE = new Set(['message', 'thinking', 'explore', 'edit', 'run', 'test', 'plan', 'delegate']);
const TOOL_SIDE = new Set(['explore', 'edit', 'run', 'test', 'plan', 'delegate']);

interface Open {
  step: AtifStep;
  messageId?: string;
  agentId: string;
  hasTools: boolean;
  lastTs: number | null;
}

export function toTrajectory(s: TrajectorySource, opts: TrajectoryOptions = {}): AtifTrajectory {
  const usageByMessage = new Map<string, UsageCall>();
  for (const u of s.usage || []) if (u.messageId) usageByMessage.set(u.messageId, u); // the last record per call wins (streaming updates it)

  const steps: AtifStep[] = [];
  let open: Open | null = null;
  const close = () => {
    if (!open) return;
    const st = open.step;
    if (st.observation && !st.observation.results.length) delete st.observation;
    if (st.tool_calls && !st.tool_calls.length) delete st.tool_calls;
    steps.push(st);
    open = null;
  };

  // Without message ids, a usage record between two agent events means a model call ended there: a step boundary.
  const callEnds = (s.usage || []).filter((u) => !u.messageId && u.ts != null).map((u) => u.ts!).sort((a, b) => a - b);
  const callEndedBetween = (from: number | null, to: number | null) => from != null && to != null && callEnds.some((t) => t > from && t <= to);

  for (const e of [...s.events].sort((a, b) => a.seq - b.seq)) {
    if (e.category === 'prompt') {
      close();
      steps.push(withId({ source: 'user', timestamp: iso(e.ts), message: e.text ?? '', extra: { ...identity(e), event_ids: [e.id] } }));
      continue;
    }
    // A "system" event that carries a tool (e.g. a listing the adapter files as housekeeping) is still a tool the
    // agent called in a model call: export it as one, not as a harness step.
    if (e.category === 'system' && !e.tool) {
      close();
      const compaction = /^Context compacted/.test(e.title);
      const st: AtifStep = { step_id: 0, source: 'system', timestamp: iso(e.ts), message: e.title, extra: { ...identity(e), event_ids: [e.id], ...(compaction ? { context_management: { type: 'compaction', boundary: 'replace' } } : {}), ...(e.status === 'error' ? { status: 'error' } : {}) } };
      if (e.text) st.observation = { results: [{ content: e.text }] };
      steps.push(withId(st));
      continue;
    }
    if (!AGENT_SIDE.has(e.category) && !(e.category === 'system' && e.tool)) continue;

    const isTool = TOOL_SIDE.has(e.category) || e.category === 'system';
    const cur: Open | null = open;
    const sameCall =
      cur !== null &&
      cur.agentId === e.agentId &&
      (e.messageId ? cur.messageId === e.messageId : !cur.messageId && (isTool || !cur.hasTools) && !callEndedBetween(cur.lastTs, e.ts));
    if (!sameCall) {
      close();
      open = startStep(e, usageByMessage, s.model);
    }
    const o = open!;
    if (e.ts != null) o.lastTs = e.ts;
    const st = o.step;
    const extra = (st.extra ||= {});
    if (Array.isArray(extra.event_ids)) extra.event_ids.push(e.id);
    else extra.event_ids = [e.id];
    if (e.category === 'message') {
      if (e.text) st.message = st.message ? `${st.message}\n\n${e.text}` : e.text;
      if (!st.timestamp) st.timestamp = iso(e.ts);
    } else if (e.category === 'thinking') {
      if (e.text && e.text.trim()) st.reasoning_content = st.reasoning_content ? `${st.reasoning_content}\n\n${e.text}` : e.text;
    } else {
      o.hasTools = true;
      (st.tool_calls ||= []).push(toolCall(e));
      const result = observation(e, opts);
      if (result) (st.observation ||= { results: [] }).results.push(result);
    }
  }
  close();
  steps.forEach((st, i) => (st.step_id = i + 1));
  attachByTime(steps, (s.usage || []).filter((u) => !u.messageId));

  const totals = (s.usage || []).reduce(
    (t, u) => {
      t.prompt += u.fresh + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h;
      t.completion += u.output;
      t.cached += u.cacheRead;
      t.write += u.cacheWrite5m + u.cacheWrite1h;
      t.reasoning += u.reasoning;
      return t;
    },
    { prompt: 0, completion: 0, cached: 0, write: 0, reasoning: 0 }
  );
  const subagents = [...new Set(s.events.filter((e) => e.agentId !== 'main').map((e) => e.agentId))];
  const skipped = s.health.bad.length + Object.values(s.health.unknownTypes).reduce((a, b) => a + b, 0);

  return {
    schema_version: ATIF_VERSION,
    session_id: s.key,
    agent: {
      name: s.agent,
      version: s.harness || 'unknown',
      ...(s.model ? { model_name: s.model } : {}),
      extra: { adapter: s.adapter, ...(s.cwd ? { cwd: s.cwd } : {}), ...(subagents.length ? { agent_ids: subagents } : {}) },
    },
    steps,
    notes: `Exported by Agent Trace Viz from a ${s.agent} log (adapter ${s.adapter.id} v${s.adapter.version}). Home directories are shown as ~.${skipped ? ` ${skipped} unreadable or unknown log lines were skipped.` : ''}`,
    final_metrics: {
      ...(s.usage?.length ? { total_prompt_tokens: totals.prompt, total_completion_tokens: totals.completion, total_cached_tokens: totals.cached, extra: { cache_creation_input_tokens: totals.write, reasoning_tokens: totals.reasoning, model_calls: s.usage.length } } : {}),
      ...(s.recordedCost ? { total_cost_usd: s.recordedCost.totalUSD } : {}),
      total_steps: steps.length,
    },
    extra: { ...(s.title ? { title: s.title } : {}), log_health: { skipped_lines: skipped, redactions: s.health.redactions, missing_results: s.health.missingResults } },
  };
}

function startStep(e: TraceEvent, usage: Map<string, UsageCall>, model?: string): Open {
  const u = e.messageId ? usage.get(e.messageId) : undefined;
  const step: AtifStep = { step_id: 0, source: 'agent', timestamp: iso(e.ts), message: '', extra: identity(e) };
  const m = u?.model || model;
  if (m) step.model_name = m;
  if (e.messageId) step.llm_call_count = 1;
  if (u) {
    const write = u.cacheWrite5m + u.cacheWrite1h;
    step.metrics = {
      prompt_tokens: u.fresh + u.cacheRead + write,
      completion_tokens: u.output,
      cached_tokens: u.cacheRead,
      ...(write || u.reasoning ? { extra: { ...(write ? { cache_creation_input_tokens: write } : {}), ...(u.reasoning ? { reasoning_tokens: u.reasoning } : {}) } } : {}),
    };
    usage.delete(e.messageId!); // a call's usage goes on its first step only
  }
  return { step, messageId: e.messageId, agentId: e.agentId, hasTools: false, lastTs: e.ts };
}

/**
 * Logs that record usage without a message id (Codex's token_count records) say when each model call finished, not
 * which output it produced. Give each call to the latest agent step that started at or before it and has no metrics
 * yet, and say so in metrics.extra.matched_by.
 */
function attachByTime(steps: AtifStep[], calls: UsageCall[]) {
  const agent = steps.filter((st) => st.source === 'agent' && st.timestamp).map((st) => ({ st, t: Date.parse(st.timestamp!) }));
  for (const u of calls.filter((c) => c.ts != null).sort((a, b) => a.ts! - b.ts!)) {
    let pick: AtifStep | null = null;
    for (const a of agent) {
      if (a.t > u.ts!) break;
      if (!a.st.metrics) pick = a.st;
    }
    if (!pick) continue;
    const write = u.cacheWrite5m + u.cacheWrite1h;
    pick.metrics = {
      prompt_tokens: u.fresh + u.cacheRead + write,
      completion_tokens: u.output,
      cached_tokens: u.cacheRead,
      extra: { matched_by: 'time', ...(write ? { cache_creation_input_tokens: write } : {}), ...(u.reasoning ? { reasoning_tokens: u.reasoning } : {}) },
    };
    if (u.model && !pick.model_name) pick.model_name = u.model;
  }
}

function toolCall(e: TraceEvent): AtifToolCall {
  const input = e.input;
  const args = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : input === undefined ? {} : { input };
  const extra: Record<string, unknown> = { category: e.category, title: e.title };
  if (e.subtitle) extra.subtitle = e.subtitle;
  if (e.purpose) extra.purpose = e.purpose;
  if (e.shellKind) extra.shell_kind = e.shellKind;
  if (e.touches.length) extra.files = e.touches.map((t) => ({ path: t.path, op: t.op }));
  if (e.raw) extra.raw = { file: e.raw.file, line: e.raw.line, ...(e.raw.resultLine ? { result_line: e.raw.resultLine } : {}) };
  return { tool_call_id: e.id, function_name: e.tool || e.category, arguments: args, extra };
}

function observation(e: TraceEvent, opts: TrajectoryOptions): AtifObservationResult | null {
  if (e.output == null && e.status !== 'error') return null;
  const extra: Record<string, unknown> = { status: e.status };
  if (e.exitCode != null) extra.exit_code = e.exitCode;
  if (e.testResult) extra.test_result = e.testResult;
  const out = e.output ?? '';
  return { source_call_id: e.id, content: opts.maxOutputChars ? clip(out, opts.maxOutputChars) : out, extra };
}

function identity(e: TraceEvent): Record<string, unknown> {
  const x: Record<string, unknown> = {};
  if (e.agentId !== 'main') {
    x.agent_id = e.agentId;
    x.is_sidechain = true;
    if (e.parentAgentId) x.parent_agent_id = e.parentAgentId;
  }
  if (e.raw && !TOOL_SIDE.has(e.category)) x.raw = { file: e.raw.file, line: e.raw.line };
  return x;
}

const withId = (st: Omit<AtifStep, 'step_id'>): AtifStep => ({ step_id: 0, ...st });
const iso = (ts: number | null): string | undefined => (ts == null ? undefined : new Date(ts).toISOString());

export function clip(s: string, n: number): string {
  if (s.length <= n) return s;
  const head = Math.floor(n * 0.7);
  return `${s.slice(0, head)}\n[… ${s.length - n} characters cut …]\n${s.slice(s.length - (n - head))}`;
}
