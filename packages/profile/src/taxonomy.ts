// The kinds of software-engineering work, as the classifier sees them. The ids and labels are SWE_TASKS in
// @atv/model (the task tags every view reads); this adds the fuller definition the prompt gives Claude, so the
// model and the views share one list. Add a kind in SWE_TASKS first, then define it here (the typecheck insists).
import { SWE_TASKS, type SweTask, type WorkCategory } from '@atv/model';

export interface CategoryInfo {
  id: WorkCategory;
  label: string; // on screen
  definition: string; // for the model, and as help text
}

const DEFINITION: Record<SweTask, string> = {
  feature: 'Adding behaviour that did not exist: a new endpoint, screen, command, option or integration.',
  debug: 'Making something that is broken work as intended: a failing test, a crash, an error message, wrong output or a reported bug. Includes diagnosing it.',
  test: 'Writing, extending or repairing tests and test infrastructure, where the tests are the goal rather than a check on other work.',
  refactor: 'Restructuring existing code without changing what it does: renaming, extracting, splitting, deduplicating, cleaning up.',
  migration: 'Moving to a new version, framework, API or schema: dependency upgrades, framework ports, deprecated-API replacement, data or schema migrations.',
  review: 'Reviewing existing changes: a pull request, a diff, another agent’s work, or an audit against a checklist.',
  explore: 'Understanding code or answering a question when no change follows from it: explaining, getting oriented, locating, estimating. Reading that serves a fix or a feature belongs to that work.',
  setup: 'Build, CI, deployment, environment and tooling work: installing, configuring, Docker, pipelines, servers, proxies, environment variables.',
  docs: 'Writing or updating documentation, READMEs, comments, changelogs or design documents.',
  performance: 'Making something faster or lighter: latency, throughput, memory, bundle size, kernels, profiling and benchmarks.',
  security: 'Fixing or hardening security: vulnerabilities, authentication and authorization, secrets, input sanitization, dependency advisories.',
  ui: 'Changing what people see or interact with: layout, styling, components, screens, menus, accessibility of an interface.',
};

export const CATEGORIES: CategoryInfo[] = [
  ...(Object.keys(SWE_TASKS) as SweTask[]).map((id) => ({ id, label: SWE_TASKS[id].label, definition: DEFINITION[id] })),
  { id: 'other', label: 'Other', definition: 'None of the above fits.' },
];

export const CATEGORY = Object.fromEntries(CATEGORIES.map((c) => [c.id, c])) as Record<WorkCategory, CategoryInfo>;
export const CATEGORY_IDS = CATEGORIES.map((c) => c.id) as WorkCategory[];
