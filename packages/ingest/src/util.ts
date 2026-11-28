import type { ParseIssue } from '@atv/model';

export function parseJsonl(text: string): { records: { line: number; rec: any }[]; bad: ParseIssue[]; lines: number } {
  const records: { line: number; rec: any }[] = [];
  const bad: ParseIssue[] = [];
  const lines = text.split('\n');
  let count = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (!l) continue;
    count++;
    try {
      const o = JSON.parse(l);
      if (o && typeof o === 'object') records.push({ line: i + 1, rec: o });
      else bad.push({ line: i + 1, reason: 'Not a JSON object', preview: l.slice(0, 160) });
    } catch (e) {
      const reason = i === lines.length - 1 || i === lines.length - 2 ? 'Cut off (file ends mid-record)' : 'Invalid JSON';
      bad.push({ line: i + 1, reason, preview: l.slice(0, 160) });
    }
  }
  // A plain JSON array export is accepted too.
  if (!records.length && count) {
    try {
      const all = JSON.parse(text);
      if (Array.isArray(all)) {
        all.forEach((rec, i) => records.push({ line: i + 1, rec }));
        bad.length = 0;
      }
    } catch {}
  }
  return { records, bad, lines: count };
}

export function trunc(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
}

export function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

// Paths are kept in one canonical form so logs from any OS line up: POSIX stays as is, and Windows paths
// become forward-slashed with an uppercase drive ("C:\\Users\\a\\b.ts" → "C:/Users/a/b.ts", UNC → "//server/share").

const WIN_ABS = /^[A-Za-z]:[\\/]|^\\\\|^\/[A-Za-z]:\//;

/** Does this look like a path from a Windows machine? */
export function isWinPath(p: string | undefined): boolean {
  return !!p && (WIN_ABS.test(p) || /^[A-Z]:\//.test(p));
}

function splitRoot(p: string): { root: string; rest: string } {
  const d = p.match(/^\/?([A-Za-z]):\//);
  if (d) return { root: d[1].toUpperCase() + ':/', rest: p.slice(d[0].length) };
  if (p.startsWith('//')) return { root: '//', rest: p.slice(2) };
  if (p.startsWith('/')) return { root: '/', rest: p.slice(1) };
  return { root: '', rest: p };
}

export function basename(p: string): string {
  return p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
}

export function dirname(p: string): string {
  const s = p.replace(/[\\/]+$/, '');
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  return i > 0 ? s.slice(0, i) : '';
}

export function normPath(p: string): string {
  const { root, rest } = splitRoot(p);
  const out: string[] = [];
  for (const part of rest.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return root + out.join('/');
}

/** Canonical absolute form of a working directory or path; relative input is returned as is. */
export function canonPath(p: string | undefined): string | undefined {
  if (!p) return p;
  return resolvePath(p);
}

export function resolvePath(p: string, base?: string): string {
  if (!p) return p;
  let s = String(p).replace(/^file:\/\//, '').trim();
  try {
    s = decodeURIComponent(s);
  } catch {}
  s = s.replace(/^['"]|['"]$/g, '');
  const win = WIN_ABS.test(s) || isWinPath(base);
  if (win) s = s.replace(/\\/g, '/');
  if (splitRoot(s).root) return normPath(s);
  if (s.startsWith('~') || s.startsWith('$') || s.startsWith('%') || !base) return s;
  const b = win ? base.replace(/\\/g, '/') : base;
  return normPath(b.replace(/\/?$/, '/') + s);
}

export function relPath(p: string, cwd?: string): string {
  if (!p) return '';
  if (cwd) {
    const c = canonPath(cwd)!.replace(/\/?$/, '/');
    // Windows paths are case-insensitive
    if (p.startsWith(c) || (isWinPath(c) && p.toLowerCase().startsWith(c.toLowerCase()))) return p.slice(c.length);
  }
  // Benchmarks keep work in .../repo/problems/<name>/ — strip the long run prefix.
  const m = p.match(/\/problems\/[^/]+\/(.+)$/);
  if (m) return m[1];
  return p.replace(/^\/\[REDACTED-home\]/, '~').replace(/^[A-Z]:\/Users\/[^/]+\//i, '~/');
}

/** First sentence of agent prose, cleaned up to read as a title. */
export function firstSentence(t: string, n = 110): string {
  const s = String(t || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*`#]|^>\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const m = s.match(/^(.+?[.!?])(\s+(?=[A-Z(\[])|$)/);
  return trunc((m ? m[1] : s).replace(/[:,;]\s*$/, ''), n);
}

/** "Now let me check the tests." → "Check the tests" — intent, without the filler. */
export function intentTitle(t: string, n = 96): string {
  let s = firstSentence(String(t || '').replace(/[\u2018\u2019]/g, "'"), 400);
  s = s.replace(/^(while (that|this|it) (runs|builds|compiles|finishes)|meanwhile|in parallel|in the meantime|for now)[,]?\s+/i, '');
  s = s.replace(/^(ok(ay)?|great|good|perfect|excellent|alright|right|now|so|next|then|first|finally|also|yep|yes|sure|got it)[,!.:]?\s+/i, '');
  s = s.replace(/^(ok(ay)?|great|good|perfect|excellent|now|so|next|then|first)[,!.:]?\s+/i, '');
  s = s.replace(/^(let me|let's|i'll|i will|i'm going to|i am going to|i'm now going to|i'm|i need to|i should|we need to|i want to|going to|we'll|we will)\s+/i, '');
  s = s.replace(/[.!]$/, '');
  if (!s) return '';
  return trunc(s[0].toUpperCase() + s.slice(1), n);
}

/** Fast non-cryptographic hash of file content, used to spot A → B → A reversions. */
export function hashText(s: string): string {
  let h1 = 0x811c9dc5 ^ s.length;
  let h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 + c, 2246822519) ^ (h2 >>> 13);
  }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36) + s.length.toString(36);
}

export function asText(c: unknown): string {
  if (c == null) return '';
  if (typeof c === 'string') return c;
  if (Array.isArray(c))
    return c
      .map((x) => (typeof x === 'string' ? x : x && typeof x === 'object' ? ((x as any).text ?? ((x as any).type === 'image' ? '[image]' : '')) : ''))
      .filter(Boolean)
      .join('\n');
  if (typeof c === 'object') {
    const o = c as any;
    if (typeof o.text === 'string') return o.text;
    if (typeof o.output === 'string') return o.output;
    return JSON.stringify(o, null, 2);
  }
  return String(c);
}

export function tsOf(v: unknown): number | null {
  if (v == null) return null;
  if (typeof v === 'number') return v > 1e12 ? v : v * 1000;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : null;
}

export function sentences(t: string): string[] {
  const s = String(t || '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/[*`#]|^>\s*/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  return s
    .split(/(?<=[^\d\s][.!?])\s+(?=[A-Z(\["'`~0-9])|(?<=[:;])\s+(?=(?:Let me|I'll|I will|Now|Next)\b)/)
    .map((x) => x.trim())
    .filter((x) => x.length > 2);
}

const INTENT_START = /^(ok(ay)?[,!.]?\s+|now[,]?\s+|next[,]?\s+|so[,]?\s+|then[,]?\s+|first[,]?\s+)*(let me|let's|i'll|i will|i'm going to|i am going to|i need to|i should|we need to|i want to|going to|time to|try|trying|switch|replace|add|fix|write|rewrite|check|verify|implement|remove|revert|restore|move|update|use|change|build|run|test|profile|measure|benchmark|look|read|investigate|refactor|create|wire|port|fuse|split|tune|drop|keep|apply|install|commit|push)\b/i;
const OBSERVATION = /^(i think|i suspect|i see|i found|i have|i've|looks like|it seems|seems|this|that|it|the|correctness|very|good|great|perfect|excellent|interesting|hmm|ah|oh|found|confirmed|done|works|passed|passes|failed|still|so the|clear|big|no gain|neutral|measured|both|all|everything|ok(ay)?[.!]?$)\b/i;

/** Split agent prose into what it intends to do and what it observed that led there. */
export function intentAndTrigger(t: string): { intent: string; trigger: string } {
  const ss = sentences(t).slice(0, 6);
  if (!ss.length) return { intent: '', trigger: '' };
  let best = -1;
  let bestScore = -Infinity;
  ss.forEach((x, i) => {
    let sc = -i * 0.4;
    if (INTENT_START.test(x)) sc += 3;
    if (OBSERVATION.test(x)) sc -= 1.5;
    if (/\?$/.test(x)) sc -= 1;
    if (x.length < 12) sc -= 2;
    if (sc > bestScore) {
      bestScore = sc;
      best = i;
    }
  });
  const intent = intentTitle(ss[best]);
  const trigger = best > 0 ? trunc(ss.slice(0, best).join(' '), 220) : '';
  return { intent, trigger };
}

/** A prompt's text without the "[image]" stand-ins for its images (they're shown as images). Never empty. */
export function withoutImageMarks(text: string, images: number): string {
  const t = text.replace(/^[ \t]*\[image\][ \t]*(\r?\n|$)/gim, '').trim();
  return t || `(sent ${images} image${images === 1 ? '' : 's'}, no text)`;
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

/**
 * HTML character references (&#39; &#x27; &amp; &lt; …) turned back into the characters they stand for. Harnesses
 * that wrap a message in markup (a chat channel, an IDE selection) escape its text that way, so "There&#39;s" would
 * otherwise be shown as written. Only well-formed references are decoded; anything else is left as it is.
 */
export function decodeEntities(t: string): string {
  if (!t.includes('&')) return t;
  return t.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (m, ref: string) => {
    if (ref[0] === '#') {
      const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : m;
    }
    return NAMED[ref.toLowerCase()] ?? m;
  });
}
