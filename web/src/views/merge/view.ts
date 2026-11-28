// The manifest for this view: everything the shell needs to list it, route to it and decide whether a session gets
// it. Every field is documented in ../define.ts. `relevance` reads the session's signals: log counts decide when there
// is nothing to show (Derived); Claude's task tags, when the server has Claude on, decide when to suggest it (Inferred).
import { GitMerge } from 'lucide-react';
import { defineView } from '../define.ts';
import { suggestedByTags } from '../shared/tasks.ts';
import { MergeView } from './MergeView.tsx';

const TASKS = ['feature', 'refactor', 'migration', 'ui', 'security', 'performance'] as const;

export default defineView({
  id: 'merge',
  order: 20,
  icon: GitMerge,
  title: 'Changes',
  pain: 'Not knowing which of the agent’s changes need human review.',
  tasks: TASKS,
  builtFrom: ['codebase-map/src/treemap.js (squarified treemap)', 'retrace/ ideas and Code view (WhyPanel)', 'tracescope-lenses-v2/src/analyze/queue.js (review queue weights)', 'Evidence Card and claim receipts (@atv/evidence buildEvidence)'],
  owner: 'Donovan',
  component: MergeView,
  // the view lists files changed by shell commands too, so they count here
  relevance: (s) => {
    const changed = s.filesChanged + s.filesChangedByCommands;
    if (!changed) return { state: 'empty', why: 'No file was changed in this session, so there is nothing to merge.' };
    const why = `${changed} file${changed === 1 ? '' : 's'} changed${s.filesChangedByCommands ? `, ${s.filesChangedByCommands} of them only by shell commands` : ''}.`;
    return suggestedByTags(s, [...TASKS]) ?? { state: 'available', why };
  },
});
