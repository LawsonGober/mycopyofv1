// Which function or class a changed line sits in. Regex outlines per language: an inference, labeled as such in the UI.

export type Lang = 'python' | 'js' | 'c' | 'rust' | 'go' | 'ruby' | 'shell' | 'text';

export function langOf(path: string): Lang {
  const ext = (path.match(/\.([\w]+)$/)?.[1] || '').toLowerCase();
  if (['py', 'pyi'].includes(ext)) return 'python';
  if (['js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'vue', 'svelte'].includes(ext)) return 'js';
  if (['c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'cu', 'cuh', 'cs', 'java', 'kt', 'swift', 'm', 'mm', 'scala', 'dart', 'php'].includes(ext)) return 'c';
  if (ext === 'rs') return 'rust';
  if (ext === 'go') return 'go';
  if (ext === 'rb') return 'ruby';
  if (['sh', 'bash', 'zsh'].includes(ext)) return 'shell';
  return 'text';
}

const NOT_FN = /^(if|for|while|switch|catch|return|else|do|try|with|elif|except|sizeof|new|delete|throw|case|typeof|await|yield|function)$/;

interface Sym {
  line: number; // 1-based
  indent: number;
  name: string;
}

function indentOf(s: string): number {
  let n = 0;
  for (const ch of s) {
    if (ch === ' ') n++;
    else if (ch === '\t') n += 4;
    else break;
  }
  return n;
}

function matchSym(line: string, lang: Lang): string | null {
  let m: RegExpMatchArray | null;
  switch (lang) {
    case 'python':
      m = line.match(/^\s*(?:async\s+)?def\s+(\w+)|^\s*class\s+(\w+)/);
      return m ? m[1] || m[2] : null;
    case 'js':
      m =
        line.match(/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\*?\s+(\w+)/) ||
        line.match(/^\s*(?:export\s+)?(?:const|let|var)\s+(\w+)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*(?::\s*[^=]+)?=>/) ||
        line.match(/^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+(\w+)/) ||
        line.match(/^\s*(?:export\s+)?(?:interface|type|enum)\s+(\w+)/) ||
        line.match(/^\s+(?:(?:public|private|protected|static|async|readonly|override|get|set)\s+)*(\w+)\s*\([^)]*\)\s*(?::\s*[^{]+)?\{\s*$/);
      return m && !NOT_FN.test(m[1]) ? m[1] : null;
    case 'c':
      line = line.replace(/__launch_bounds__\s*\([^)]*\)\s*/g, '').replace(/__attribute__\s*\(\([^)]*\)\)\s*/g, '');
      m =
        line.match(/^\s*(?:template\s*<[^>]*>\s*)?(?:(?:public|private|protected|internal|static|sealed|abstract|partial|final|export|data|open)\s+)*(?:class|struct|namespace|interface|enum|record)\s+(\w+)/) ||
        line.match(/^\s*(?:(?:static|inline|extern|virtual|public|private|protected|internal|override|async|final|const|constexpr|__global__|__device__|__host__|__forceinline__|template\s*<[^>]*>)\s+)*[\w:<>,*&\s]+?[\s*&]+(\w+)\s*\([^;]*\)?\s*(?:const)?\s*\{?\s*$/);
      return m && !NOT_FN.test(m[1]) ? m[1] : null;
    case 'rust':
      m = line.match(/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:fn|struct|enum|trait|impl(?:<[^>]*>)?)\s+(\w+)/);
      return m ? m[1] : null;
    case 'go':
      m = line.match(/^func\s+(?:\([^)]*\)\s*)?(\w+)|^type\s+(\w+)/);
      return m ? m[1] || m[2] : null;
    case 'ruby':
      m = line.match(/^\s*(?:def|class|module)\s+([\w.?!]+)/);
      return m ? m[1] : null;
    case 'shell':
      m = line.match(/^\s*(?:function\s+)?(\w+)\s*\(\)\s*\{/);
      return m ? m[1] : null;
    default:
      return null;
  }
}

export function outline(lines: string[], lang: Lang): Sym[] {
  if (lang === 'text') return [];
  const out: Sym[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.length > 400 || !l.trim()) continue;
    const name = matchSym(l, lang);
    if (name) out.push({ line: i + 1, indent: indentOf(l), name });
  }
  return out;
}

/** Name(s) of the symbols that enclose the given lines, e.g. ["Model.step", "_kda_kernel"]. */
export function enclosing(lines: string[], touched: number[], lang: Lang, syms?: Sym[]): string[] {
  const outl = syms || outline(lines, lang);
  if (!outl.length) return [];
  const names = new Set<string>();
  for (const ln of touched) {
    // nearest symbol above with smaller indent than the line (or the symbol line itself)
    const text = lines[ln - 1] ?? '';
    let ind = text.trim() ? indentOf(text) : Infinity;
    const chain: string[] = [];
    for (let k = outl.length - 1; k >= 0; k--) {
      const s = outl[k];
      if (s.line > ln) continue;
      if (s.line === ln || s.indent < ind) {
        chain.unshift(s.name);
        ind = s.indent;
        if (s.indent === 0) break;
      }
    }
    if (chain.length) names.add(chain.slice(-2).join('.'));
    if (names.size >= 6) break;
  }
  return [...names];
}

/** Symbols defined inside a code fragment (used when we only know the edited snippet). */
export function symbolsIn(text: string, lang: Lang): string[] {
  return [...new Set(outline(text.split('\n'), lang).map((s) => s.name))].slice(0, 6);
}
