// Codex rollouts: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl (and the older un-enveloped form).
import type { Adapter } from '../adapter.ts';
import { parseCodex } from './parse.ts';

export const codex: Adapter = {
  id: 'codex',
  version: 2,
  label: 'Codex',
  score(records) {
    let n = 0;
    for (const { rec: r } of records) {
      if (r.payload && ['session_meta', 'response_item', 'event_msg', 'turn_context'].includes(r.type)) n++;
      else if (['function_call', 'function_call_output', 'reasoning', 'custom_tool_call'].includes(r.type)) n++;
    }
    return n;
  },
  parse: parseCodex,
};
