// Projects: which folder each session log worked in, which logs touched a folder, and the folder's current files.
// Builds on library.mjs (the log sources). Localhost only; every request is checked for a local Host/Origin
// so a web page elsewhere can't read your source through this server.
import fs from 'node:fs';
import path from 'node:path';
import { cwdOf as rawCwdOf, listSessions, resolveLog, sourceRoots } from './library.mjs';
import { isLocal, json, redactHomePath } from './guard.mjs';

const cwdOf = (file, mtime) => {
  const c = rawCwdOf(file, mtime);
  return c ? canon(c) : null;
};
import { loadPrices, refreshPrices } from './prices.mjs';

/** One spelling per folder: forward slashes, no trailing slash, file:// stripped. */
export function canon(p) {
  let s = String(p).replace(/^file:\/\//, '');
  if (/^[A-Za-z]:[\\/]/.test(s) || /^\/[A-Za-z]:\//.test(s)) s = s.replace(/^\//, '').replace(/\\/g, '/').replace(/^([a-z])/, (c) => c.toUpperCase());
  // resolve "." and ".." so a typed path matches the folder the logs recorded
  s = /^[A-Z]:\//.test(s) ? s.slice(0, 2) + path.posix.normalize(s.slice(2)) : s.startsWith('/') ? path.posix.normalize(s) : s;
  return s.replace(/\/+$/, '') || '/';
}

// Windows paths are case-insensitive; compare them that way.
const isWin = (p) => /^[A-Z]:\//.test(p);
const fold = (p) => (isWin(p) ? p.toLowerCase() : p);
/** Is `p` the folder `root` or inside it? */
function within(p, root) {
  const a = fold(p);
  const b = fold(root);
  return a === b || a.startsWith(b + '/');
}

// Benchmark runs each get their own folder (…/runs/<run>/repo/problems/<name>); they are one project.
function projectKey(cwd) {
  const bench = cwd.match(/\/problems\/([^/]+)$/) || cwd.match(/\/runs[\w-]*\/\d{8}_\d{6}_.+?_(\d\d_[a-z0-9_]+?)(?:_\d+_\d+)?$/i);
  if (bench) {
    const num = bench[1].match(/^(\d+)_/)?.[1];
    return { key: 'bench:' + bench[1], label: bench[1].replace(/^\d+_/, '').replace(/_/g, ' ') + (num ? ` · ${num}` : ''), kind: 'benchmark' };
  }
  return { key: cwd, label: path.basename(cwd) || cwd, kind: 'folder' };
}

export function listProjects() {
  const projects = new Map();
  for (const src of listSessions()) {
    const root = sourceRoots().find((r) => r.id === src.id);
    for (const s of src.sessions) {
      const full = path.join(root.dir, s.id);
      const cwd = cwdOf(full, s.mtime);
      if (!cwd) continue;
      const { key, label, kind } = projectKey(cwd);
      let p = projects.get(key);
      if (!p) {
        const exists = kind === 'folder' && isDir(cwd);
        p = { key, label, kind, root: kind === 'folder' ? cwd : null, display: kind === 'folder' ? redactHomePath(cwd) : null, exists, git: exists && fs.existsSync(path.join(cwd, '.git')), sessions: [], last: 0 };
        projects.set(key, p);
      }
      p.sessions.push({ source: src.id, id: s.id, name: s.name, size: s.size, mtime: s.mtime, when: s.when ?? s.mtime, harness: s.harness, title: s.title, cwd });
      p.last = Math.max(p.last, s.when ?? s.mtime);
    }
  }
  // sessions started in a parent folder that worked inside a project count for it too (found when the project is opened)
  return [...projects.values()].map((p) => ({ ...p, sessions: p.sessions.sort((a, b) => b.when - a.when) })).sort((a, b) => b.last - a.last);
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Logs for a folder: recorded in it or below it, or recorded in a parent folder and mentioning it. */
export function sessionsForRoot(rootIn) {
  const root = canon(rootIn);
  const out = [];
  for (const src of listSessions()) {
    const sr = sourceRoots().find((r) => r.id === src.id);
    for (const s of src.sessions) {
      const full = path.join(sr.dir, s.id);
      const cwd = cwdOf(full, s.mtime);
      if (!cwd) continue;
      const inside = within(cwd, root);
      let mentions = false;
      if (!inside && within(root, cwd) && s.size < 40 * 1024 * 1024) {
        try {
          const text = fs.readFileSync(full, 'utf8');
          // it must have read or edited files there, not just mentioned the folder.
          // Logs store the path as JSON: forward slashes, or escaped backslashes on Windows.
          const forms = [root + '/', ...(isWin(root) ? [root.replace(/\//g, '\\') + '\\'] : [])];
          const alts = forms.map((f) => JSON.stringify(f).slice(1, -1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
          mentions = new RegExp(`"(file_path|filePath|path|target_file|TargetFile|AbsolutePath)"\\s*:\\s*"(${alts})|\\*\\*\\* (Update|Add) File: (${alts})`, isWin(root) ? 'i' : '').test(text);
        } catch {}
      }
      if (inside || mentions) out.push({ source: src.id, id: s.id, name: s.name, size: s.size, mtime: s.mtime, when: s.when ?? s.mtime, harness: s.harness, title: s.title, cwd, via: inside ? 'inside' : 'parent' });
    }
  }
  return out.sort((a, b) => b.when - a.when);
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', '.nuxt', '.venv', 'venv', '__pycache__', '.cache', 'release', 'target', 'Library', 'Temp', 'Logs', 'obj', '.idea', '.vscode', 'coverage', '.turbo', '.parcel-cache', 'Pods', 'DerivedData']);
const TEXT_EXT = /\.(c|h|cc|cpp|cxx|hpp|cu|cuh|cs|java|kt|swift|m|mm|go|rs|rb|py|pyi|js|jsx|ts|tsx|mjs|cjs|vue|svelte|css|scss|less|html|htm|json|jsonc|yaml|yml|toml|ini|cfg|conf|md|mdx|txt|sh|bash|zsh|ps1|sql|graphql|proto|xml|gradle|dart|php|lua|r|jl|scala|ex|exs|erl|hs|ml|clj|tf|env\.example|gitignore|dockerfile|makefile|cmake|asmdef|shader|hlsl|glsl|uss|uxml|unity|prefab|asset|meta)$/i;

/** The project's source files (text only), for picking a file to investigate. */
export function listTree(rootIn) {
  const root = canon(rootIn);
  if (!isDir(root)) return null;
  const files = [];
  const walk = (dir, depth) => {
    if (files.length >= 6000 || depth > 10) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.') && e.name !== '.github' && e.name !== '.env.example') continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(full, depth + 1);
      } else if (e.isFile() && (TEXT_EXT.test(e.name) || /^(Makefile|Dockerfile|README|LICENSE)$/i.test(e.name)) && !/\.meta$/.test(e.name)) {
        try {
          const st = fs.statSync(full);
          if (st.size <= 2 * 1024 * 1024) files.push({ rel: path.relative(root, full).split(path.sep).join('/'), size: st.size, mtime: st.mtimeMs });
        } catch {}
      }
    }
  };
  walk(root, 0);
  return files;
}

/** One file's current text, if it is inside the root and looks like text. */
export function readProjectFile(rootIn, rel) {
  const root = canon(rootIn);
  if (!isDir(root) || !rel) return null;
  const full = path.resolve(root, rel);
  let real;
  try {
    real = fs.realpathSync(full);
  } catch {
    return { missing: true };
  }
  const realRoot = fs.realpathSync(root);
  if (!(real === realRoot || real.startsWith(realRoot + path.sep))) return null;
  const st = fs.statSync(real);
  if (!st.isFile() || st.size > 2 * 1024 * 1024) return null;
  const buf = fs.readFileSync(real);
  if (buf.subarray(0, 8000).includes(0)) return null;
  return { text: buf.toString('utf8'), mtime: st.mtimeMs, size: st.size };
}

const CODE_EXT = /\.(c|h|cc|cpp|hpp|cu|cs|java|kt|swift|m|mm|go|rs|rb|py|js|jsx|ts|tsx|mjs|cjs|vue|svelte|css|scss|less|dart|php|lua|scala|ex|exs)$/i;
const PKG_MARKERS = ['package.json', 'pyproject.toml', 'setup.py', 'go.mod', 'Cargo.toml', 'pubspec.yaml', 'pom.xml', 'build.gradle', 'Package.swift', '.git'];
const stripExt = (p) => p.replace(/\.(d\.ts|tsx?|jsx?|mjs|cjs|vue|svelte|py|dart|rs|css|scss|less)$/i, '');

/** The nearest folder above a file that looks like the root of its package. */
function packageRoot(root, abs) {
  let dir = path.dirname(abs);
  while (dir.length >= root.length) {
    if (PKG_MARKERS.some((m) => fs.existsSync(path.join(dir, m)))) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return root;
}

/** Import specifiers in a source file, resolved to absolute paths (without extension where the language drops it). */
function resolvedImports(text, file, pkg) {
  const dir = path.dirname(file);
  const out = [];
  const rel = (spec) => out.push(stripExt(path.resolve(dir, spec)));
  if (/\.(js|jsx|ts|tsx|mjs|cjs|vue|svelte)$/i.test(file)) {
    for (const m of text.matchAll(/\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|\brequire\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s+['"]([^'"]+)['"]/gm)) {
      const spec = m[1] || m[2] || m[3] || m[4];
      if (spec.startsWith('.')) rel(spec);
      else if (/^[@~]\//.test(spec)) out.push(stripExt(path.join(pkg, 'src', spec.slice(2))));
    }
  } else if (/\.py$/i.test(file)) {
    for (const m of text.matchAll(/^\s*from\s+(\.*)([\w.]*)\s+import\s+([\w, ]+)|^\s*import\s+([\w.]+)/gm)) {
      if (m[4]) {
        out.push('py:' + m[4].replace(/\./g, '/'));
        continue;
      }
      const dots = m[1].length;
      const mod = m[2].replace(/\./g, '/');
      const names = m[3].split(',').map((x) => x.trim()).filter(Boolean);
      if (dots) {
        let base = dir;
        for (let i = 1; i < dots; i++) base = path.dirname(base);
        if (mod) out.push(path.join(base, mod));
        for (const n of names) out.push(path.join(base, mod, n)); // from . import utils
      } else {
        out.push('py:' + mod);
        for (const n of names) out.push('py:' + mod + '/' + n);
      }
    }
  } else if (/\.dart$/i.test(file)) {
    for (const m of text.matchAll(/^\s*(?:import|export|part)\s+['"]([^'"]+)['"]/gm)) {
      const spec = m[1];
      if (spec.startsWith('package:')) out.push(stripExt(path.join(pkg, 'lib', spec.replace(/^package:[^/]+\//, ''))));
      else if (!spec.startsWith('dart:')) rel(spec);
    }
  } else if (/\.(c|h|cc|cpp|hpp|cu|m|mm)$/i.test(file)) {
    for (const m of text.matchAll(/^\s*#\s*(?:include|import)\s+"([^"]+)"/gm)) out.push(path.resolve(dir, m[1]));
  } else if (/\.(css|scss|less)$/i.test(file)) {
    for (const m of text.matchAll(/@(?:import|use|forward)\s+(?:url\()?['"]([^'"]+)['"]/g)) rel(m[1]);
  }
  return out;
}

/**
 * Which project files import each given file? Each import is resolved to a path, within the changed file's own
 * package, so `./App` only counts when it is this App. Dynamic imports and aliases beyond @/ and ~/ are missed:
 * the UI labels the result Derived.
 */
export function findDependents(rootIn, rels) {
  const root = canon(rootIn);
  if (!isDir(root)) return null;
  const want = rels.slice(0, 40).map((rel) => {
    const abs = path.join(root, rel);
    const pkg = packageRoot(root, abs);
    const noExt = /\.(c|h|cc|cpp|hpp|cu|m|mm)$/i.test(rel) ? abs : stripExt(abs);
    const keys = new Set([noExt]);
    if (/[\\/](index|__init__)$/.test(noExt)) keys.add(path.dirname(noExt));
    // python's absolute imports name the module from some source root: match by path suffix
    const pyTail = /\.py$/.test(rel) ? path.relative(pkg, noExt.replace(/[\\/]__init__$/, '')).split(path.sep).join('/') : null;
    return { rel, abs, pkg, keys, pyTail, hits: [] };
  });
  // walk each package on its own, so one huge root folder can't crowd out the files that matter
  const pkgs = [...new Set(want.map((w) => w.pkg))];
  const files = pkgs.flatMap((pkg) => (listTree(pkg) || []).map((f) => ({ ...f, abs: path.join(pkg, f.rel), pkg })));
  let scanned = 0;
  for (const f of files) {
    if (!CODE_EXT.test(f.rel) || f.size > 512 * 1024) continue;
    const { abs, pkg } = f;
    let text;
    try {
      text = fs.readFileSync(abs, 'utf8');
    } catch {
      continue;
    }
    scanned++;
    const imps = resolvedImports(text, abs, pkg);
    if (!imps.length) continue;
    for (const w of want) {
      if (w.pkg !== pkg || w.abs === abs || w.hits.length >= 60) continue;
      if (imps.some((i) => w.keys.has(i) || (w.pyTail && i.startsWith('py:') && (w.pyTail === i.slice(3) || w.pyTail.endsWith('/' + i.slice(3)))))) w.hits.push(path.relative(root, abs).split(path.sep).join('/'));
    }
  }
  return { scanned, dependents: Object.fromEntries(want.map((w) => [w.rel, w.hits])) };
}

// GET /api/projects · /api/project?root= · /api/tree?root= · /api/file?root=&rel= · /api/dependents?root=&files= · /api/log?source=&id=
// GET /api/prices · POST /api/prices/refresh (fetches public price lists; sends nothing about the logs). Refresh is
// off unless ATV_PRICE_REFRESH=1, so by default the app makes no network calls at all: costs use the bundled snapshot.
export function projectsMiddleware(req, res, next) {
  const url = new URL(req.url || '/', 'http://localhost');
  if (!url.pathname.startsWith('/api/')) return next();
  if (!isLocal(req)) {
    res.statusCode = 403;
    res.end('Forbidden');
    return;
  }
  if (url.pathname === '/api/projects') return json(res, { projects: listProjects(), sources: sourceRoots().map((r) => ({ id: r.id, label: r.label, dir: r.dir })) });
  if (url.pathname === '/api/project') {
    // the start screen's path box: a folder on this machine, by absolute path
    const root = url.searchParams.get('root');
    if (!root) return json(res, { error: 'root required' }, 400);
    const r = canon(root);
    return json(res, { root: r, display: redactHomePath(r), exists: isDir(r), git: isDir(path.join(r, '.git')), sessions: sessionsForRoot(r) });
  }
  if (url.pathname === '/api/tree') {
    const files = listTree(url.searchParams.get('root') || '');
    return files ? json(res, { files }) : json(res, { error: 'Not a folder' }, 404);
  }
  if (url.pathname === '/api/file') {
    const f = readProjectFile(url.searchParams.get('root') || '', url.searchParams.get('rel') || '');
    return f ? json(res, f) : json(res, { error: 'Not readable' }, 404);
  }
  if (url.pathname === '/api/prices' && req.method === 'GET') return json(res, { ...loadPrices(), refreshAllowed: priceRefreshAllowed() });
  if (url.pathname === '/api/prices/refresh' && req.method === 'POST') {
    if (!priceRefreshAllowed()) return json(res, { error: 'Price updates are off. Start the app with ATV_PRICE_REFRESH=1 to allow fetching public price lists.' }, 403);
    refreshPrices().then(
      (book) => json(res, book),
      (e) => json(res, { error: String(e.message || e) }, 502),
    );
    return;
  }
  if (url.pathname === '/api/dependents') {
    const out = findDependents(url.searchParams.get('root') || '', (url.searchParams.get('files') || '').split(',').filter(Boolean));
    return out ? json(res, out) : json(res, { error: 'Not a folder' }, 404);
  }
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

export function priceRefreshAllowed() {
  return process.env.ATV_PRICE_REFRESH === '1';
}
