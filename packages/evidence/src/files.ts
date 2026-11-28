// Rebuild each file's history from the edits in the log: every change becomes a version.
// Full content is known after a Write, a whole-file Read, or Claude's recorded originalFile; Edits and
// patches are then applied on top. When we lose track of the full text we keep the edited fragment.
import type { EditOp, FileHistory, FileVersion, TraceEvent, UnifiedHunk } from '@atv/model';
import { hashText, isWinPath, relPath } from '@atv/ingest';
import { countChanges, lineDiff, splitLines, touchedNewLines } from './diff.ts';
import { enclosing, langOf, symbolsIn } from './symbols.ts';

interface FState {
  hist: FileHistory;
  content: string | null; // current full text, null when unknown
  exists: boolean | null;
  hashes: Map<string, number>; // hash → first version with it
}

const SKIP = /\/AppData\/Local\/Temp\/|^[A-Z]:\/Windows\/|\/\.vs\/|^(\/dev\/|\/tmp\/|\/private\/(tmp|var)\/|\/proc\/|\/var\/folders\/)|\/scratchpad\/|\/\.claude\/|\/\.codex\/|\/node_modules\/|\/__pycache__\/|\/\.git\/|\/(_build|build|dist|target|\.cache|\.venv|venv)\/|\.(o|so|a|pyc|bin|exe|dll|dylib|ptx|cubin|fatbin|png|jpg|gif|pt|pth|npy|npz)$/;

// the agent's memory files live under ~/.claude, which SKIP drops as harness clutter; they are its own notes about the
// project, so they keep a history (the Memory edits view reads it)
const KEEP = /\/projects\/-[^/]+\/memory\/[^/]+\.md$/;
const kept = (p: string) => !SKIP.test(p) || KEEP.test(p);

export function buildFileHistories(events: TraceEvent[], seen: Map<string, { path: string; content: string }[]>, cwd: string | undefined, sessionKey: string): FileHistory[] {
  const files = new Map<string, FState>();
  unifyWindowsCase(events, seen);

  const get = (path: string): FState => {
    let f = files.get(path);
    if (!f) {
      f = { hist: { path, display: relPath(path, cwd), versions: [], readIds: [], editCount: 0, created: false, deleted: false }, content: null, exists: null, hashes: new Map() };
      files.set(path, f);
    }
    return f;
  };

  let sideEffect = false; // set while applying an op that a command made as a side effect
  const push = (f: FState, ev: TraceEvent | null, kindIn: FileVersion['kind'], before: string | null, after: string | null, fragment?: { before: string; after: string }, approx?: boolean) => {
    const kind: FileVersion['kind'] = sideEffect && kindIn !== 'baseline' ? 'shell' : kindIn;
    const v = f.hist.versions.length;
    let added = 0;
    let removed = 0;
    let functions: string[] = [];
    const lang = langOf(f.hist.path);
    if (after != null && before != null) {
      const d = lineDiff(before, after);
      ({ added, removed } = countChanges(d));
      if (kind !== 'baseline') {
        const lines = splitLines(after);
        functions = enclosing(lines, touchedNewLines(d).slice(0, 200), lang);
      }
    } else if (fragment) {
      ({ added, removed } = countChanges(lineDiff(fragment.before, fragment.after)));
      functions = symbolsIn(fragment.after || fragment.before, lang);
    } else if (after != null && kind !== 'baseline') {
      added = splitLines(after).length;
      functions = symbolsIn(after, lang).slice(0, 4);
    }
    const hash = after != null ? hashText(after) : null;
    const ver: FileVersion = { v, eventId: ev?.id ?? null, seq: ev?.seq ?? -1, ts: ev?.ts ?? null, sessionKey, kind, content: after, fragment, hash, added, removed, approx, functions, sideEffect: sideEffect || undefined };
    if (hash != null) {
      const prev = f.hashes.get(hash);
      if (prev != null && prev < v - 1 && kind !== 'baseline') ver.revertOf = prev;
      if (prev == null) f.hashes.set(hash, v);
    }
    f.hist.versions.push(ver);
    if (kind !== 'baseline') f.hist.editCount++;
    if (ev) ev.versions.push({ path: f.hist.path, v });
    f.content = after;
  };

  /** What the file looked like before any edit, if a read told us. */
  const learn = (f: FState, content: string, ev: TraceEvent) => {
    if (!f.hist.versions.length) {
      push(f, null, 'baseline', null, content);
      f.hist.versions[0].seq = ev.seq;
      f.hist.versions[0].ts = ev.ts;
      f.exists = true;
      return;
    }
    if (f.content == null) {
      f.content = content; // back in sync after a fragment-only stretch
      return;
    }
    if (norm(f.content) !== norm(content)) {
      // Changed by something other than the agent's edit tools (a script, sed, git…).
      push(f, ev, 'shell', f.content, content, undefined, true);
    }
  };

  for (const ev of events) {
    for (const t of ev.touches) if (t.op === 'read' && kept(t.path)) get(t.path).hist.readIds.push(ev.id);
    const s = seen.get(ev.id);
    if (s) for (const x of s) if (kept(x.path)) learn(get(x.path), x.content, ev);
    if (!ev.edits.length) continue;
    if (ev.status === 'error') {
      if (!ev.flags.includes('failed-edit') && ev.category === 'edit') ev.flags.push('failed-edit');
      continue;
    }
    for (const op of groupOps(ev.edits)) {
      if (!kept(op.path)) continue;
      const f = get(op.path);
      sideEffect = !!op.sideEffect;
      apply(f, op, ev);
      sideEffect = false;
      if (op.movedTo) {
        const g = get(op.movedTo);
        if (!g.hist.versions.length) push(g, null, 'baseline', null, '');
        push(g, ev, 'create', '', f.hist.versions[f.hist.versions.length - 2]?.content ?? null);
        g.hist.created = true;
      }
    }
  }

  function apply(f: FState, op: EditOp, ev: TraceEvent) {
    const cur = f.content;
    if (!f.hist.versions.length) {
      // v0: unknown, unless the file is clearly being created.
      const creating = op.create || (op.kind === 'write' && !f.hist.readIds.length);
      push(f, null, 'baseline', null, creating ? '' : null);
      f.hist.versions[0].seq = ev.seq;
      if (creating) f.hist.created = true;
    }
    switch (op.kind) {
      case 'write': {
        if (op.append) {
          if (cur != null) push(f, ev, 'edit', cur, cur + (op.content ?? ''), undefined, true);
          else push(f, ev, 'edit', null, null, { before: '', after: op.content ?? '' }, true);
          return;
        }
        const kind = f.content === '' || op.create ? 'create' : 'write';
        push(f, ev, kind, cur, op.content ?? '', undefined, op.approx);
        f.exists = true;
        if (cur != null && cur.length > 400 && op.content != null) {
          const ver = f.hist.versions[f.hist.versions.length - 1];
          const total = Math.max(splitLines(cur).length, splitLines(op.content).length);
          if (total >= 30 && Math.min(ver.added, ver.removed) / total > 0.6 && !ev.flags.includes('rewrite')) ev.flags.push('rewrite');
        }
        return;
      }
      case 'replace': {
        if (op.group && op.group.length > 1) {
          // Several replacements in one call (MultiEdit, a python patch script): one version.
          let text = cur;
          let hits = 0;
          for (const g of op.group) {
            if (text != null && g.oldStr && text.includes(g.oldStr)) {
              hits++;
              // Python's str.replace replaces every match; the Edit tool only the first unless replace_all.
              text = g.replaceAll || g.approx ? text.split(g.oldStr).join(g.newStr ?? '') : text.replace(g.oldStr, () => g.newStr ?? '');
            } else if (!g.approx) text = null; // a tool edit that can't apply means our copy is stale
          }
          if (cur != null && text != null && hits) push(f, ev, 'edit', cur, text, undefined, op.approx);
          else {
            if (cur != null && !ev.flags.includes('unapplied')) ev.flags.push('unapplied');
            push(f, ev, 'edit', null, null, { before: op.group.map((g) => g.oldStr ?? '').join('\n⋯\n'), after: op.group.map((g) => g.newStr ?? '').join('\n⋯\n') }, op.approx);
            if (op.approx && cur != null && !hits) f.content = cur;
          }
          return;
        }
        const o = op.oldStr ?? '';
        const n = op.newStr ?? '';
        if (cur != null && o && cur.includes(o)) {
          const next = op.replaceAll || op.approx ? cur.split(o).join(n) : cur.replace(o, () => n);
          push(f, ev, 'edit', cur, next, undefined, op.approx);
        } else if (cur != null && !o) {
          push(f, ev, 'edit', cur, n);
        } else {
          if (cur != null && !ev.flags.includes('unapplied')) ev.flags.push('unapplied');
          push(f, ev, 'edit', null, null, { before: o, after: n }, op.approx);
          // A script's str.replace with no match changes nothing, so our copy is still good.
          if (op.approx && cur != null) f.content = cur;
        }
        return;
      }
      case 'patch':
      case 'hunks': {
        const hunks = op.hunks || [];
        if (cur != null) {
          const next = applyHunks(cur, hunks);
          if (next != null) {
            push(f, ev, 'edit', cur, next);
            return;
          }
          if (!ev.flags.includes('unapplied')) ev.flags.push('unapplied');
        }
        if (op.create && hunks.length) {
          push(f, ev, 'create', '', hunks.flatMap((h) => h.lines.filter((l) => l[0] === '+').map((l) => l.slice(1))).join('\n') + '\n');
          return;
        }
        const before = hunks.map((h) => h.lines.filter((l) => l[0] !== '+').map((l) => l.slice(1)).join('\n')).join('\n⋯\n');
        const after = hunks.map((h) => h.lines.filter((l) => l[0] !== '-').map((l) => l.slice(1)).join('\n')).join('\n⋯\n');
        push(f, ev, 'edit', null, null, { before, after });
        return;
      }
      case 'sed': {
        const next = cur != null ? applySed(cur, op.subs || []) : null;
        if (next != null) {
          if (next !== cur) push(f, ev, 'edit', cur, next, undefined, true);
          return;
        }
        push(f, ev, 'shell', null, null, undefined, true);
        f.content = null;
        return;
      }
      case 'delete':
        push(f, ev, 'delete', cur, '');
        f.exists = false;
        f.hist.deleted = true;
        return;
      case 'opaque':
      default:
        push(f, ev, 'shell', null, null, undefined, true);
        f.content = null;
        return;
    }
  }

  const out = [...files.values()].map((f) => f.hist).filter((h) => h.editCount > 0 || h.readIds.length > 0);
  markReverts(out, events);
  return out;
}

/** Replay sed substitutions (BRE or ERE → JS regex). Returns null if a pattern can't be translated. */
function applySed(text: string, subs: NonNullable<EditOp['subs']>): string | null {
  let out = text;
  for (const s of subs) {
    let src = s.re;
    if (!s.ere) src = src.replace(/\\([(){}+?|])/g, '\u0001$1').replace(/([(){}+?|])/g, '\\$1').replace(/\u0001([(){}+?|])/g, '$1');
    let re: RegExp;
    try {
      re = new RegExp(src, (s.flags.includes('g') ? 'g' : '') + (s.flags.includes('I') ? 'i' : '') + 'm');
    } catch {
      return null;
    }
    const to = s.to.replace(/\$/g, '$$$$').replace(/\\(\d)/g, '$$$1').replace(/(^|[^\\])&/g, '$1$$&').replace(/\\&/g, '&').replace(/\\n/g, '\n').replace(/\\\//g, '/');
    // sed works line by line: without g, replace the first match on each line
    out = s.flags.includes('g') ? out.replace(re, to) : out.split('\n').map((l) => l.replace(new RegExp(re.source, re.flags.replace('g', '')), to)).join('\n');
  }
  return out;
}

function groupOps(ops: EditOp[]): EditOp[] {
  const out: EditOp[] = [];
  for (const op of ops) {
    const last = out[out.length - 1];
    if (last && last.path === op.path && last.kind === 'replace' && op.kind === 'replace') {
      last.group = last.group || [{ ...last }];
      last.group.push(op);
    } else out.push({ ...op });
  }
  return out;
}

/** Windows paths are case-insensitive: "C:/Users/a.ts" and "c:/users/a.ts" are one file. Use the first spelling seen. */
function unifyWindowsCase(events: TraceEvent[], seen: Map<string, { path: string; content: string }[]>) {
  const first = new Map<string, string>();
  const canon = (p: string) => {
    if (!isWinPath(p)) return p;
    const k = p.toLowerCase();
    const f = first.get(k);
    if (f) return f;
    first.set(k, p);
    return p;
  };
  for (const ev of events) {
    for (const t of ev.touches) t.path = canon(t.path);
    for (const op of ev.edits) {
      op.path = canon(op.path);
      if (op.movedTo) op.movedTo = canon(op.movedTo);
      for (const g of op.group || []) g.path = canon(g.path);
    }
    for (const x of seen.get(ev.id) || []) x.path = canon(x.path);
  }
}

function norm(s: string): string {
  return s.replace(/[ \t]+$/gm, '').replace(/\n+$/, '');
}

/** Apply hunks without trusting line numbers: find each hunk's old lines in order, nearest to its hint. */
export function applyHunks(content: string, hunks: UnifiedHunk[]): string | null {
  const lines = splitLines(content);
  const trailingNL = content.endsWith('\n') || content === '';
  let offset = 0;
  let from = 0;
  for (const h of hunks) {
    const oldL = h.lines.filter((l) => l[0] !== '+').map((l) => l.slice(1));
    const newL = h.lines.filter((l) => l[0] !== '-').map((l) => l.slice(1));
    let at = -1;
    if (!oldL.length) {
      at = h.oldStart != null ? Math.min(lines.length, Math.max(0, h.oldStart + offset)) : lines.length;
    } else {
      const hint = h.oldStart != null ? h.oldStart - 1 + offset : from;
      at = findSeq(lines, oldL, hint, from, false);
      if (at < 0) at = findSeq(lines, oldL, hint, 0, true);
      if (at < 0) return null;
    }
    lines.splice(at, oldL.length, ...newL);
    offset += newL.length - oldL.length;
    from = at + newL.length;
  }
  return lines.join('\n') + (trailingNL && lines.length ? '\n' : '');
}

function findSeq(lines: string[], seq: string[], hint: number, from: number, loose: boolean): number {
  const eq = loose ? (a: string, b: string) => a.trim() === b.trim() : (a: string, b: string) => a === b;
  const matches = (i: number) => {
    for (let k = 0; k < seq.length; k++) if (!eq(lines[i + k] ?? '\u0000', seq[k])) return false;
    return true;
  };
  let best = -1;
  let bestDist = Infinity;
  for (let i = from; i + seq.length <= lines.length; i++) {
    if (eq(lines[i], seq[0]) && matches(i)) {
      const dist = Math.abs(i - hint);
      if (dist < bestDist) {
        best = i;
        bestDist = dist;
      }
      if (dist === 0) break;
    }
  }
  return best;
}

/** A → B → A: versions between the original and its return are dead ends. Fragment edits that undo each other count too. */
function markReverts(files: FileHistory[], events: TraceEvent[]) {
  const byId = new Map(events.map((e) => [e.id, e]));
  for (const f of files) {
    const vs = f.versions;
    for (const ver of vs) {
      if (ver.revertOf == null) continue;
      for (let k = ver.revertOf + 1; k < ver.v; k++) vs[k].deadEnd = true;
      flag(byId.get(ver.eventId || ''), 'reverts');
    }
    // Fragment-level undo: an edit whose before/after is a later edit's after/before.
    for (let i = 1; i < vs.length; i++) {
      const a = vs[i].fragment;
      if (!a || a.before === a.after) continue;
      for (let j = i + 1; j < Math.min(vs.length, i + 40); j++) {
        const b = vs[j].fragment;
        if (b && b.before.trim() === a.after.trim() && b.after.trim() === a.before.trim()) {
          vs[j].revertOf = vs[j].revertOf ?? i - 1;
          for (let k = i; k < j; k++) vs[k].deadEnd = true;
          flag(byId.get(vs[j].eventId || ''), 'reverts');
          break;
        }
      }
    }
    for (const ver of vs) if (ver.deadEnd) flag(byId.get(ver.eventId || ''), 'dead-end');
  }
}

function flag(e: TraceEvent | undefined, f: TraceEvent['flags'][number]) {
  if (e && !e.flags.includes(f)) e.flags.push(f);
}
