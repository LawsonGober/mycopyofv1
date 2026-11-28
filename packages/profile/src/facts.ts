// Derived facts that decide whether a view or component has anything to show. Deterministic, no model: a test
// either ran or it didn't, and the planner never asks Claude about it.
import type { FileKind, Session, SessionFacts } from '@atv/model';
import { buildTestReview, displayPath, type Story, type TestReview } from '@atv/evidence';

const TEST = /(^|\/)(tests?|__tests__|spec|specs)\/|\.(test|spec)\.[a-z0-9]+$|_test\.(go|py|rb|exs?)$|(^|\/)test_[^/]*\.py$|Tests?\.(cs|java|kt|swift)$/i;
const DEPS = /(^|\/)(package(-lock)?\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|requirements[\w.-]*\.txt|Pipfile(\.lock)?|pyproject\.toml|poetry\.lock|uv\.lock|Cargo\.(toml|lock)|go\.(mod|sum)|Gemfile(\.lock)?|composer\.(json|lock)|[\w.-]+\.csproj|Packages\/manifest\.json|build\.gradle(\.kts)?|pom\.xml)$/i;
const CI = /(^|\/)(\.github\/workflows\/|\.gitlab-ci\.yml$|\.circleci\/|Jenkinsfile$|azure-pipelines\.yml$|\.buildkite\/)/i;
const MIGRATION = /(^|\/)(migrations?|alembic|db\/migrate)\/|\.sql$|schema\.prisma$/i;
const DOCS = /\.(md|mdx|rst|adoc|txt)$|(^|\/)docs?\//i;
const UI = /\.(css|scss|sass|less|styl|html?|vue|svelte|jsx|tsx|uxml|uss|xib|storyboard)$|(^|\/)(components|views|pages|screens|ui|styles)\//i;
const CODE = /\.(c|cc|cpp|cxx|h|hh|hpp|cs|java|kt|kts|scala|go|rs|swift|m|mm|py|pyi|rb|php|js|mjs|cjs|ts|mts|cts|dart|lua|r|jl|ex|exs|erl|clj|hs|ml|fs|sh|bash|zsh|ps1|pl|sol|zig|nim|gd|shader|hlsl|glsl|cu|wgsl|proto|graphql|gql)$/i;
const CONFIG = /\.(json|ya?ml|toml|ini|cfg|conf|env|properties|plist)$|(^|\/)(Dockerfile|docker-compose[\w.-]*|\.env[\w.-]*|nginx[\w.-]*|Makefile|\.eslintrc[\w.-]*|tsconfig[\w.-]*|vite\.config\.\w+)$/i;

/** One kind per file, most specific first: a test under components/ is a test, package.json is deps, not config. */
export function fileKind(path: string): FileKind {
  if (TEST.test(path)) return 'test';
  if (CI.test(path)) return 'ci';
  if (DEPS.test(path)) return 'deps';
  if (MIGRATION.test(path)) return 'migration';
  if (DOCS.test(path)) return 'docs';
  if (UI.test(path)) return 'ui';
  if (CONFIG.test(path)) return 'config';
  if (CODE.test(path)) return 'code';
  return 'other'; // assets, binaries, generated files, editor metadata
}

export function sessionFacts(s: Session, story: Story, review: TestReview = buildTestReview(s)): SessionFacts {
  const changed = s.files.filter((f) => f.editCount > 0 && f.versions.some((v) => v.eventId && !v.sideEffect));
  const fileKinds: Partial<Record<FileKind, number>> = {};
  for (const f of changed) {
    const k = fileKind(displayPath(s, f.path));
    fileKinds[k] = (fileKinds[k] || 0) + 1;
  }
  const actions = s.events.filter((e) => e.category !== 'message' && e.category !== 'thinking' && e.category !== 'prompt' && e.category !== 'system');
  const shell = (re: RegExp) => actions.filter((e) => e.shellKind === 'vcs' && re.test(String(e.subtitle || ''))).length;
  const checks = s.events.filter((e) => e.category === 'test' || e.shellKind === 'build');
  return {
    steps: actions.length,
    requests: story.tasks.filter((t) => t.prompt).length,
    answerOnlyRequests: story.tasks.filter((t) => t.prompt && t.answerOnly).length,
    activeMs: s.stats.activeMs,
    counts: { ...s.stats.counts },
    filesChanged: changed.length,
    filesCreated: changed.filter((f) => f.created).length,
    filesDeleted: changed.filter((f) => f.deleted).length,
    linesAdded: s.stats.added,
    linesRemoved: s.stats.removed,
    fileKinds,
    testRuns: review.runs.length,
    testRunsFailed: review.runs.filter((r) => r.result === 'fail').length,
    lastTest: s.stats.lastTest,
    testFileEdits: review.testEdits.length,
    weakeningTestEdits: review.testEdits.filter((t) => t.weakens).length,
    editsAfterLastTest: review.runs.length ? review.afterLast.length : 0,
    failedSteps: actions.filter((e) => e.status === 'error').length,
    failedChecks: checks.filter((e) => e.testResult === 'fail' || (e.shellKind === 'build' && e.status === 'error')).length,
    reversions: s.events.filter((e) => e.flags.includes('reverts')).length,
    loops: s.stats.loops,
    deadEnds: s.stats.deadEnds,
    commits: shell(/\bgit\s+commit\b/),
    pushes: shell(/\bgit\s+push\b/),
    pullRequests: actions.filter((e) => /\bgh\s+pr\s+create\b|pull request/i.test(String(e.subtitle || ''))).length,
    installs: actions.filter((e) => e.shellKind === 'install').length,
    delegations: s.events.filter((e) => e.category === 'delegate').length,
    subagents: new Set(s.events.filter((e) => e.agentId !== 'main').map((e) => e.agentId)).size,
    modelCalls: s.usage.length,
    recordedCost: !!s.recordedCost,
  };
}
