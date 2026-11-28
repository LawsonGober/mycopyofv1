// Local log library: lists session logs from a few well-known folders and streams them to the page.
// Used by both the Vite dev server (as middleware) and the standalone server in start.mjs.
// Only ever reads files inside the configured roots, and only binds to localhost.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { isLocal, json } from './guard.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..');

function expand(p) {
  return p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : path.resolve(appRoot, p);
}

export function sourceRoots() {
  // ATV_LOGS adds folders (path-delimiter separated); RETRACE_LOGS is the prototypes' name for it
  const extra = (process.env.ATV_LOGS || process.env.RETRACE_LOGS || '').split(path.delimiter).filter(Boolean);
  const roots = [
    { id: 'examples', label: 'Example logs', dir: expand('fixtures/example-logs'), kind: 'samples' },
    { id: 'synthetic', label: 'Synthetic fixtures', dir: expand('fixtures/synthetic'), kind: 'samples' },
    { id: 'claude', label: 'Claude Code', dir: expand('~/.claude/projects'), kind: 'claude' },
    { id: 'codex', label: 'Codex', dir: expand('~/.codex/sessions'), kind: 'codex' },
    ...extra.map((d, i) => ({ id: 'extra' + i, label: path.basename(d), dir: expand(d), kind: 'samples' })),
  ];
  return roots.filter((r) => {
    try {
      return fs.statSync(r.dir).isDirectory();
    } catch {
      return false;
    }
  });
}

function walk(dir, depth, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (depth > 0) walk(full, depth - 1, out);
    } else if (e.name.endsWith('.jsonl')) {
      try {
        const st = fs.statSync(full);
        if (st.size > 0) out.push({ full, size: st.size, mtime: st.mtimeMs });
      } catch {}
    }
  }
}

// KernelBench-style manifest next to the sample data: maps run id → model / problem / score.
function readManifest(dir) {
  const file = path.join(dir, 'manifest.csv');
  const map = new Map();
  try {
    const [head, ...rows] = fs.readFileSync(file, 'utf8').trim().split('\n');
    const cols = head.split(',');
    for (const row of rows) {
      const vals = row.split(',');
      const rec = Object.fromEntries(cols.map((c, i) => [c, vals[i]]));
      if (rec.path) map.set(rec.path, rec);
    }
  } catch {}
  return map;
}

// "20260922_121505_claude_claude-opus-5-5_02_kimi_linear_decode.jsonl" → readable parts.
function describeSample(name) {
  const m = name.match(/^(\d{8})_(\d{6})_([a-z0-9-]+)_(.+?)_(\d\d_[a-z0-9_]+?)(?:_\d+_\d+)?\.jsonl$/i);
  if (!m) return null;
  const [, d, t, harness, model, problem] = m;
  const when = Date.parse(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}Z`);
  return { harness, model: model.replace(/^(anthropic|openai|deepseek|qwen|stealth|tencent)_/, ''), task: problem.replace(/^\d\d_/, '').replace(/_/g, ' '), when };
}

const HEAD_BYTES = 256 * 1024;
const cwdCache = new Map(); // full path → { mtime, cwd }

/** The working directory a log was recorded in, from its first records (raw, not redacted: used to find the folder). */
export function cwdOf(file, mtime) {
  const hit = cwdCache.get(file);
  if (hit && hit.mtime === mtime) return hit.cwd;
  let cwd = null;
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = fs.readSync(fd, buf, 0, HEAD_BYTES, 0);
    fs.closeSync(fd);
    const head = buf.subarray(0, n).toString('utf8');
    const m = head.match(/"cwd"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    if (m) cwd = JSON.parse(`"${m[1]}"`);
  } catch {}
  cwdCache.set(file, { mtime, cwd });
  return cwd;
}

/**
 * A readable name for a Claude Code project folder. The folder name is the cwd with every "/" (and ".") turned into
 * "-", so it can't be split back apart: "-Users-a-Developer-my-app" could be my/app or my-app. Prefer the cwd the log
 * itself records; fall back to the whole folder name rather than truncating at the last hyphen.
 */
export function claudeProjectLabel(dirName, cwd) {
  if (cwd) return path.basename(String(cwd).replace(/[\\/]+$/, '')) || cwd;
  return dirName.replace(/^-+/, '') || dirName;
}

export function listSessions() {
  return sourceRoots().map((root) => {
    const files = [];
    walk(root.dir, root.kind === 'codex' ? 4 : 2, files);
    files.sort((a, b) => b.mtime - a.mtime);
    const manifest = root.kind === 'samples' ? readManifest(root.dir) : new Map();
    const sessions = files.slice(0, 600).map((f) => {
      const rel = path.relative(root.dir, f.full);
      const name = path.basename(f.full);
      const s = { id: rel, name, size: f.size, mtime: f.mtime };
      if (root.kind === 'samples') {
        const d = describeSample(name);
        if (d) Object.assign(s, { title: d.model, subtitle: d.task, harness: d.harness, when: d.when });
        else if (/^rollout-/.test(name)) Object.assign(s, { harness: 'codex', title: 'Codex session', subtitle: name.replace(/^rollout-|\.jsonl$/g, '').slice(0, 19).replace('T', ' ') });
        else if (/^[0-9a-f-]{36}\.jsonl$/.test(name)) Object.assign(s, { harness: 'claude', title: 'Claude Code session', subtitle: name.slice(0, 8) });
        const m = manifest.get(rel);
        if (m) Object.assign(s, { score: m.score ? Number(m.score) : undefined, correct: m.correct === 'true', gpu: m.gpu });
      } else if (root.kind === 'claude') {
        const proj = rel.split(path.sep)[0];
        Object.assign(s, { subtitle: claudeProjectLabel(proj, cwdOf(f.full, f.mtime)), harness: 'claude', when: f.mtime, isSubagent: rel.includes('subagents') });
      } else if (root.kind === 'codex') {
        Object.assign(s, { harness: 'codex', when: f.mtime });
      }
      return s;
    });
    sessions.sort((a, b) => (b.when ?? b.mtime) - (a.when ?? a.mtime));
    return { id: root.id, label: root.label, dir: root.dir, kind: root.kind, sessions };
  });
}

export function resolveLog(sourceId, rel) {
  const root = sourceRoots().find((r) => r.id === sourceId);
  if (!root || !rel) return null;
  const full = path.resolve(root.dir, rel);
  let real;
  try {
    real = fs.realpathSync(full);
  } catch {
    return null;
  }
  const realRoot = fs.realpathSync(root.dir);
  if (!real.startsWith(realRoot + path.sep) || !real.endsWith('.jsonl')) return null;
  return real;
}

// Connect-style middleware: GET /api/library, GET /api/log?source=…&id=…
export function libraryMiddleware(req, res, next) {
  const url = new URL(req.url || '/', 'http://localhost');
  if (url.pathname !== '/api/library' && url.pathname !== '/api/log') return next();
  if (!isLocal(req)) {
    res.statusCode = 403;
    res.end('Forbidden');
    return;
  }
  if (url.pathname === '/api/library') return json(res, { sources: listSessions() });
  if (url.pathname === '/api/log') {
    const file = resolveLog(url.searchParams.get('source'), url.searchParams.get('id'));
    if (!file) {
      res.statusCode = 404;
      res.end('Not found');
      return;
    }
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    fs.createReadStream(file).pipe(res);
    return;
  }
  next();
}
