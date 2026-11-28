// What the agent knows about the project, and what it changed of it. Two views read this:
//   - Memory edits (docs): the instruction and memory files the agent wrote in this session (knowledgeEdits).
//   - Knowledge (cross-task): the project's instruction and memory files across its sessions (knowledgeGrid), and
//     what was loaded at the start of this one (Session.loadedContext).
//
// Scope is this project only: the project's CLAUDE.md / AGENTS.md files and its own memory folder. The person's
// files for every project (~/.claude/CLAUDE.md) and other projects' memories are left out for now; widening that is a
// matter of the `scope` filter here and the server's file list (server/knowledge.mjs).
//
// Everything here is Recorded (what the log shows was loaded, read or written) or Derived (diffs, whether the index
// lists a memory, whether a file a memory names is still in the project). Nothing is Inferred.
import type { FileHistory, KnowledgeKind, KnowledgeScope, LoadedContext, Session, TraceEvent } from '@atv/model';
import { basename, indexedMemories, knowledgeFileOf, parseMemoryNote, slugMatches, type MemoryNote } from '@atv/ingest';
import { countChanges, lineDiff, type DiffLine } from './diff.ts';
import { eventChanges } from './story.ts';

export const KNOWLEDGE_KIND: Record<KnowledgeKind, { label: string; plural: string }> = {
  instructions: { label: 'Instructions', plural: 'Instructions' },
  'memory-index': { label: 'Memory index', plural: 'Memory index' },
  memory: { label: 'Memory', plural: 'Memories' },
};

/** A knowledge file of this project, or null (not a knowledge file, the person's own, or another project's memory). */
export function projectKnowledge(path: string, cwd: string | undefined): { kind: KnowledgeKind; scope: KnowledgeScope } | null {
  const k = knowledgeFileOf(path);
  if (!k || k.scope !== 'project') return null;
  if (k.slug) return cwd && !slugMatches(k.slug, cwd) ? null : { kind: k.kind, scope: k.scope };
  // an instruction file outside the project folder (~/CLAUDE.md, a parent's) is not this project's
  const c = cwd?.replace(/\\/g, '/').replace(/\/$/, '');
  if (c && !path.replace(/\\/g, '/').startsWith(c + '/')) return null;
  return { kind: k.kind, scope: k.scope };
}

/** A short name for a knowledge file: memory files by their folder ("memory/x.md"), the rest relative to the project. */
export function knowledgeName(path: string, cwd?: string): string {
  const p = path.replace(/\\/g, '/');
  // memory under a config dir other than ~/.claude (CLAUDE_CONFIG_DIR) names it, so two folders' files don't read alike
  const mem = p.match(/(?:^|\/)(\.claude[^/]*)\/projects\/[^/]+\/memory\/([^/]+\.md)$/);
  if (mem) return (mem[1] === '.claude' ? '' : mem[1] + ' ') + 'memory/' + mem[2];
  if (/\/memory\/[^/]+\.md$/.test(p)) return 'memory/' + basename(p);
  const c = cwd?.replace(/\\/g, '/').replace(/\/$/, '');
  if (c && p.startsWith(c + '/')) return p.slice(c.length + 1);
  return p;
}

// ── this session ─────────────────────────────────────────────────────────────────────────────────────────────────

export type KnowledgeOp = 'created' | 'changed' | 'deleted';

export interface KnowledgeEdit {
  path: string;
  name: string;
  kind: KnowledgeKind;
  op: KnowledgeOp;
  history: FileHistory;
  /** The steps that changed it, in order (Recorded). */
  steps: TraceEvent[];
  /** Steps that read it during the session (Recorded). */
  reads: TraceEvent[];
  /** Lines in and out over the whole session (Derived). */
  added: number;
  removed: number;
  /** Before → after over the session; a fragment when the full file isn't in the log. */
  lines: DiffLine[];
  fragment: boolean;
  /** The file's text after the session, when the log holds all of it. */
  after: string | null;
  /** The request it was written under: your message before the first change. */
  request: TraceEvent | null;
  /** Your request names memory or an instruction file ("remember…", "add to CLAUDE.md"). Derived from its words. */
  asked: boolean;
  /** What the agent said just before the first change. */
  said: TraceEvent | null;
  /** For a memory file: its frontmatter and body after the session. */
  note: MemoryNote | null;
  /**
   * For a memory file: whether the memory index lists it at the end of the session (true / false), or null when the
   * index's text isn't in the log. A memory the index doesn't list won't be in the next session's context.
   */
  indexed: boolean | null;
}

const ASK_RE = /\b(remember|memor(y|ies|i[sz]e)|note (it|this|that)( down)?|save (it|this|that)|keep in mind|for next time|claude\.md|agents\.md)\b/i;

/** The knowledge files this session changed, in the order it first changed them. */
export function knowledgeEdits(s: Session): KnowledgeEdit[] {
  const out: KnowledgeEdit[] = [];
  const prompts = s.events.filter((e) => e.category === 'prompt' && !e.sidechain);
  const indexText = memoryIndexText(s);
  for (const f of s.files) {
    const k = projectKnowledge(f.path, s.cwd);
    if (!k) continue;
    const changed = f.versions.filter((v) => v.kind !== 'baseline' && v.eventId);
    if (!changed.length) continue;
    const steps = [...new Set(changed.map((v) => v.eventId!))].map((id) => s.byId.get(id)).filter((e): e is TraceEvent => !!e).sort((a, b) => a.seq - b.seq);
    if (!steps.length) continue;
    const reads = f.readIds.map((id) => s.byId.get(id)).filter((e): e is TraceEvent => !!e);
    const first = f.versions[0];
    const last = f.versions[f.versions.length - 1];
    const op: KnowledgeOp = last.kind === 'delete' ? 'deleted' : f.created || first.kind === 'create' ? 'created' : 'changed';
    const before = first.kind === 'baseline' ? first.content : op === 'created' ? '' : null;
    const after = last.kind === 'delete' ? '' : last.content;
    let lines: DiffLine[];
    let fragment = false;
    if (before != null && after != null) lines = lineDiff(before, after);
    else {
      // the whole file isn't in the log: show each step's change in turn
      lines = steps.flatMap((e) => eventChanges(s, e).filter((c) => c.path === f.path).flatMap((c) => c.lines));
      fragment = true;
    }
    const c = countChanges(lines);
    const request = [...prompts].reverse().find((p) => p.seq < steps[0].seq) ?? null;
    const said = (steps[0].reasonIds ?? []).map((id) => s.byId.get(id)).filter((e): e is TraceEvent => !!e && e.category === 'message').pop() ?? null;
    const note = k.kind === 'memory' && after ? parseMemoryNote(after) : null;
    const indexed = k.kind !== 'memory' || op === 'deleted' ? null : indexText == null ? null : indexedMemories(indexText).includes(basename(f.path));
    out.push({
      path: f.path,
      name: knowledgeName(f.path, s.cwd),
      kind: k.kind,
      op,
      history: f,
      steps,
      reads,
      added: c.added || changed.reduce((n, v) => n + v.added, 0),
      removed: c.removed || changed.reduce((n, v) => n + v.removed, 0),
      lines,
      fragment,
      after,
      request,
      asked: !!request?.text && ASK_RE.test(request.text),
      said,
      note,
      indexed,
    });
  }
  return out.sort((a, b) => a.steps[0].seq - b.steps[0].seq);
}

/** The memory index's text as the session left it: its last full version in the log, or the copy loaded at the start. */
function memoryIndexText(s: Session): string | null {
  const f = s.files.find((x) => projectKnowledge(x.path, s.cwd)?.kind === 'memory-index');
  const last = f?.versions[f.versions.length - 1];
  if (last && last.kind !== 'delete' && last.content != null) return last.content;
  const loaded = s.loadedContext?.find((c) => c.kind === 'memory-index' && c.scope === 'project');
  return loaded ? loaded.content : null;
}

/** Reads of the project's knowledge files during the session (the agent opening a memory, re-reading CLAUDE.md). */
export function knowledgeReads(s: Session): TraceEvent[] {
  return s.events.filter((e) => e.touches.some((t) => (t.op === 'read' || t.op === 'search') && projectKnowledge(t.path, s.cwd)));
}

/** The project's files loaded at the start (this project only), or null when the log doesn't record what was loaded. */
export function projectContext(s: Session): LoadedContext[] | null {
  if (!s.loadedContext) return null;
  return s.loadedContext.filter((c) => c.scope === 'project' && (c.kind !== 'memory-index' || !knowledgeFileOf(c.path)?.slug || projectKnowledge(c.path, s.cwd)));
}

/** Rough tokens for a text: about four characters each. Derived; only for the size of a share, never a bill. */
export const approxTokens = (chars: number) => Math.round(chars / 4);

// ── across the project's sessions ────────────────────────────────────────────────────────────────────────────────

export type KnowledgeTouchOp = 'create' | 'edit' | 'delete' | 'read';

/** One session's dealings with the project's knowledge files: the shape the server sends for each log. */
export interface SessionKnowledge {
  key: string; // "source:id", the URL's session segment
  when: number;
  title?: string;
  harness?: string;
  /** Knowledge files loaded at the start (Recorded), or null when that log doesn't say. */
  loaded: { path: string; hash: string; chars: number }[] | null;
  touches: { path: string; op: KnowledgeTouchOp; ts: number | null }[];
  /** About the session, when its log was read: your first request (shortened), its length and who did the work. */
  prompt?: string;
  steps?: number;
  durationMs?: number | null;
  agent?: string;
  model?: string;
  /** Claude's one-sentence summary of the session (the classifier's `goal`), when it has read it. Inferred. */
  summary?: string;
  /** Claude hasn't read it yet, and could be asked (the server can build its digest). */
  summarizable?: boolean;
}

/** Your request without the greeting it opens with ("Hello Claude! Can you…" → "Can you…"), for a label. */
export function withoutGreeting(text: string): string {
  const t = text.replace(/^\s*(?:(?:hello|hi|hey|good (?:morning|afternoon|evening))\b(?: there)?[ ,]*(?:claude|codex)?\b[!.,:;\s]*)+/i, '').trim();
  return t ? t[0].toUpperCase() + t.slice(1) : text.trim();
}

/**
 * Your first request as one line for a label. A message sent too early and then sent again in full ("Unify the top bar
 * (the" followed by the whole sentence) is the full one: while the next message starts with this one's text, take it.
 * A pasted block (<pasted_content …>…</pasted_content>) reads "[pasted text]"; the step drawer keeps all of it.
 */
export function firstRequest(events: TraceEvent[]): string | undefined {
  const prompts = events.filter((e) => e.category === 'prompt' && !e.sidechain && e.text?.trim()).map((e) => labelText(e.text!));
  let text = prompts[0];
  for (let i = 1; text && i < prompts.length && prompts[i].length > text.length && prompts[i].startsWith(text); i++) text = prompts[i];
  return text || undefined;
}

/** A message as one line: pasted blocks folded, whitespace collapsed. */
export function labelText(t: string): string {
  return t
    .replace(/<pasted_content\b[^>]*>[\s\S]*?<\/pasted_content\b[^>]*>/gi, ' [pasted text] ')
    .replace(/<pasted_content\b[^>]*>[\s\S]*$/i, ' [pasted text] ') // cut off before its end
    .replace(/\s+/g, ' ')
    .replace(/\(\s*\[pasted text\]\s*\)/g, '([pasted text])')
    .trim();
}

/** What a session column says about itself, from its events. Pure, so the server and the open session share it. */
export function sessionAbout(events: TraceEvent[], agent?: string, model?: string): Pick<SessionKnowledge, 'prompt' | 'steps' | 'durationMs' | 'agent' | 'model'> {
  const ts = events.map((e) => e.ts).filter((t): t is number => t != null);
  const text = firstRequest(events);
  return {
    prompt: text ? (text.length > 300 ? text.slice(0, 299) + '…' : text) : undefined,
    steps: events.length,
    durationMs: ts.length > 1 ? Math.max(...ts) - Math.min(...ts) : null,
    agent,
    model,
  };
}

/** A knowledge file on disk now (from the server). */
export interface KnowledgeFileNow {
  path: string;
  kind: KnowledgeKind;
  text: string;
  size: number;
  mtime: number;
}

/** The project's knowledge files touched by one session's steps. Pure over events, so the server can run it per log. */
export function sessionKnowledgeTouches(events: TraceEvent[], cwd: string | undefined): SessionKnowledge['touches'] {
  const out: SessionKnowledge['touches'] = [];
  for (const e of events) {
    const done = new Set<string>();
    // an edit says whether it made the file (a Write the harness reports as a create); a touch only that it changed it
    for (const ed of e.edits) {
      if (!projectKnowledge(ed.path, cwd) || done.has(ed.path)) continue;
      done.add(ed.path);
      out.push({ path: ed.path, op: ed.kind === 'delete' ? 'delete' : ed.create ? 'create' : 'edit', ts: e.ts });
    }
    for (const t of e.touches) {
      if (done.has(t.path) || !projectKnowledge(t.path, cwd)) continue;
      done.add(t.path);
      const op: KnowledgeTouchOp = t.op === 'create' ? 'create' : t.op === 'delete' ? 'delete' : t.op === 'edit' || t.op === 'move' ? 'edit' : 'read';
      out.push({ path: t.path, op, ts: e.ts });
    }
  }
  return out;
}

export type CellMark = 'created' | 'changed' | 'deleted' | 'loaded' | 'read';

export interface KnowledgeRow {
  path: string;
  name: string;
  kind: KnowledgeKind;
  /** On disk now (null when the server couldn't look: the project folder isn't on this machine). */
  now: KnowledgeFileNow | null;
  /** Per column, what that session did with this file. */
  cells: CellMark[][];
  /** The column of the session that created it; null when it was made before these logs (or the log doesn't say). */
  bornIn: number | null;
  /** The last column that changed it. */
  lastChangedIn: number | null;
  /** Columns that loaded or read it. */
  usedIn: number;
}

export interface KnowledgeGrid {
  columns: SessionKnowledge[]; // oldest first
  rows: KnowledgeRow[];
  /** The open session's column, or -1 when it isn't among the logs. */
  current: number;
}

const KIND_ORDER: KnowledgeKind[] = ['instructions', 'memory-index', 'memory'];
const MARK_ORDER: CellMark[] = ['created', 'changed', 'deleted', 'loaded', 'read'];

/**
 * Knowledge files × sessions: rows are the project's instruction and memory files (on disk now, or seen in a log),
 * columns its sessions in time order. Only sessions that touched or loaded a knowledge file get a column, plus the open
 * one, so a long history stays readable.
 */
export function knowledgeGrid(files: KnowledgeFileNow[], sessions: SessionKnowledge[], currentKey: string, cwd: string | undefined, diskKnown = true): KnowledgeGrid {
  const columns = sessions.filter((s) => s.key === currentKey || s.touches.length || s.loaded?.length).sort((a, b) => a.when - b.when);
  const current = columns.findIndex((c) => c.key === currentKey);
  const rows = new Map<string, KnowledgeRow>();
  const row = (path: string, kind: KnowledgeKind) => {
    let r = rows.get(path);
    if (!r) {
      r = { path, name: knowledgeName(path, cwd), kind, now: null, cells: columns.map(() => []), bornIn: null, lastChangedIn: null, usedIn: 0 };
      rows.set(path, r);
    }
    return r;
  };
  for (const f of files) row(f.path, f.kind).now = f;
  columns.forEach((c, i) => {
    const mark = (path: string, m: CellMark) => {
      const k = projectKnowledge(path, cwd);
      if (!k) return;
      const cell = row(path, k.kind).cells[i];
      if (!cell.includes(m)) cell.push(m);
    };
    for (const l of c.loaded ?? []) mark(l.path, 'loaded');
    for (const t of c.touches) mark(t.path, t.op === 'create' ? 'created' : t.op === 'delete' ? 'deleted' : t.op === 'edit' ? 'changed' : 'read');
  });
  for (const r of rows.values()) {
    r.cells = r.cells.map((cell) => {
      // a file written in a session is also read there; the write is what matters
      const writes = cell.some((m) => m === 'created' || m === 'changed' || m === 'deleted');
      const kept = writes ? cell.filter((m) => m !== 'read') : cell;
      // created then changed in one session is still a creation
      return (kept.includes('created') ? kept.filter((m) => m !== 'changed') : kept).sort((a, b) => MARK_ORDER.indexOf(a) - MARK_ORDER.indexOf(b));
    });
    r.cells.forEach((cell, i) => {
      if (cell.includes('created') && r.bornIn == null) r.bornIn = i;
      if (cell.some((m) => m === 'created' || m === 'changed' || m === 'deleted')) r.lastChangedIn = i;
      if (cell.includes('loaded') || cell.includes('read')) r.usedIn++;
    });
  }
  // a file no session wrote, that isn't on disk now and was never used, is noise from a stray mention
  const list = [...rows.values()].filter((r) => r.now || r.lastChangedIn != null || r.usedIn || !diskKnown);
  list.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || (b.lastChangedIn ?? -1) - (a.lastChangedIn ?? -1) || a.name.localeCompare(b.name));
  return { columns, rows: list, current };
}

// ── staleness ────────────────────────────────────────────────────────────────────────────────────────────────────

// only file types the server's project scan lists (server/projects.mjs listTree), so a .csv or .jsonl never reads as gone
const CODE_EXT = 'ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|rb|php|cs|cpp|c|h|hpp|swift|css|scss|html|vue|svelte|json|ya?ml|toml|sql|sh|md|mdx|txt';
const EXT_RE = new RegExp(`\\.(${CODE_EXT})$`, 'i');

/**
 * File paths a memory or instruction file names that aren't in the project now (Derived). Only clear path-like tokens
 * count: something with a folder (`src/app.ts`, `docs/PLAN.md`) or a code file's name; URLs, home paths, globs and
 * product names (Node.js) are skipped. A short path matches a longer one with the same folders in order
 * (`ingest/shell.ts` is `packages/ingest/src/shell.ts`). A missing file is a sign the knowledge is out of date, not proof.
 */
export function missingFiles(text: string, projectFiles: readonly string[]): string[] {
  const rels = projectFiles.map((f) => f.replace(/\\/g, '/'));
  const byName = new Map<string, string[]>();
  for (const r of rels) {
    const n = basename(r);
    const list = byName.get(n);
    if (list) list.push(r);
    else byName.set(n, [r]);
  }
  const tokens = new Set<string>();
  const re = new RegExp(`(?<![\\w@:/.~-])((?:[\\w.-]+/)+[\\w.-]+\\.\\w{1,5}|[\\w-]+\\.(?:${CODE_EXT}))(?![\\w/])`, 'g');
  for (const m of text.replace(/https?:\/\/\S+/g, ' ').matchAll(re)) {
    const t = m[1].replace(/^\.\//, '');
    if (/^\.\.?\//.test(t) || /[*{}]/.test(t) || /^\d/.test(t) || !EXT_RE.test(t)) continue;
    if (!t.includes('/') && /^[A-Z][a-z]+\.js$/.test(t)) continue; // Node.js, Vue.js
    const dirs = t.split('/').slice(0, -1);
    if (dirs.some((d) => EXT_RE.test(d))) continue; // "Grid.tsx/Ledger.tsx" lists two files, it isn't a path
    tokens.add(t);
  }
  const out: string[] = [];
  for (const t of tokens) {
    const same = byName.get(basename(t)) ?? [];
    const dirs = t.split('/').slice(0, -1);
    const found = same.some((r) => {
      if (!dirs.length || r === t || r.endsWith('/' + t)) return true;
      // the folders in order, gaps allowed
      const parts = r.split('/').slice(0, -1);
      let i = 0;
      for (const p of parts) if (p === dirs[i]) i++;
      return i === dirs.length;
    });
    if (!found) out.push(t);
  }
  return out;
}
