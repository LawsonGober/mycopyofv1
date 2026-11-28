// Claude's step labels → annotations, the contract the views read (docs/LLM_INTEGRATION.md).
//
// Claude labels runs of ATIF agent steps; each ATIF step lists the canonical events it came from (extra.event_ids),
// so every event in a labelled run gets two annotations: field 'task' (its kind of work, which `sessionSignals` turns
// into `signals.tasks`) and field 'request' (the id of the developer's request it serves, e.g. "1b"). The requests
// themselves (id, message, wording, kind) stay on the WorkProfile.
import type { AtifTrajectory, InferredAnnotation, WorkProfile } from '@atv/model';

/** The canonical event ids behind each ATIF step. */
export function stepEvents(t: Pick<AtifTrajectory, 'steps'>): Map<number, string[]> {
  return new Map(t.steps.map((s) => [s.step_id, Array.isArray(s.extra?.event_ids) ? (s.extra.event_ids as string[]) : []]));
}

export function profileAnnotations(profile: WorkProfile, t: Pick<AtifTrajectory, 'steps'>): InferredAnnotation[] {
  const events = stepEvents(t);
  const agent = new Set(t.steps.filter((s) => s.source === 'agent').map((s) => s.step_id));
  const meta = { ...(profile.source.model ? { model: profile.source.model } : {}), ...(profile.source.at ? { at: profile.source.at } : {}) };
  const out: InferredAnnotation[] = [];
  for (const run of profile.steps) {
    for (let n = run.from; n <= run.to; n++) {
      if (!agent.has(n)) continue; // a run may span your messages and system steps; only agent steps are labelled
      for (const id of events.get(n) ?? []) {
        if (run.kind !== 'other') out.push({ target: { kind: 'event', id }, field: 'task', value: run.kind, ...meta });
        if (run.ask) out.push({ target: { kind: 'event', id }, field: 'request', value: run.ask, ...meta });
      }
    }
  }
  return out;
}
