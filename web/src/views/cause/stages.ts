// Where an issue got to, stage by stage: reported → fix attempted → re-checked → verified fixed. Pure, so it can be
// tested; Problem.tsx draws it. "Re-checked" means: after the agent changed code for it, did anything check again?
//   • A failing test or crash: the same command ran again (passed, or failed again).
//   • A bug you reported: you reported it again, you replied (still broken / it works), or the agent ran a check
//     afterwards (its build or tests: they show the change didn't break those, not that this bug is gone).
import type { CauseProblem } from '@atv/evidence';
import { plural, status } from './terms.ts';

export type StageState = 'done' | 'failed' | 'todo';
export interface Stage {
  state: StageState;
  note: string;
}

export function stagesOf(p: CauseProblem): Stage[] {
  const t = p.thread;
  const tries = Math.max(p.attempts.length, p.fix ? 1 : 0);
  const firstTry = p.attempts[0]?.seqFrom ?? p.fix?.from ?? Infinity;
  const againAfterTry = t.occurrences.some((o) => o.seq > firstTry);
  const after = p.chain.find((c) => c.step === 'after');
  let recheck: Stage;
  if (t.kind === 'reported') {
    if (p.next?.kind === 'pushback') recheck = { state: 'failed', note: 'You said still broken' };
    else if (tries && againAfterTry) recheck = { state: 'failed', note: 'Reported again' };
    else if (p.next?.kind === 'confirm') recheck = { state: 'done', note: 'You confirmed' };
    else if (!tries) recheck = { state: 'todo', note: 'No change to check' };
    else if (after?.state === 'fail') recheck = { state: 'failed', note: 'A check failed after' };
    else if (after?.state === 'pass') recheck = { state: 'done', note: 'Checks passed after' };
    else recheck = { state: 'todo', note: 'Not checked' };
  } else if (t.fixedAt) recheck = { state: 'done', note: 'Passed' };
  else if (tries && againAfterTry) recheck = { state: 'failed', note: 'Failed again' };
  else recheck = { state: 'todo', note: tries ? 'Not re-run' : 'No change to check' };

  const verified: StageState = p.answer.tone === 'good' ? 'done' : ['Symptom', 'No', 'Not fixed'].includes(p.answer.word) ? 'failed' : 'todo';
  return [
    { state: 'done', note: plural(t.occurrences.length, t.kind === 'reported' ? 'report' : 'failure') },
    { state: tries ? 'done' : 'todo', note: tries ? plural(tries, 'try', 'tries') : 'No code change' },
    recheck,
    { state: verified, note: status(p.answer.word).label },
  ];
}
