// The manifest for this view: everything the shell needs to list it, route to it and decide whether a session gets
// it. Every field is documented in ../define.ts. `relevance` reads the session's signals: log counts decide when there
// is nothing to show (Derived); Claude's task tags, when the server has Claude on, decide when to suggest it (Inferred).
import { NotebookPen } from 'lucide-react';
import { defineView } from '../define.ts';
import { suggestedByTags } from '../shared/tasks.ts';
import { MemoryView } from './MemoryView.tsx';

export default defineView({
  id: 'memory',
  order: 60,
  icon: NotebookPen,
  title: 'Memory edits',
  pain: 'Not knowing what the agent wrote into its memory and instruction files, which steer every later session without anyone reviewing them.',
  tasks: ['docs'],
  builtFrom: ['@atv/evidence knowledge.ts (knowledgeEdits)', 'tests/ run timeline (marks on a session strip)'],
  owner: 'Broc',
  component: MemoryView,
  relevance: (s) => {
    const n = s.knowledgeEdits;
    if (!n) return { state: 'empty', why: 'The agent didn’t change a memory or instruction file.' };
    return suggestedByTags(s, ['docs']) ?? { state: 'available', why: `The agent changed ${n} memory or instruction file${n === 1 ? '' : 's'}.` };
  },
});
