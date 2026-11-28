// Session signals: the cheap facts the shell uses to decide which views a session gets (web/src/views/define.ts).
// Computed once per session in web/src/lib/load.ts. Pure and platform-neutral, so tests and check-logs can call it.
//
// Two layers:
//   - Derived counts from the log (test runs, edits to test files, failures …). Deterministic.
//   - `tasks`: SWE task tags from the LLM pass, read from `InferredAnnotation`s with `field: 'task'`. Always Inferred.
//     Empty until the LLM integration supplies annotations (search the codebase for LLM-HOOK).
//
// Keep this cheap. A view's `relevance` reads only these signals and runs for every view on every load, so nothing
// here may call buildTestReview, buildCauseReview or the like; if a predicate needs one of those, add a cheap proxy.
// Each count a view's rule reads comes from the same detection code as the view (projectErrors: buildErrors' detection
// steps; testRuns: testRunSteps; testFileEdits: testEdits), without the view's analysis, so the sidebar and the view
// agree on whether there is anything to show. signals.test.ts checks that against every fixture.
import type { Certainty, InferredAnnotation, Session } from '@atv/model';
import { projectErrorCount } from './errors.ts';
import { checkTools } from './evidence.ts';
import { testEdits } from './testedits.ts';
import { testRunSteps } from './testreview.ts';
import { knowledgeEdits, knowledgeReads, projectContext } from './knowledge.ts';
import type { Story } from './story.ts';

/** One SWE task tag and the steps it covers. */
export interface TaskTag {
  /** A key of SWE_TASKS in @atv/model, or a tag the classifier is trying out. */
  tag: string;
  certainty: Certainty; // 'Inferred' for anything from the LLM
  /** Event ids the tag covers, in trace order. A chapter-level tag expands to its chapter's events. */
  steps: string[];
  /** Which model produced it, when the annotation says. */
  model?: string;
}

export interface SessionSignals {
  steps: number;
  requests: number; // prompts the person typed
  edits: number; // edit steps
  filesChanged: number; // with the agent's edit tools or scripts it wrote
  filesChangedByCommands: number; // only by shell commands (sed -i, git checkout …); the Merge view lists these too
  testRuns: number; // the runs the Tests view lists (testRunSteps)
  testFileEdits: number; // the test-file edits the Tests view lists (testEdits, isTest)
  testsFailed: number;
  errors: number; // steps that ended in an error
  /** Problems the Cause view would trace (projectErrorCount); null when no story was passed in. */
  projectErrors: number | null;
  ideas: number;
  chapters: number;
  hasUsage: boolean; // token usage is recorded
  hasPlan: boolean; // a plan or to-do list was recorded
  /** The project's instruction and memory files this session changed (knowledgeEdits: the Memory edits view). */
  knowledgeEdits: number;
  /** Steps that read one of them mid-session. */
  knowledgeReads: number;
  /** The project's files loaded at the start; null when the log doesn't record what was loaded (Unknown). */
  knowledgeLoaded: number | null;
  /** The log names the folder the agent worked in, so the project's knowledge files can be looked up. */
  hasProject: boolean;
  tasks: TaskTag[];
}

export function sessionSignals(s: Session, annotations: InferredAnnotation[] = [], story?: Story): SessionSignals {
  const st = s.stats;
  const edits = testEdits(s);
  return {
    steps: s.events.length,
    requests: st.counts.prompt ?? 0,
    edits: st.counts.edit ?? 0,
    filesChanged: st.filesChanged,
    filesChangedByCommands: st.filesChangedByCommands,
    testRuns: testRunSteps(s, checkTools(s), edits).length,
    testFileEdits: edits.filter((e) => e.isTest).length,
    testsFailed: st.testsFailed,
    errors: st.errors,
    projectErrors: story ? projectErrorCount(s, story) : null,
    ideas: s.ideas.length,
    chapters: s.chapters.length,
    hasUsage: s.usage.length > 0,
    hasPlan: !!s.plan || (st.counts.plan ?? 0) > 0,
    knowledgeEdits: knowledgeEdits(s).length,
    knowledgeReads: knowledgeReads(s).length,
    knowledgeLoaded: projectContext(s)?.length ?? null,
    hasProject: !!s.cwd,
    tasks: taskTags(s, annotations),
  };
}

/**
 * Group `field: 'task'` annotations into one TaskTag per tag. Event targets are kept as they are; chapter targets
 * expand to the chapter's events. Targets that name nothing in this session are dropped (a stale annotation file
 * must not invent steps). Other fields (hypothesis, requirement, claim …) are left for the views that use them.
 */
export function taskTags(s: Session, annotations: InferredAnnotation[]): TaskTag[] {
  const seq = new Map(s.events.map((e) => [e.id, e.seq]));
  const chapters = new Map(s.chapters.map((c) => [c.id, c]));
  const byTag = new Map<string, { steps: Set<string>; model?: string }>();
  for (const a of annotations) {
    if (a.field !== 'task' || !a.value) continue;
    const ids = a.target.kind === 'event' ? [a.target.id] : a.target.kind === 'chapter' ? (chapters.get(a.target.id)?.eventIds ?? []) : [];
    const known = ids.filter((id) => seq.has(id));
    if (!known.length) continue;
    const t = byTag.get(a.value) ?? { steps: new Set<string>(), model: a.model };
    for (const id of known) t.steps.add(id);
    byTag.set(a.value, t);
  }
  return [...byTag].map(([tag, t]) => ({ tag, certainty: 'Inferred' as const, steps: [...t.steps].sort((a, b) => seq.get(a)! - seq.get(b)!), ...(t.model ? { model: t.model } : {}) }));
}

/** The steps tagged with a task, or none. A convenience for relevance predicates. */
export const stepsTagged = (s: SessionSignals, tag: string): string[] => s.tasks.find((t) => t.tag === tag)?.steps ?? [];
