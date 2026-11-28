// Search across every session in the workspace: what the person asked, what the model reasoned, what the agent
// said and did, what commands printed, and the code its edits wrote.
import type { Session, TraceEvent } from '@atv/model';
import { relPath } from '@atv/ingest';

export type DocKind = 'prompt' | 'reasoning' | 'message' | 'action' | 'output' | 'code';

export interface Doc {
  kind: DocKind;
  sessionKey: string;
  eventId: string;
  seq: number;
  ts: number | null;
  text: string;
  low: string;
  files: string[];
  failed: boolean;
}

export function buildIndex(sessions: Session[], root: string | null): Doc[] {
  const docs: Doc[] = [];
  for (const s of sessions) {
    const rel = (p: string) => {
      const r = root ? root.replace(/\/?$/, '/') : null;
      return r && p.startsWith(r) ? p.slice(r.length) : relPath(p, s.cwd);
    };
    for (const e of s.events) {
      const files = [...new Set([...e.touches.map((t) => rel(t.path)), ...e.edits.map((x) => rel(x.path))])];
      const failed = e.status === 'error' || e.testResult === 'fail';
      const add = (kind: DocKind, text: string | undefined) => {
        if (!text || !text.trim()) return;
        const t = text.length > 60000 ? text.slice(0, 60000) : text;
        docs.push({ kind, sessionKey: s.key, eventId: e.id, seq: e.seq, ts: e.ts, text: t, low: t.toLowerCase(), files, failed });
      };
      if (e.category === 'prompt') add('prompt', e.text);
      else if (e.category === 'thinking') add('reasoning', e.text);
      else if (e.category === 'message') add('message', e.text);
      else if (e.category !== 'system') {
        add('action', [e.title, e.purpose, commandOf(e), e.subtitle].filter(Boolean).join('\n'));
        add('output', e.output);
        const code = e.edits.map((x) => [x.newStr, x.content, ...(x.group || []).map((g) => g.newStr), ...(x.hunks || []).flatMap((h) => h.lines.filter((l) => l[0] === '+').map((l) => l.slice(1)))].filter(Boolean).join('\n')).join('\n');
        add('code', code);
      }
    }
  }
  return docs;
}

function commandOf(e: TraceEvent): string | undefined {
  const i = (e.input || {}) as any;
  const c = i.command ?? i.cmd ?? i.CommandLine;
  return typeof c === 'string' ? c : Array.isArray(c) ? c.join(' ') : undefined;
}

export interface Query {
  terms: string[]; // all must appear (lowercased); quoted phrases stay whole
  not: string[];
  kinds: Set<DocKind> | null; // in:
  file: string | null; // file:
  failed: boolean; // is:fail
  regex: RegExp | null; // /…/
}

/** `rope "fused kernel" -bench in:reasoning file:solution.py is:fail /exp\(.*\)/` */
export function parseQuery(q: string, kinds: Set<DocKind>): Query {
  const out: Query = { terms: [], not: [], kinds: kinds.size ? kinds : null, file: null, failed: false, regex: null };
  const re = /(-?)(?:(\w+):)?(?:"([^"]+)"|\/((?:[^/\\]|\\.)+)\/(i?)|(\S+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(q))) {
    const [, neg, key, phrase, rx, rxFlags, word] = m;
    const val = (phrase ?? word ?? '').toLowerCase();
    if (key === 'in' && val) {
      const map: Record<string, DocKind> = { prompts: 'prompt', prompt: 'prompt', reasoning: 'reasoning', thinking: 'reasoning', cot: 'reasoning', messages: 'message', message: 'message', said: 'message', actions: 'action', action: 'action', tools: 'action', output: 'output', outputs: 'output', code: 'code', edits: 'code' };
      const k = map[val];
      if (k) out.kinds = new Set([...(out.kinds && out.kinds !== kinds ? out.kinds : []), k]);
      continue;
    }
    if (key === 'file') {
      out.file = val;
      continue;
    }
    if (key === 'is' && /^(fail|failed|error|errors)$/.test(val)) {
      out.failed = true;
      continue;
    }
    if (rx != null) {
      try {
        out.regex = new RegExp(rx, rxFlags || 'i');
      } catch {}
      continue;
    }
    const term = key ? `${key}:${val}` : val;
    if (!term) continue;
    if (neg) out.not.push(term);
    else out.terms.push(term);
  }
  return out;
}

export interface Hit {
  doc: Doc;
  score: number;
  at: number; // index of the first match in doc.text
}

export function search(docs: Doc[], q: Query, limit = 400): { hits: Hit[]; total: number } {
  if (!q.terms.length && !q.regex && !q.file && !q.failed) return { hits: [], total: 0 };
  const hits: Hit[] = [];
  const W: Record<DocKind, number> = { prompt: 1.6, reasoning: 1.4, message: 1.3, action: 1.2, code: 1, output: 0.7 };
  for (const d of docs) {
    if (q.kinds && !q.kinds.has(d.kind)) continue;
    if (q.failed && !d.failed) continue;
    if (q.file && !d.files.some((f) => f.toLowerCase().includes(q.file!))) continue;
    let ok = true;
    let at = Infinity;
    let score = 0;
    for (const t of q.terms) {
      const i = d.low.indexOf(t);
      if (i < 0) {
        ok = false;
        break;
      }
      at = Math.min(at, i);
      let n = 0;
      for (let k = i; k >= 0 && n < 20; k = d.low.indexOf(t, k + t.length)) n++;
      score += 1 + Math.log(n);
    }
    if (!ok) continue;
    if (q.not.some((t) => d.low.includes(t))) continue;
    if (q.regex) {
      const m = q.regex.exec(d.text);
      if (!m) continue;
      at = Math.min(at, m.index);
      score += 1;
    }
    hits.push({ doc: d, score: score * W[d.kind] + (d.failed ? 0.3 : 0), at: Number.isFinite(at) ? at : 0 });
  }
  const total = hits.length;
  hits.sort((a, b) => (a.doc.ts ?? 0) - (b.doc.ts ?? 0) || a.doc.seq - b.doc.seq);
  return { hits: hits.slice(0, limit), total };
}

/** A short window of text around the first match, with match ranges for highlighting. */
export function snippet(text: string, q: Query, at: number, width = 220): { text: string; marks: [number, number][] } {
  const start = Math.max(0, at - Math.floor(width / 3));
  let s = text.slice(start, start + width);
  const pre = start > 0 ? '…' : '';
  const post = start + width < text.length ? '…' : '';
  s = pre + s.replace(/\s+/g, ' ') + post;
  const low = s.toLowerCase();
  const marks: [number, number][] = [];
  for (const t of q.terms)
    for (let i = low.indexOf(t); i >= 0 && marks.length < 40; i = low.indexOf(t, i + t.length)) marks.push([i, i + t.length]);
  if (q.regex) {
    const g = new RegExp(q.regex.source, q.regex.flags.includes('g') ? q.regex.flags : q.regex.flags + 'g');
    let m: RegExpExecArray | null;
    while ((m = g.exec(s)) && marks.length < 60) {
      if (!m[0]) break;
      marks.push([m.index, m.index + m[0].length]);
    }
  }
  marks.sort((a, b) => a[0] - b[0]);
  return { text: s, marks };
}
