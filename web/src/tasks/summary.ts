// Claude's summary of one kind of work, shared by the Overview's task cards and the task page.
import type { WorkCategory, WorkProfile } from '@atv/model';
import { stripStepRefs } from '@atv/profile';

/**
 * Claude's summary of one kind of work. An answer from before prompt version 8 (a cached one, or a server still running
 * the old prompt) has only an `evidence` line; it is shown with its step references cut rather than left blank.
 */
export function taskSummary(p: WorkProfile, task: WorkCategory): string {
  const c = p.categories.find((k) => k.category === task) as (WorkProfile['categories'][number] & { evidence?: string }) | undefined;
  if (!c) return '';
  return c.summary || (typeof c.evidence === 'string' ? stripStepRefs(c.evidence) : '');
}
