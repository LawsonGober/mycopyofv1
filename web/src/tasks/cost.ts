// What one SWE task cost: every priced model call filed under the task Claude labelled the step it made (the same rule
// as Costs' "Cost by kind of work"). Cost is Derived from Recorded tokens; the task is Inferred, so callers show it
// beside an Inferred label.
import { usd, type SessionCost, type WorkMap } from '@atv/evidence';
import type { SweTask } from '@atv/model';

/** The task's cost as text ("$1.92"), or null when the session has no priced calls. */
export function taskCost(cost: SessionCost | null, work: WorkMap, task: SweTask): string | null {
  if (!cost || !(cost.cost.total > 0)) return null;
  let n = 0;
  for (const c of cost.calls) if (c.eventId && work.kindOf.get(c.eventId) === task) n += c.total ?? 0;
  return usd(n);
}
