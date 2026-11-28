// Shell command heuristics: what a command was for, which files it read or wrote, whether it was a test.
import type { EditOp, FileTouch } from '@atv/model';
import { basename, resolvePath, trunc, oneLine } from './util.ts';

/** Unwrap `/bin/zsh -lc '…' in /dir` (Codex) and similar wrappers — also when the log cut the closing quote off. */
export function unwrapShell(cmd: string): { cmd: string; cwd?: string } {
  let s = cmd.trim();
  let cwd: string | undefined;
  const m = s.match(/^\S*\/?(?:ba|z|da)?sh\s+-l?c\s+(['"])([\s\S]*)\1(?:\s+in\s+(\S+))?\s*$/);
  if (m) {
    s = m[1] === "'" ? m[2].replace(/'\\''/g, "'") : m[2].replace(/\\"/g, '"');
    cwd = m[3];
  } else {
    const open = s.match(/^\S*\/?(?:ba|z|da)?sh\s+-l?c\s+(['"])/);
    if (open) s = s.slice(open[0].length);
  }
  return { cmd: s, cwd };
}

/** A heredoc opener with no body: the log kept only the first line of the command. */
export function looksTruncated(cmd: string): boolean {
  return /<<-?\s*['"]?\w+['"]?\s*['"]?$/.test(cmd.trim());
}

export function commandOf(input: any): string | null {
  if (!input || typeof input !== 'object') return typeof input === 'string' ? input : null;
  const c = input.command ?? input.cmd ?? input.CommandLine ?? input.commandLine ?? input.script;
  if (Array.isArray(c)) {
    if (c.length >= 3 && /(^|\/)(ba|z|da)?sh$/.test(c[0]) && /^-l?c$/.test(c[1])) return c.slice(2).join(' ');
    // Windows: ["powershell.exe", "-Command", "…"], ["cmd.exe", "/c", "…"]
    const ps = c.findIndex((x: string) => /^(-c|-command|\/c)$/i.test(x));
    if (ps > 0 && /(powershell|pwsh|cmd)(\.exe)?$/i.test(c[0])) return c.slice(ps + 1).join(' ');
    return c.join(' ');
  }
  return typeof c === 'string' ? c : null;
}

/** Split a command line into segments at unquoted &&, ||, ;, | and newlines. Heredoc bodies are dropped. */
function segments(cmd: string): string[] {
  const body = cmd.replace(/<<-?\s*['"]?(\w+)['"]?[^\n]*\n[\s\S]*?\n\s*\1\b/g, (m) => m.split('\n')[0]);
  const out: string[] = [];
  let cur = '';
  let q: string | null = null;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (q) {
      if (c === '\\' && q === '"' && i + 1 < body.length) {
        cur += c + body[++i];
        continue;
      }
      if (c === q) q = null;
      cur += c;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      q = c;
      cur += c;
      continue;
    }
    if (c === '\\' && body[i + 1] === '\n') {
      i++;
      cur += ' ';
      continue;
    }
    const two = body.slice(i, i + 2);
    if (two === '&&' || two === '||') {
      out.push(cur);
      cur = '';
      i++;
      continue;
    }
    if (c === ';' || c === '\n' || c === '|' || (c === '&' && body[i + 1] !== '>' && body[i - 1] !== '>')) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += c;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

/** Inline scripts that write files: python heredocs with open(…, 'w') / Path(…).write_text.
 *  The common agent idiom `s = open(f).read(); s = s.replace(a, b); open(f, 'w').write(s)` is turned into real replace edits. */
function scriptWrites(cmd: string, cwd?: string): EditOp[] {
  const out: EditOp[] = [];
  const bodies = [...cmd.matchAll(/<<-?\s*['"]?(\w+)['"]?[^\n]*\n([\s\S]*?)\n\s*\1\b/g)].map((m) => m[2]);
  for (const whole of bodies) {
    const helper = /def\s+(\w+)\s*\(\s*\w+\s*,\s*\w+[^)]*\)\s*:[\s\S]{0,200}?\b(\w+)\s*=\s*\2\.replace\(/.exec(whole);
    // `p = root/'a'; …; p = root/'b'; …` — each stretch between reassignments sees its own paths
    for (const { text: b, vars: strVars } of pathSegments(whole)) {
      const written = new Set<string>();
      const argPath = (lit?: string, v?: string) => (lit != null ? lit : v != null ? strVars.get(v) : undefined);
      for (const m of b.matchAll(/open\(\s*(?:r?(['"])([^'"]+)\1|(\w+))\s*,\s*['"][wa]b?['"]/g)) {
        const p = argPath(m[2], m[3]);
        if (p) written.add(p);
      }
      for (const m of b.matchAll(/(?:Path\(\s*(?:r?(['"])([^'"]+)\1|(\w+))\s*\)|\b(\w+))\.write_(?:text|bytes)\(/g)) {
        const p = argPath(m[2], m[3]) ?? (m[4] ? strVars.get(m[4]) : undefined);
        if (p) written.add(p);
      }
      // content variables: s = open(path).read()  /  s = Path(path).read_text()  /  s = p.read_text()
      const contentOf = new Map<string, string>();
      for (const m of b.matchAll(/\b(\w+)\s*=\s*(?:open\(\s*(?:r?(['"])([^'"]+)\2|(\w+))\s*\)\.read\(\)|Path\(\s*(?:r?(['"])([^'"]+)\5|(\w+))\s*\)\.read_text\(\)|(\w+)\.read_text\(\))/g)) {
        const p = argPath(m[3], m[4]) ?? argPath(m[6], m[7]) ?? (m[8] ? strVars.get(m[8]) : undefined);
        if (p) contentOf.set(m[1], p);
      }
      const replaced = new Set<string>();
      if (contentOf.size) {
        const re = new RegExp(`\\b(?:(${[...contentOf.keys()].join('|')})\\s*=\\s*\\1\\.replace|${helper ? helper[1] : '\\u0000'})\\(`, 'g');
        let m: RegExpExecArray | null;
        while ((m = re.exec(b))) {
          const v = m[1] || (helper ? helper[2] : '');
          const path = contentOf.get(v);
          const a = readPyString(b, re.lastIndex);
          if (!path || !a) continue;
          const comma = b.slice(a.end).match(/^\s*,\s*/);
          if (!comma) continue;
          const c = readPyString(b, a.end + comma[0].length);
          if (!c) continue;
          if (!written.has(path) && !/write/.test(whole)) continue;
          out.push({ path: resolvePath(path, cwd), kind: 'replace', oldStr: a.value, newStr: c.value, approx: true });
          replaced.add(path);
          re.lastIndex = c.end;
        }
      }
      for (const p of written) if (!replaced.has(p)) out.push({ path: resolvePath(p, cwd), kind: 'opaque', approx: true });
    }
  }
  return out.filter((o) => !/[{}$]/.test(o.path));
}

/** Split a script where a path variable is reassigned, carrying each variable's value at that point.
 *  Understands 'a/b', Path('a/b'), root / 'b', Path(root, 'b') and os.path.join(root, 'b'). */
function pathSegments(b: string): { text: string; vars: Map<string, string> }[] {
  const vars = new Map<string, string>();
  const segs: { text: string; vars: Map<string, string> }[] = [];
  let cur: string[] = [];
  const join = (base: string, rel: string) => (rel.startsWith('/') ? rel : base.replace(/\/+$/, '') + '/' + rel);
  const evalPath = (expr: string): string | null => {
    let m = expr.match(/^(?:Path\()?\s*r?(['"])([^'"\n{}]+)\1\s*\)?$/);
    if (m) return m[2];
    m = expr.match(/^\(?\s*(\w+)\s*\/\s*r?(['"])([^'"\n{}]+)\2\s*\)?$/);
    if (m && vars.has(m[1])) return join(vars.get(m[1])!, m[3]);
    m = expr.match(/^(?:Path|os\.path\.join)\(\s*(\w+)\s*,\s*r?(['"])([^'"\n{}]+)\2\s*\)$/);
    if (m && vars.has(m[1])) return join(vars.get(m[1])!, m[3]);
    return null;
  };
  for (const line of b.split('\n')) {
    const m = line.match(/^\s*(\w+)\s*=\s*(.+?)\s*$/);
    const val = m ? evalPath(m[2]) : null;
    if (m && val != null) {
      if (vars.has(m[1]) && cur.length) {
        segs.push({ text: cur.join('\n'), vars: new Map(vars) });
        cur = [];
      }
      vars.set(m[1], val);
    }
    cur.push(line);
  }
  segs.push({ text: cur.join('\n'), vars: new Map(vars) });
  return segs;
}

/** Read a Python string literal (', ", triple-quoted, r/b prefixes) starting at `i` (after optional spaces). */
function readPyString(src: string, i: number): { value: string; end: number } | null {
  while (src[i] === ' ' || src[i] === '\n' || src[i] === '\t') i++;
  let raw = false;
  while (/[rRbBuU]/.test(src[i] || '')) {
    if (/[rR]/.test(src[i])) raw = true;
    i++;
  }
  if (/[fF]/.test(src[i] || '')) return null;
  const q = src[i];
  if (q !== "'" && q !== '"') return null;
  const triple = src.slice(i, i + 3) === q.repeat(3);
  const close = triple ? q.repeat(3) : q;
  let j = i + close.length;
  let val = '';
  while (j < src.length) {
    if (src.startsWith(close, j)) return { value: val, end: j + close.length };
    const ch = src[j];
    if (!triple && ch === '\n') return null;
    if (ch === '\\' && !raw) {
      const nx = src[j + 1];
      const map: Record<string, string> = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"', '0': '\0', '\n': '' };
      val += nx in map ? map[nx] : '\\' + nx;
      j += 2;
      continue;
    }
    val += ch;
    j++;
  }
  return null;
}

// `.` and `:` only as commands (`. ./env.sh`, `: noop`): a path that starts with a dot (.venv/bin/python) is not filler
const FILLER = /^(?:(cd|export|source|set|echo|printf|true|false|sleep|time|unset|ulimit|alias|clear|wait|exit|trap)\b|[.:](?=\s|$))/;
const READ_ONLY = /^(cat|ls|ll|head|tail|less|more|grep|egrep|rg|ag|find|fd|tree|wc|nl|sed\s+-n|sed\s+-E\s+-n|awk|cut|sort|uniq|tr|column|diff|cmp|stat|file|du|df|pwd|which|whereis|type|command\s+-v|realpath|readlink|basename|dirname|nvidia-smi|pgrep|pidof|lsof|ps|watch|tasklist|test\s+-[efd]|\[|nvcc\s+--version|python3?\s+--version|python3?\s+-c\s+["']import\s+\w+[^"']*print\(\w+\.__version__|git\s+(status|log|diff|show|branch|ls-files|blame|rev-parse|remote)|uname|hostname|whoami|id|date|env|printenv|ps|top|lscpu|free|jq|xxd|od|hexdump|strings|objdump|cuobjdump|nm|ldd|pip\s+(show|list|freeze)|uv\s+pip\s+(show|list)|conda\s+list|npm\s+(ls|list|view)|ldconfig\s+-p)\b/;
const TEST =
  /\b(pytest|py\.test|unittest|nosetests|tox|nox|check\.py|test_\w+\.py|\w+_test\.py|tests?\.py|npm\s+(run\s+)?test|yarn\s+(run\s+)?test|pnpm\s+(run\s+)?test|bun\s+test|vitest|jest|mocha|playwright\s+test|cargo\s+test|go\s+test|ctest|make\s+(test|check)|mvn\s+(test|verify)|gradlew?\s+test|rspec|phpunit|dotnet\s+test|swift\s+test|xcodebuild\s+test|deno\s+test|tsc(\s+(--noEmit|-b|-p|--build)\b|\s*$)|npx\s+tsc\b|npm\s+run\s+(typecheck|lint|check[\w:-]*|test[\w:-]*|verify)|(check|test|verify)[\w-]*\.(ts|js|mjs|sh)\b|eslint|ruff\s+check|mypy|pyright|cargo\s+check|go\s+vet|swift\s+build)\b/i;
// PowerShell / cmd equivalents of the read-only commands above
const PS_READ = /^(get-content|gc|type|get-childitem|gci|dir|select-string|sls|test-path|get-item|resolve-path|get-command|where(\.exe)?|get-location|get-process|get-filehash)\b/i;
const BENCH = /\b(benchmark\w*\.py|bench\.py|ncu|nsys|nvprof|perf\s+stat|hyperfine|cProfile|profile\w*\.py|timeit)\b/;
const BUILD = /\b(make|cmake|ninja|nvcc|gcc|g\+\+|clang|cargo\s+build|go\s+build|npm\s+run\s+build|vite\s+build|tsc|webpack|setup\.py\s+build|pip\s+wheel)\b/;
const INSTALL = /\b(pip3?\s+install|uv\s+(pip\s+)?(install|add|sync)|npm\s+(i|install|ci)|yarn\s+add|pnpm\s+(add|install)|brew\s+install|apt(-get)?\s+install|conda\s+install|cargo\s+add|go\s+get|poetry\s+add)\b/;
const VCS = /^git\s+(commit|push|checkout|switch|reset|revert|stash|merge|rebase|cherry-pick|restore|add|rm|mv|tag|pull|fetch|clone|apply)\b/;

export type ShellKind = 'test' | 'explore' | 'build' | 'install' | 'bench' | 'vcs' | 'edit' | 'run';

export interface ShellInfo {
  kind: ShellKind;
  title: string;
  touches: FileTouch[];
  edits: EditOp[];
  main: string; // the segment that names the command
}

function pathArgs(seg: string): string[] {
  const toks = seg.match(/"[^"]*"|'[^']*'|\S+/g) || [];
  // single quotes make $ literal ('routes/$projectId.tsx'), so only unquoted or double-quoted $ means a variable
  return toks
    .slice(1)
    .filter((t) => !/[$`]/.test(t) || /^'.*'$/.test(t))
    .map((t) => t.replace(/^['"]|['"]$/g, ''))
    .filter((t) => !t.startsWith('-') && /[./]/.test(t) && !/[*?`(){}<>|=]/.test(t) && !/^\d+(\.\d+)?$/.test(t) && t.length < 300);
}

function shortCmd(seg: string): string {
  const s = seg.replace(/^(sudo|uv\s+run|poetry\s+run|pipenv\s+run|npx|bunx|timeout\s+\d+\w?|CUDA_\w+=\S+|\w+=\S+)\s+/g, '');
  return trunc(oneLine(s), 64);
}

/** Pull heredoc file writes out of a command: `cat > f <<'EOF' … EOF` and `cat <<EOF > f`. */
function heredocWrites(cmd: string, cwd?: string): EditOp[] {
  const out: EditOp[] = [];
  const reA = /(?:cat|tee)\s+(-a\s+)?(>{0,2})\s*(?:"([^"]+)"|'([^']+)'|([^\s<>|;&]+))\s*<<-?\s*['"]?(\w+)['"]?[^\n]*\n([\s\S]*?)\n\s*\6\b/g;
  const reB = /cat\s+<<-?\s*['"]?(\w+)['"]?\s*(>{1,2})\s*(?:"([^"]+)"|'([^']+)'|([^\s<>|;&]+))[^\n]*\n([\s\S]*?)\n\s*\1\b/g;
  let m: RegExpExecArray | null;
  while ((m = reA.exec(cmd))) {
    const p = m[3] || m[4] || m[5];
    const append = !!m[1] || m[2] === '>>';
    if (p && p !== '/dev/null') out.push({ path: resolvePath(p, cwd), kind: 'write', content: m[7] + '\n', append, approx: true });
  }
  while ((m = reB.exec(cmd))) {
    const p = m[3] || m[4] || m[5];
    if (p && p !== '/dev/null') out.push({ path: resolvePath(p, cwd), kind: 'write', content: m[6] + '\n', append: m[2] === '>>', approx: true });
  }
  return out;
}

/** `sed -i[.bak] [-E] -e 's/a/b/g' -e … file…` → substitutions we can replay. Anything fancier returns null. */
function parseSed(seg: string): { subs: { re: string; to: string; flags: string; ere: boolean }[]; files: string[] } | null {
  const toks = seg.match(/'(?:[^']|'\\'')*'|"(?:[^"\\]|\\.)*"|\S+/g) || [];
  let ere = false;
  const exprs: string[] = [];
  const files: string[] = [];
  for (let i = 1; i < toks.length; i++) {
    const t = toks[i];
    const un = t.replace(/^'([\s\S]*)'$/, '$1').replace(/^"([\s\S]*)"$/, '$1');
    if (/^-i/.test(t)) {
      if (t === '-i' && toks[i + 1] === "''") i++;
      continue;
    }
    if (t === '-E' || t === '-r') ere = true;
    else if (t === '-e') exprs.push((toks[++i] || '').replace(/^'([\s\S]*)'$/, '$1').replace(/^"([\s\S]*)"$/, '$1'));
    else if (t.startsWith('-')) return null;
    else if (!exprs.length) exprs.push(un);
    else files.push(un);
  }
  if (!exprs.length || !files.length) return null;
  const subs: { re: string; to: string; flags: string; ere: boolean }[] = [];
  for (const ex of exprs.flatMap((e) => e.split(/;\s*(?=s.)/))) {
    const d = ex.trim()[1];
    if (ex.trim()[0] !== 's' || !d || /[\w\s\\]/.test(d)) return null;
    const parts: string[] = [];
    let cur = '';
    const body = ex.trim().slice(2);
    for (let i = 0; i < body.length; i++) {
      if (body[i] === '\\' && body[i + 1] === d) {
        cur += d;
        i++;
      } else if (body[i] === d) {
        parts.push(cur);
        cur = '';
      } else cur += body[i];
    }
    parts.push(cur);
    if (parts.length < 3 || /[^gI0-9]/.test(parts[2])) return null;
    subs.push({ re: parts[0], to: parts[1], flags: parts[2], ere });
  }
  return subs.length ? { subs, files } : null;
}

const SCRATCH = /^(\/dev\/|\/tmp\/|\/private\/|\/proc\/|\/var\/folders\/)|\/scratchpad\/|\/AppData\/Local\/Temp\/|^[A-Z]:\/Windows\/|^NUL$/i;

export function analyzeShell(cmdRaw: string, cwdIn?: string): ShellInfo {
  const { cmd, cwd: wrapCwd } = unwrapShell(cmdRaw);
  let cwd = wrapCwd || cwdIn;
  const segs = segments(cmd);
  const touches: FileTouch[] = [];
  // `cd sub && python3 - <<EOF …` — the script's relative paths start from where the cd landed
  let docCwd = cwd;
  const doc = cmd.indexOf('<<');
  if (doc > 0)
    for (const seg of segments(cmd.slice(0, doc))) {
      const m = seg.match(/^cd\s+(\S+)/);
      if (m) docCwd = resolvePath(m[1].replace(/^['"]|['"]$/g, ''), docCwd);
    }
  // a path built from a shell variable ($S/out.md) can't be resolved, so it isn't a file we can follow
  const edits: EditOp[] = [...heredocWrites(cmd, docCwd), ...scriptWrites(cmd, docCwd)].filter((o) => !/[$`]/.test(o.path));
  let kinds = new Set<ShellKind>();
  let main = '';
  let mainRank = -1;
  const rank: Record<ShellKind, number> = { test: 7, edit: 6, vcs: 5, bench: 4, build: 3, install: 3, run: 2, explore: 1 };

  for (const seg of segs) {
    const cdm = seg.match(/^cd\s+(\S+)/);
    if (cdm) {
      cwd = resolvePath(cdm[1].replace(/^['"]|['"]$/g, ''), cwd);
      continue;
    }
    if (FILLER.test(seg)) continue;
    const plain = seg.replace(/^(sudo|uv\s+run|poetry\s+run|npx|timeout\s+\d+\w?|\w+=\S+)\s+/g, '');
    let k: ShellKind;
    const readOnly = (READ_ONLY.test(plain) || PS_READ.test(plain)) && !/(^|\s)>{1,2}\s*[^&\s]/.test(plain);
    const runsScript = /^(\S*python[\d.]*|\S*pytest|uv|node|bun|deno|bash|sh|zsh|\.\/)/.test(plain) || !/\.py\b/.test(plain);
    if (readOnly) k = 'explore';
    else if (TEST.test(plain) && runsScript) k = 'test';
    else if (/^sed\s+-i|^perl\s+-pi|^(rm|mv|cp|mkdir|touch|chmod|ln)\b/.test(plain)) k = 'edit';
    else if (VCS.test(plain)) k = 'vcs';
    else if (BENCH.test(plain)) k = 'bench';
    else if (INSTALL.test(plain)) k = 'install';
    else if (BUILD.test(plain) && !/^python/.test(plain)) k = 'build';
    else k = 'run';
    kinds.add(k);
    if (rank[k] > mainRank) {
      mainRank = rank[k];
      main = seg;
    }
    // file effects
    if (/^(cat|head|tail|less|more|nl|wc|sed\s+-n|bat|get-content|gc|type)\b/i.test(plain)) for (const p of pathArgs(plain)) touches.push({ path: resolvePath(p, cwd), op: 'read' });
    else if (/^(grep|rg|egrep|ag)\b/.test(plain)) touches.push(...pathArgs(plain).slice(1).map((p) => ({ path: resolvePath(p, cwd), op: 'search' as const })));
    else if (/^sed\s+-i|^perl\s+-pi/.test(plain)) {
      const sed = /^sed\s/.test(plain) ? parseSed(plain) : null;
      if (sed) for (const f of sed.files) edits.push({ path: resolvePath(f, cwd), kind: 'sed', subs: sed.subs, approx: true });
      else {
        const ps = pathArgs(plain).filter((p) => !/^s[/|#]/.test(p));
        const last = ps[ps.length - 1];
        if (last) edits.push({ path: resolvePath(last, cwd), kind: 'opaque', approx: true });
      }
    } else if (/^rm\b/.test(plain)) for (const p of pathArgs(plain)) edits.push({ path: resolvePath(p, cwd), kind: 'delete' });
    else if (/^mv\b/.test(plain)) {
      const ps = pathArgs(plain);
      if (ps.length === 2) edits.push({ path: resolvePath(ps[0], cwd), kind: 'delete', movedTo: resolvePath(ps[1], cwd) });
    } else if (/^cp\b/.test(plain)) {
      const ps = pathArgs(plain);
      if (ps.length === 2 && /\.\w+$/.test(ps[1])) edits.push({ path: resolvePath(ps[1], cwd), kind: 'opaque', approx: true });
    } else if (/^(python3?|node|bash|sh|\.\/)\S*\s/.test(plain) || /^\.\//.test(plain)) {
      const script = pathArgs(plain)[0];
      if (script && /\.(py|js|ts|sh|mjs)$/.test(script)) touches.push({ path: resolvePath(script, cwd), op: 'read' });
    }
    const echo = seg.match(/^(?:echo|printf)\s+[\s\S]*?\s>\s*([^\s;&|]+)$/);
    if (echo) edits.push({ path: resolvePath(echo[1], cwd), kind: 'opaque', approx: true });
  }

  const realEdits = edits.filter((e) => !SCRATCH.test(e.path));
  if (realEdits.length) kinds.add('edit');
  const kind: ShellKind = kinds.has('test') ? 'test' : realEdits.length ? 'edit' : kinds.has('vcs') ? 'vcs' : kinds.has('bench') ? 'bench' : kinds.has('build') ? 'build' : kinds.has('install') ? 'install' : kinds.has('run') ? 'run' : kinds.size ? 'explore' : 'run';
  if (!main) main = segs.find((s) => !/^cd\b/.test(s)) || cmd;
  let title = shellTitle(kind, main, touches, realEdits);
  // edit-then-check in one command: say both
  if (kind === 'test' && realEdits.length) title = `${shellTitle('edit', main, touches, realEdits).replace(/ via shell$/, '')}, then ${title.replace(/^Ran /, 'ran ')}`.replace(/^Wrote /, 'Edited ');
  return { kind, title, touches: dedupeTouches(touches), edits: realEdits, main };
}

function dedupeTouches(t: FileTouch[]): FileTouch[] {
  const seen = new Set<string>();
  return t.filter((x) => {
    const k = x.op + x.path;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function shellTitle(kind: ShellKind, main: string, touches: FileTouch[], edits: EditOp[]): string {
  const plain = main.replace(/^(sudo|uv\s+run|poetry\s+run|npx|timeout\s+\d+\w?|\w+=\S+)\s+/g, '');
  const names = (xs: string[]) => {
    const u = [...new Set(xs.map(basename))];
    return u.length <= 2 ? u.join(', ') : `${u.slice(0, 2).join(', ')} +${u.length - 2}`;
  };
  switch (kind) {
    case 'test': {
      const t = plain.match(TEST);
      const script = plain.match(/\b([\w./-]*\.py)\b/);
      return 'Ran ' + (script ? basename(script[1]) : t ? t[0] : shortCmd(plain));
    }
    case 'edit':
      if (edits.length) return (edits.every((e) => e.kind === 'delete') ? 'Removed ' : 'Wrote ') + names(edits.map((e) => e.path)) + ' via shell';
      return shortCmd(plain);
    case 'explore': {
      const reads = touches.filter((t) => t.op === 'read').map((t) => t.path);
      if (/^(grep|rg|egrep|ag|select-string|sls)\b/i.test(plain)) {
        const q = plain.match(/\s(?:-\w+\s+)*(?:"([^"]+)"|'([^']+)'|([^\s-][^\s]*))/);
        return 'Searched for ' + trunc(q ? q[1] || q[2] || q[3] : 'text', 40);
      }
      if (reads.length) return 'Read ' + names(reads);
      if (/^(ls|tree|find|fd|get-childitem|gci|dir)\b/i.test(plain)) return 'Listed files';
      if (/^git\b/.test(plain)) return 'Checked ' + plain.split(/\s+/).slice(0, 2).join(' ');
      if (/^nvidia-smi/.test(plain)) return 'Checked GPU';
      if (/--version|__version__/.test(plain)) return 'Checked versions';
      return shortCmd(plain);
    }
    case 'bench':
      return /ncu|nsys|nvprof|profile/i.test(plain) ? 'Profiled ' + shortCmd(plain).replace(/^(ncu|nsys\s+\w+|nvprof)\s+/, '') : 'Benchmarked ' + (plain.match(/\b([\w./-]*\.py)\b/)?.[1] ? basename(plain.match(/\b([\w./-]*\.py)\b/)![1]) : shortCmd(plain));
    case 'build':
      return 'Built ' + shortCmd(plain);
    case 'install':
      return 'Installed ' + shortCmd(plain.replace(INSTALL, '').trim() || plain);
    case 'vcs':
      return 'git ' + plain.split(/\s+/)[1];
    default:
      if (/^\S*python[\d.]*\s+-\s*(<<|$)/.test(plain)) return 'Ran an inline Python script';
      if (/^\S*python[\d.]*\s+-c\b/.test(plain)) return 'Ran a Python one-liner';
      if (/^\S*python[\d.]*\s+(\S+\.py)/.test(plain)) return 'Ran ' + basename(plain.match(/^\S*python[\d.]*\s+(\S+\.py)/)![1]);
      return 'Ran ' + shortCmd(plain.replace(/^\/\S*\/(\w[\w.-]*)/, '$1'));
  }
}

export function testVerdict(text: string, exitCode: number | null | undefined, isError: boolean): 'pass' | 'fail' | null {
  if (exitCode != null && exitCode !== 0) return 'fail';
  const tail = text.slice(-4000);
  if (/\b[1-9]\d* (failed|errors?|failures?)\b|\bFAIL(ED|URE)?\b|Traceback \(most recent call last\)|AssertionError|\bTests?:\s+[1-9]\d* failed|error TS\d+|^\s*E\s{2,}\w/m.test(tail)) return 'fail';
  if (isError) return 'fail';
  if (!tail.trim()) return 'pass'; // a check that prints nothing and doesn't error (tsc, linters) passed
  if (/\b0 (failures?|errors?)\b|\b\d+ passed\b|\bPASS(ED)?\b|\bOK\b\s*$|All tests passed|tests? passed|0 failed|✓|\bSUCCESS\b/im.test(tail)) return 'pass';
  if (exitCode === 0) return 'pass';
  return null;
}

export function backgroundIdOf(text: string): string | null {
  const m =
    text.match(/running in background with ID:?\s*([\w-]+)/i) ||
    text.match(/\/tasks\/([\w-]+)\.output/) ||
    text.match(/Process running with session ID\s*(\d+)/i) ||
    text.match(/background(?:ed)? (?:task|shell)[^\n]*?\b(?:id|ID)[:=]?\s*([\w-]+)/);
  return m ? m[1] : null;
}
