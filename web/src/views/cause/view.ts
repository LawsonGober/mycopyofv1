// The manifest for this view: everything the shell needs to list it, route to it and decide whether a session gets
// it. Every field is documented in ../define.ts. `relevance` reads the session's signals: log counts decide when there
// is nothing to show (Derived); Claude's task tags, when the server has Claude on, decide when to suggest it (Inferred).
import { Bug } from 'lucide-react';
import { defineView } from '../define.ts';
import { suggestedByTags } from '../shared/tasks.ts';
import { CauseView } from './CauseView.tsx';

export default defineView({
  id: 'cause',
  order: 40,
  icon: Bug,
  title: 'Issues',
  pain: 'Not knowing whether the agent actually fixed the issues you raised, or only made them look fixed.',
  tasks: ['debug'],
  builtFrom: ['backtrack/ Errors view (rankSuspects in @atv/evidence errors.ts)', 'tracescope-lenses-v2/ theories', 'Evidence Card'],
  owner: 'Lawson',
  component: CauseView,
  // the same test as the view: a problem is a failed check, the project's own code crashing or a bug you reported.
  // A failed command or an edit that didn't apply is the agent's own misstep, not a cause to trace.
  relevance: (s) => {
    const problems = s.projectErrors ?? s.testsFailed + s.errors; // no count without a story: the old, looser rule
    if (!problems)
      return {
        state: 'empty',
        why: 'No failing checks, crashes or bug reports.',
      };
    return suggestedByTags(s, ['debug']) ?? { state: 'available', why: `${problems} problem${problems === 1 ? '' : 's'} to trace back.` };
  },
});
