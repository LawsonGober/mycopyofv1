// The project's knowledge files and what each of its sessions did with them, for the Knowledge view.
//   GET /api/knowledge?root=<folder>[&config=~/.claude-…]
//   POST /api/knowledge/summarize { root, keys }  asks Claude (the SWE-task classifier) about sessions it hasn't seen yet
// Files: the project's CLAUDE.md / CLAUDE.local.md / AGENTS.md files, and its Claude Code memory folder
// (<config dir>/projects/<slug>/memory/*.md) in every config dir we know of. Sessions: every log for the folder
// (sessionsForRoot), each read through @atv/ingest (the only reader of vendor formats) for what it loaded at the start
// and which knowledge files it read or wrote. Localhost only; paths go out with the home directory as ~.
//
// Scope is this project only. The person's own ~/.claude/CLAUDE.md and other projects' memories are left out for now;
// widening it means adding them to `knowledgeFiles` and dropping the project filter in @atv/evidence knowledge.ts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeProjectSlug, ingest, redactHome } from '@atv/ingest';
import { analyzeSession, buildStory, sessionAbout, sessionKnowledgeTouches } from '@atv/evidence';
import { profileInputs } from '@atv/profile';
import { cacheKey, classifyDigest, profileSettings } from './profile.mjs';
import { isLocal, json, redactHomePath } from './guard.mjs';
import { sourceRoots } from './library.mjs';
import { canon, sessionsForRoot } from './projects.mjs';

const INSTRUCTION_NAMES = new Set(['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'AGENTS.override.md']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', '.venv', 'venv', '__pycache__', '.cache', 'target', 'coverage', '.turbo']);
const MAX_FILE = 256 * 1024;
const MAX_LOG = 60 * 1024 * 1024;

const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};
// the same redaction the logs get, folder names included (-home-<user>-… → -~-…), so a file on disk and the same file
// in a log have one path
const shown = (abs) => redactHome(abs.split(path.sep).join('/')).text;

function readText(abs) {
  try {
    const st = fs.statSync(abs);
    if (!st.isFile() || st.size > MAX_FILE) return null;
    return { text: fs.readFileSync(abs, 'utf8'), size: st.size, mtime: st.mtimeMs };
  } catch {
    return null;
  }
}

/** CLAUDE.md and AGENTS.md files anywhere in the project (and .claude/CLAUDE.md), nearest first. */
function instructionFiles(root) {
  const out = [];
  const walk = (dir, depth) => {
    if (out.length >= 50 || depth > 6) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || (e.name.startsWith('.') && e.name !== '.claude')) continue;
        walk(full, depth + 1);
      } else if (e.isFile() && INSTRUCTION_NAMES.has(e.name)) out.push(full);
    }
  };
  walk(root, 0);
  return out.sort((a, b) => a.split(path.sep).length - b.split(path.sep).length || a.localeCompare(b));
}

/**
 * Claude Code config dirs to look in for the project's memory folder: ~/.claude, CLAUDE_CONFIG_DIR, the parent of each
 * Claude log folder the library reads, and the one the open session says it loaded from (`hint`, e.g. ~/.claude-work).
 * A hint must be a folder in the home directory whose name starts with .claude, so this can't be pointed elsewhere.
 */
function configDirs(hint) {
  const home = os.homedir();
  const dirs = [path.join(home, '.claude')];
  if (process.env.CLAUDE_CONFIG_DIR) dirs.push(path.resolve(process.env.CLAUDE_CONFIG_DIR.replace(/^~/, home)));
  for (const r of sourceRoots()) if (r.kind === 'claude') dirs.push(path.dirname(r.dir));
  if (hint && /^~\/\.claude[\w.-]*$/.test(hint)) dirs.push(path.join(home, hint.slice(2)));
  return [...new Set(dirs)].filter(isDir);
}

function memoryFiles(root, hint) {
  const slug = claudeProjectSlug(root);
  const out = [];
  for (const cfg of configDirs(hint)) {
    const dir = path.join(cfg, 'projects', slug, 'memory');
    let names;
    try {
      names = fs.readdirSync(dir).filter((n) => n.endsWith('.md'));
    } catch {
      continue;
    }
    for (const n of names.slice(0, 200)) out.push(path.join(dir, n));
  }
  return out;
}

export function knowledgeFiles(root, hint) {
  const files = [];
  const add = (abs, kind) => {
    const t = readText(abs);
    if (t) files.push({ path: shown(abs), kind, ...t });
  };
  if (isDir(root)) for (const f of instructionFiles(root)) add(f, 'instructions');
  for (const f of memoryFiles(root, hint)) add(f, path.basename(f) === 'MEMORY.md' ? 'memory-index' : 'memory');
  return files;
}

// One log's knowledge facts, cached by path and mtime: reading a big log again costs seconds. The entry also keeps the
// session's classifier digest (built exactly as the browser builds it, lib/load.ts), which finds Claude's cached answer
// for the session and so its one-sentence summary (the answer's `goal`, Inferred). The digest never goes to the page.
const cache = new Map();
function sessionKnowledge(ref, file, rootShown) {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return null;
  }
  const hit = cache.get(file);
  if (hit && hit.mtime === st.mtimeMs && hit.root === rootShown) return hit.value;
  let value = { key: `${ref.source}:${ref.id}`, when: ref.when, title: ref.title, harness: ref.harness, loaded: null, touches: [] };
  if (st.size <= MAX_LOG) {
    const text = fs.readFileSync(file, 'utf8');
    // most logs never mention a knowledge file: skip parsing those
    if (/CLAUDE(\.local)?\.md|AGENTS\.md|\/memory\/|"instructions"/.test(text)) {
      try {
        const log = ingest(text, { name: path.basename(ref.id), size: text.length });
        let digest = null;
        try {
          const session = analyzeSession(log, `${ref.source}:${ref.id}`);
          digest = profileInputs(session, buildStory(session)).digest;
        } catch {}
        value = {
          ...value,
          loaded: log.loadedContext ? log.loadedContext.map((c) => ({ path: c.path, hash: c.hash, chars: c.chars })) : null,
          touches: sessionKnowledgeTouches(log.events, rootShown),
          ...sessionAbout(log.events, log.agent, log.model),
        };
        Object.defineProperty(value, 'digest', { value: digest, enumerable: false });
      } catch {}
    }
  }
  cache.set(file, { mtime: st.mtimeMs, root: rootShown, value });
  return value;
}

/** Claude's one-sentence summary of a session, from the classifier's cache on disk; null when it hasn't answered. */
function cachedSummary(digest, settings = profileSettings()) {
  if (!digest) return null;
  try {
    const hit = JSON.parse(fs.readFileSync(path.join(settings.cacheDir, `${cacheKey(settings.model, digest)}.json`), 'utf8'));
    return typeof hit?.profile?.goal === 'string' && hit.profile.goal.trim() ? hit.profile.goal.trim() : null;
  } catch {
    return null;
  }
}

/** The project's sessions with their cache entries (digest included), for the routes below. */
function projectSessions(root, rootShown) {
  const roots = new Map(sourceRoots().map((r) => [r.id, r]));
  const out = [];
  for (const ref of sessionsForRoot(root)) {
    const r = roots.get(ref.source);
    if (!r) continue;
    const s = sessionKnowledge(ref, path.join(r.dir, ref.id), rootShown);
    if (s) out.push(s);
  }
  return out;
}

export function projectKnowledge(rootIn, hint) {
  const root = canon(rootIn);
  const rootShown = redactHomePath(root);
  const disk = isDir(root);
  const files = knowledgeFiles(root, hint);
  const settings = profileSettings();
  // the summary is read fresh each time, so one asked for since (here or by opening the session) shows at once
  const sessions = projectSessions(root, rootShown).map((s) => {
    const summary = cachedSummary(s.digest, settings);
    return { ...s, ...(summary ? { summary } : {}), summarizable: !summary && !!s.digest };
  });
  return { root: rootShown, disk, files, sessions, claude: settings.enabled };
}

/**
 * Ask Claude about the project's sessions it hasn't seen (`keys`), three at a time. Each answer is the classifier's full
 * reading, cached on disk as if the session had been opened, so opening one later makes no call. Only sessions of this
 * project, and only digests (no file contents, diffs or command output) leave the machine.
 */
export async function summarizeSessions(rootIn, keys, deps = {}) {
  const settings = profileSettings();
  const root = canon(rootIn);
  const want = new Set(keys);
  const todo = projectSessions(root, redactHomePath(root)).filter((s) => want.has(s.key) && s.digest && !cachedSummary(s.digest, settings));
  const summaries = {};
  const errors = {};
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const s = todo[next++];
      try {
        const r = await classifyDigest(s.digest, { model: settings.model, cacheDir: settings.cacheDir, ...(deps.client ? { client: deps.client } : {}) });
        summaries[s.key] = r.profile.goal;
      } catch (e) {
        errors[s.key] = String(e?.message || e);
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return { summaries, errors };
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 64 * 1024) reject(new Error('Too large'));
      else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('The request body is not JSON.'));
      }
    });
    req.on('error', reject);
  });
}

export function knowledgeMiddleware(req, res, next) {
  const url = new URL(req.url || '/', 'http://localhost');
  if (url.pathname !== '/api/knowledge' && url.pathname !== '/api/knowledge/summarize') return next();
  if (!isLocal(req)) {
    res.statusCode = 403;
    res.end('Forbidden');
    return;
  }
  const expand = (root) => (root === '~' || root.startsWith('~/') ? path.join(os.homedir(), root.slice(1)) : root);
  if (url.pathname === '/api/knowledge/summarize') {
    if (req.method !== 'POST') return json(res, { error: 'Use POST.' }, 405);
    if (!profileSettings().enabled) return json(res, { error: 'Asking Claude is off. Start the app with ATV_CLAUDE=1 to turn it on.' }, 403);
    readJson(req)
      .then((b) => {
        if (!b?.root || !Array.isArray(b.keys)) throw new Error('root and keys required');
        return summarizeSessions(expand(String(b.root)), b.keys.slice(0, 60).map(String));
      })
      .then((out) => json(res, out))
      .catch((e) => json(res, { error: String(e?.message || e) }, 400));
    return;
  }
  const root = url.searchParams.get('root');
  if (!root) return json(res, { error: 'root required' }, 400);
  try {
    // the session's own folder arrives redacted (~/…) when the project came from the log rather than the library
    return json(res, projectKnowledge(expand(root), url.searchParams.get('config')));
  } catch (e) {
    return json(res, { error: String(e?.message || e) }, 500);
  }
}
