// The manifest for this view: everything the shell needs to list it, route to it and decide whether a session gets
// it. Every field is documented in ../define.ts. `relevance` reads the session's signals: log counts decide when there
// is nothing to show (Derived); Claude's task tags, when the server has Claude on, decide when to suggest it (Inferred).
import { Brain } from 'lucide-react';
import { defineView } from '../define.ts';
import { KnowledgeView } from './KnowledgeView.tsx';

export default defineView({
  id: 'knowledge',
  order: 60,
  icon: Brain,
  title: 'Knowledge',
  pain: 'Not knowing what the agent was told and remembers about your project, where each piece came from, or whether it is still true.',
  // what the agent starts each session knowing shapes every kind of work, so it sits outside the task list (like Costs)
  tasks: 'cross',
  builtFrom: ['@atv/evidence knowledge.ts (knowledgeGrid, missingFiles)', 'server/knowledge.mjs', 'tracescope-views/ test × run grid'],
  owner: 'Broc',
  component: KnowledgeView,
  relevance: (s) => {
    if (s.knowledgeLoaded) return { state: 'available', why: `${s.knowledgeLoaded} instruction or memory file${s.knowledgeLoaded === 1 ? ' was' : 's were'} loaded at the start.` };
    if (s.hasProject) return { state: 'available', why: 'The project’s instruction and memory files, across its sessions.' };
    return { state: 'empty', why: 'The log names no project folder and records no instructions or memory.' };
  },
});
