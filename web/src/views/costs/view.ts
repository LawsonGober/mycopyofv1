// The manifest for this view: everything the shell needs to list it, route to it and decide whether a session gets
// it. Every field is documented in ../define.ts. `relevance` reads the session's signals: log counts decide when there
// is nothing to show (Derived); Claude's task tags, when the server has Claude on, decide when to suggest it (Inferred).
import { Coins } from 'lucide-react';
import { defineView } from '../define.ts';
import { CostsView } from './CostsView.tsx';

export default defineView({
  id: 'costs',
  order: 50,
  icon: Coins,
  title: 'Costs',
  pain: 'Not knowing what a session’s work cost, or what the cost bought.',
  tasks: 'cross', // what the work cost matters whatever the task
  builtFrom: ['tally/src/analyze/cost.ts (sessionCost, in @atv/evidence)', 'backtrack/src/analyze/efficiency.ts (per-bug table, effort split)'],
  owner: 'Diego',
  component: CostsView,
  relevance: (s) => (s.hasUsage ? { state: 'available', why: 'Token usage is recorded.' } : { state: 'empty', why: 'The log records no token usage, so there is no cost to show.' }),
});
