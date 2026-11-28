// Checks a trajectory against ATIF's rules, the ones Harbor's Pydantic models enforce
// (src/harbor/models/trajectories/step.py and trajectory.py). Collects every problem rather than stopping at the
// first, like Harbor's TrajectoryValidator.
import type { AtifStep, AtifTrajectory } from '@atv/model';

const AGENT_ONLY = ['model_name', 'reasoning_effort', 'reasoning_content', 'tool_calls', 'metrics'] as const;
const SOURCES = new Set(['system', 'user', 'agent']);

export function validateTrajectory(t: unknown, at = ''): string[] {
  const errors: string[] = [];
  const err = (path: string, msg: string) => errors.push(`${at}${path}: ${msg}`);
  if (!t || typeof t !== 'object') return [`${at || 'trajectory'}: not an object`];
  const tr = t as AtifTrajectory;
  if (typeof tr.schema_version !== 'string' || !/^ATIF-v\d+\.\d+/.test(tr.schema_version)) err('schema_version', 'must look like "ATIF-v1.7"');
  if (!tr.agent || typeof tr.agent.name !== 'string' || typeof tr.agent.version !== 'string') err('agent', 'needs string name and version');
  if (!Array.isArray(tr.steps)) {
    err('steps', 'must be an array');
    return errors;
  }
  const callIds = new Set<string>();
  tr.steps.forEach((st: AtifStep, i) => {
    const p = `steps[${i}]`;
    if (st.step_id !== i + 1) err(`${p}.step_id`, `expected ${i + 1} (sequential from 1), got ${st.step_id}`);
    if (!SOURCES.has(st.source)) err(`${p}.source`, `must be system, user or agent, got ${JSON.stringify(st.source)}`);
    if (typeof st.message !== 'string' && !Array.isArray(st.message)) err(`${p}.message`, 'must be a string or an array of content parts');
    if (st.timestamp !== undefined && (typeof st.timestamp !== 'string' || Number.isNaN(Date.parse(st.timestamp)))) err(`${p}.timestamp`, 'must be ISO 8601');
    if (st.source !== 'agent') for (const f of AGENT_ONLY) if (st[f] !== undefined) err(`${p}.${f}`, `only applies when source is "agent"`);
    if (st.llm_call_count === 0 && st.source === 'agent') for (const f of ['metrics', 'reasoning_content'] as const) if (st[f] !== undefined) err(`${p}.${f}`, 'must be absent when llm_call_count is 0');
    const own = new Set<string>();
    (st.tool_calls || []).forEach((c, j) => {
      const q = `${p}.tool_calls[${j}]`;
      if (typeof c.tool_call_id !== 'string' || !c.tool_call_id) err(`${q}.tool_call_id`, 'required');
      else if (callIds.has(c.tool_call_id)) err(`${q}.tool_call_id`, `"${c.tool_call_id}" is not unique`);
      else callIds.add(c.tool_call_id);
      own.add(c.tool_call_id);
      if (typeof c.function_name !== 'string' || !c.function_name) err(`${q}.function_name`, 'required');
      if (!c.arguments || typeof c.arguments !== 'object' || Array.isArray(c.arguments)) err(`${q}.arguments`, 'must be a JSON object');
    });
    if (st.observation) {
      if (!Array.isArray(st.observation.results)) err(`${p}.observation.results`, 'must be an array');
      else
        st.observation.results.forEach((r, j) => {
          if (r.source_call_id != null && !own.has(r.source_call_id)) err(`${p}.observation.results[${j}].source_call_id`, `"${r.source_call_id}" is not one of step ${st.step_id}'s tool calls`);
          for (const ref of r.subagent_trajectory_ref || []) if (!ref.trajectory_id && !ref.trajectory_path) err(`${p}.observation.results[${j}].subagent_trajectory_ref`, 'needs trajectory_id or trajectory_path');
        });
    }
  });
  const seen = new Set<string>();
  (tr.subagent_trajectories || []).forEach((sub, i) => {
    const p = `subagent_trajectories[${i}]`;
    if (!sub.trajectory_id) err(`${p}.trajectory_id`, 'required for embedded subagents');
    else if (seen.has(sub.trajectory_id)) err(`${p}.trajectory_id`, `"${sub.trajectory_id}" is not unique`);
    else seen.add(sub.trajectory_id);
    errors.push(...validateTrajectory(sub, `${at}${p}.`));
  });
  return errors;
}
