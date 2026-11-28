// Claude Code transcripts: ~/.claude/projects/<project>/<session>.jsonl
// The format is internal and changes between versions; unknown record types are counted and skipped.
import type { Adapter } from '../adapter.ts';
import { parseClaude } from './parse.ts';

export const claudeCode: Adapter = {
  id: 'claude-code',
  version: 2,
  label: 'Claude Code',
  score(records) {
    let n = 0;
    for (const { rec: r } of records) {
      if ((r.type === 'user' || r.type === 'assistant') && r.message) n++;
      else if (r.sessionId && (r.uuid || r.leafUuid)) n++;
    }
    return n;
  },
  parse: parseClaude,
};
