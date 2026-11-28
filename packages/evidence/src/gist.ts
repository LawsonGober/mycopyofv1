// Casual names for what the agent was doing. A developer skimming a session thinks "it was reading, then
// writing, then testing", not "Read, Grep, apply_patch, exec_command". Every event maps to one gist; the gists
// fold into six families that share a color everywhere (flow nodes, timeline lanes, search results).
import type { TraceEvent } from '@atv/model';
import { commandOf } from '@atv/ingest';

export type Gist =
  | 'asked'
  | 'reading'
  | 'searching'
  | 'exploring'
  | 'researching'
  | 'planning'
  | 'writing'
  | 'writing-tests'
  | 'deleting'
  | 'testing'
  | 'building'
  | 'checking-ui'
  | 'running'
  | 'installing'
  | 'git'
  | 'sharing'
  | 'delegating'
  | 'explaining'
  | 'reporting'
  | 'thinking'
  | 'setup';

export type Family = 'talk' | 'understand' | 'plan' | 'change' | 'check' | 'operate';

export const GIST: Record<Gist, { label: string; family: Family; help: string }> = {
  asked: { label: 'You asked', family: 'talk', help: 'A prompt from the person' },
  reading: { label: 'Reading', family: 'understand', help: 'Opened files to read them' },
  searching: { label: 'Searching', family: 'understand', help: 'Searched or listed files' },
  exploring: { label: 'Looking around', family: 'understand', help: 'Read and searched files' },
  researching: { label: 'Researching', family: 'understand', help: 'Looked something up on the web' },
  planning: { label: 'Planning', family: 'plan', help: 'Wrote or updated a plan or to-do list' },
  writing: { label: 'Writing code', family: 'change', help: 'Created or edited files' },
  'writing-tests': { label: 'Writing tests', family: 'change', help: 'Created or edited test files' },
  deleting: { label: 'Deleting', family: 'change', help: 'Deleted files' },
  testing: { label: 'Testing', family: 'check', help: 'Ran tests or another correctness check' },
  building: { label: 'Building', family: 'check', help: 'Built, compiled or type-checked' },
  'checking-ui': { label: 'Checking the UI', family: 'check', help: 'Looked at the app in a browser or simulator' },
  running: { label: 'Running commands', family: 'operate', help: 'Ran a shell command or tool' },
  installing: { label: 'Installing', family: 'operate', help: 'Installed packages' },
  git: { label: 'Using git', family: 'operate', help: 'Ran git or GitHub commands' },
  sharing: { label: 'Sharing', family: 'operate', help: 'Sent a message, file or page outside the session' },
  delegating: { label: 'Delegating', family: 'plan', help: 'Handed work to a sub-agent' },
  explaining: { label: 'Explaining', family: 'talk', help: 'The agent said what it was doing' },
  reporting: { label: 'Reported back', family: 'talk', help: 'The agent’s closing message for this request' },
  thinking: { label: 'Thinking', family: 'understand', help: 'The model’s reasoning, when the log has it' },
  setup: { label: 'Setup', family: 'operate', help: 'Harness bookkeeping' },
};

export const FAMILY: Record<Family, { label: string; color: string }> = {
  talk: { label: 'Conversation', color: 'var(--f-talk)' },
  understand: { label: 'Understanding', color: 'var(--f-understand)' },
  plan: { label: 'Planning', color: 'var(--f-plan)' },
  change: { label: 'Changing code', color: 'var(--f-change)' },
  check: { label: 'Checking', color: 'var(--f-check)' },
  operate: { label: 'Commands', color: 'var(--f-operate)' },
};

export const FAMILIES: Family[] = ['talk', 'understand', 'plan', 'change', 'check', 'operate'];

const TEST_PATH = /(^|\/)(tests?|__tests__|spec|specs)\/|[._-](test|spec)s?\.[a-z0-9]+$|(^|\/)test_[^/]+\.py$|_test\.(go|py|rb|exs?)$|Tests?\.(cs|java|kt|swift)$/i;
export const isTestPath = (p: string) => TEST_PATH.test(p);
/** Docs and images: editing them doesn't make an earlier test run stale. */
export const isDocPath = (p: string) => /\.(md|mdx|txt|rst|adoc|png|jpe?g|gif|svg|pdf)$|(^|\/)(LICENSE|CHANGELOG|NOTES)[^/]*$/i.test(p);

const UI_TOOL = /browser|preview|playwright|puppeteer|screenshot|simulator|chrome|computer_use|computer$/i;
const SHARE_TOOL = /artifact|senduserfile|send_?message|reply|react|slack|notify|push_?notification|email|post_|comment/i;
const PLAN_TOOL = /todo|update_plan|plan$|wrap_up|mark_chapter|exitplanmode|enterplanmode/i;
const WEB_TOOL = /websearch|webfetch|web_search|fetch_url|search_web/i;

export function gistOf(e: TraceEvent): Gist {
  const tool = e.tool || '';
  switch (e.category) {
    case 'prompt':
      return 'asked';
    case 'thinking':
      return 'thinking';
    case 'message':
      return 'explaining';
    case 'system':
      return 'setup';
    case 'plan':
      return 'planning';
    case 'delegate':
      return 'delegating';
    case 'test':
      return e.shellKind === 'build' ? 'building' : 'testing';
    case 'edit': {
      const paths = e.edits.map((x) => x.path).concat(e.touches.filter((t) => t.op !== 'read' && t.op !== 'search').map((t) => t.path));
      if (e.edits.length && e.edits.every((x) => x.kind === 'delete')) return 'deleting';
      if (paths.length && paths.every(isTestPath)) return 'writing-tests';
      return 'writing';
    }
    case 'explore': {
      if (WEB_TOOL.test(tool)) return 'researching';
      if (e.touches.length && e.touches.every((t) => t.op === 'read')) return 'reading';
      if (/^(Read|view|read_file|ReadFile|open_file)$/i.test(tool)) return 'reading';
      const cmd = commandOf(e.input) || '';
      if (/^\s*(cat|sed -n|head|tail|less|bat|nl|wc)\b/.test(cmd)) return 'reading';
      if (/^\s*git\b/.test(cmd)) return 'git';
      return 'searching';
    }
    case 'run': {
      if (PLAN_TOOL.test(tool)) return 'planning';
      if (UI_TOOL.test(tool)) return 'checking-ui';
      if (WEB_TOOL.test(tool)) return 'researching';
      if (SHARE_TOOL.test(tool) && !/bash|exec|shell|command/i.test(tool)) return 'sharing';
      if (e.shellKind === 'build') return 'building';
      if (e.shellKind === 'install') return 'installing';
      if (e.shellKind === 'vcs') return 'git';
      if (e.shellKind === 'test') return 'testing';
      const cmd = commandOf(e.input) || '';
      if (/^\s*(gh|git)\b/.test(cmd)) return 'git';
      return 'running';
    }
  }
  return 'running';
}

/** Events that become steps in the flow and the timeline (narration and bookkeeping ride along). */
export const isStep = (g: Gist) => g !== 'thinking' && g !== 'setup' && g !== 'explaining';

/** Steps that fold together when they sit next to each other: reads and searches are one act of looking around. */
export function foldKey(g: Gist): string {
  if (g === 'reading' || g === 'searching' || g === 'exploring') return 'understand';
  if (g === 'running' || g === 'installing') return 'operate';
  return g;
}

/** "mcp__hearthbot__fetch_thread" → "hearthbot · fetch thread"; uuid-named servers keep only the tool name. */
export function toolLabel(tool: string | undefined): string {
  if (!tool) return '';
  const m = tool.match(/^mcp__(.+?)__(.+)$/);
  const human = (x: string) => x.replace(/[_-]+/g, ' ').trim();
  if (!m) return human(tool);
  const server = /^[0-9a-f]{8}-[0-9a-f-]{20,}$/i.test(m[1]) || /^ccd_/.test(m[1]) ? '' : human(m[1].replace(/^claude_/i, ''));
  return server ? `${server} · ${human(m[2])}` : human(m[2]);
}
