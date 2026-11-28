// Knowledge files: what tells an agent about a project (CLAUDE.md, AGENTS.md) and what it keeps about one (Claude
// Code's auto-memory folder). Where these live and how a memory file is laid out is vendor detail, so it is read here
// and nowhere else; @atv/evidence and the server get the model's KnowledgeKind and KnowledgeScope.
import type { KnowledgeKind, KnowledgeScope, LoadedContext } from '@atv/model';
import { basename, hashText } from './util.ts';

// <config dir>/projects/<project slug>/memory/<file>.md: the config dir is ~/.claude unless CLAUDE_CONFIG_DIR moves it
const MEMORY_RE = /\/projects\/(-[^/]+)\/memory\/([^/]+\.md)$/;
const INSTRUCTION_NAMES = new Set(['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'AGENTS.override.md']);
// the person's own files, loaded for every project: ~/.claude/CLAUDE.md, ~/.codex/AGENTS.md
const USER_RE = /^~\/\.(claude[^/]*|codex)\/(CLAUDE|AGENTS)(\.override)?\.md$/;

export interface KnowledgeFile {
  kind: KnowledgeKind;
  scope: KnowledgeScope;
  /** For a memory file, the project slug of the folder it is in (Claude Code names it after the project's path). */
  slug?: string;
}

/** Is this path a knowledge file, and which kind? Paths as logged, home shown as ~, forward slashes. */
export function knowledgeFileOf(path: string): KnowledgeFile | null {
  const p = path.replace(/\\/g, '/');
  const m = p.match(MEMORY_RE);
  if (m) return { kind: m[2] === 'MEMORY.md' ? 'memory-index' : 'memory', scope: 'project', slug: m[1] };
  const name = basename(p);
  if (!INSTRUCTION_NAMES.has(name)) return null;
  return { kind: 'instructions', scope: USER_RE.test(p) ? 'user' : 'project' };
}

/** The folder name Claude Code gives a project's logs and memory: every character but letters and digits becomes "-". */
export function claudeProjectSlug(cwd: string): string {
  return cwd.replace(/\\/g, '/').replace(/[^A-Za-z0-9]/g, '-');
}

/** Does this memory slug belong to the project at `cwd`? Paths may be redacted (~), so compare on the tail. */
export function slugMatches(slug: string, cwd: string | undefined): boolean {
  if (!cwd) return false;
  // redaction turns /home/<user> into ~ in paths and -home-<user> into -~ in folder names (redact.ts); compare that way
  const norm = (s: string) => s.replace(/^-(?:home|Users)-[^-]+(?=-|$)/, '-~');
  const c = cwd.replace(/\\/g, '/');
  const want = c.startsWith('~') ? '-~' + claudeProjectSlug(c.slice(1)) : claudeProjectSlug(c);
  return norm(slug) === norm(want);
}

export interface MemoryNote {
  name?: string;
  description?: string;
  /** user, feedback, project or reference in Claude Code's scheme; whatever the file says otherwise. */
  type?: string;
  body: string;
  /** Memories the body links to with [[name]]. */
  links: string[];
}

/** A memory file: YAML-ish frontmatter (name, description, type or metadata.type) and a Markdown body. */
export function parseMemoryNote(text: string): MemoryNote {
  const m = text.match(/^---\s*\n([\s\S]*?)\n---\s*\n?/);
  const head = m ? m[1] : '';
  const body = m ? text.slice(m[0].length) : text;
  const field = (k: string) => head.match(new RegExp(`^\\s*${k}:\\s*(.+)$`, 'm'))?.[1].trim().replace(/^["']|["']$/g, '');
  return { name: field('name'), description: field('description'), type: field('type'), body: body.trim(), links: [...new Set([...body.matchAll(/\[\[([^\]]+)\]\]/g)].map((x) => x[1].trim()))] };
}

/** The memory files an index lists: Markdown links to sibling .md files (`- [Title](file.md) — hook`). */
export function indexedMemories(indexText: string): string[] {
  return [...new Set([...indexText.matchAll(/\]\(([^)\s]+\.md)\)/g)].map((x) => basename(x[1])))];
}

/** Claude Code's `instructions` attachment: [{ path, type: Project | User | Local | AutoMem | Managed …, content }]. */
export function claudeInstructions(files: unknown, line: number): LoadedContext[] {
  if (!Array.isArray(files)) return [];
  const out: LoadedContext[] = [];
  for (const f of files) {
    if (!f || typeof f !== 'object' || typeof (f as any).path !== 'string') continue;
    const { path, type, content } = f as { path: string; type?: string; content?: unknown };
    const text = typeof content === 'string' ? content : '';
    const known = knowledgeFileOf(path);
    const layer = String(type || 'Other');
    const kind: KnowledgeKind = known?.kind ?? (/mem/i.test(layer) ? 'memory-index' : 'instructions');
    const scope: KnowledgeScope = /^(User|Managed|Enterprise)$/i.test(layer) ? 'user' : (known?.scope ?? 'project');
    out.push({ path, kind, scope, layer, content: text, chars: text.length, hash: hashText(text), line });
  }
  return out;
}

/** Codex sends AGENTS.md as a user turn: "# AGENTS.md instructions for <cwd>\n\n<INSTRUCTIONS>…</INSTRUCTIONS>". */
export function codexInstructions(text: string, line: number): LoadedContext | null {
  const m = text.match(/^#\s*AGENTS\.md instructions for (.+?)\s*\n+(?:<INSTRUCTIONS>\s*)?([\s\S]*?)(?:\s*<\/INSTRUCTIONS>)?\s*$/);
  if (!m) return null;
  const dir = m[1].trim().replace(/\/$/, '');
  const content = m[2];
  return { path: dir + '/AGENTS.md', kind: 'instructions', scope: 'project', layer: 'AGENTS.md', content, chars: content.length, hash: hashText(content), line };
}
