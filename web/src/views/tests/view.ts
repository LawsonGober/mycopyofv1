// The manifest for this view: everything the shell needs to list it, route to it and decide whether a session gets
// it. Every field is documented in ../define.ts. `relevance` reads the session's signals: log counts decide when there
// is nothing to show (Derived); Claude's task tags, when the server has Claude on, decide when to suggest it (Inferred).
import { FlaskConical } from 'lucide-react';
import { stepsTagged } from '@atv/evidence';
import { defineView } from '../define.ts';
import { notThisWork, suggestedByTags } from '../shared/tasks.ts';
import { TestsView } from './TestsView.tsx';

export default defineView({
  id: 'tests',
  order: 30,
  icon: FlaskConical,
  title: 'Tests',
  pain: 'An agent “fixing” tests by weakening them.',
  tasks: ['test', 'debug'], // under debug only when test files were edited: see relevance
  builtFrom: ['tracescope-views/src/views/tests.js (set 1 test × run grid)', 'tracescope-lenses-v2/src/analyze/tests.js (test-edit classifier)'],
  owner: 'Rahul',
  component: TestsView,
  relevance: (s, task) => {
    if (s.testRuns === 0 && s.testFileEdits === 0) return { state: 'empty', why: 'No test runs or edits to test files are recorded.' };
    // under Debugging, this view is about a weakened test hiding inside a fix: nothing to show unless a test file changed
    if (task === 'debug' && s.testFileEdits === 0) return { state: 'empty', why: 'No test file was edited, so no test could get weaker while debugging.' };
    // tests ran, but no test file changed and the work wasn't testing or debugging: the runs were routine checks, and
    // what this view shows doesn't apply (Inferred; still one click away)
    const off = s.testFileEdits === 0 ? notThisWork(s, ['test', 'debug']) : null;
    if (off) return { ...off, why: `No test file was edited, so no test could get weaker. ${off.why}` };
    return (
      suggestedByTags(s, ['test']) ??
        // debugging that edited tests is where a weakened test hides: suggest it then too
        (s.testFileEdits > 0 && stepsTagged(s, 'debug').length
          ? { state: 'suggested', why: `Claude read part of this session as debugging, and test files were edited ${s.testFileEdits} time${s.testFileEdits === 1 ? '' : 's'}.`, certainty: 'Inferred' }
          : { state: 'available', why: s.testFileEdits ? `${s.testRuns} test runs; ${s.testFileEdits} edits to test files.` : `${s.testRuns} test runs.` })
    );
  },
});
