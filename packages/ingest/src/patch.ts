// Codex `apply_patch` envelopes → EditOps.
import type { EditOp, UnifiedHunk } from '@atv/model';
import { resolvePath } from './util.ts';

export function parseApplyPatch(text: string, cwd?: string): EditOp[] {
  const out: EditOp[] = [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let cur: EditOp | null = null;
  let hunk: UnifiedHunk | null = null;
  const flush = () => {
    if (cur && cur.kind === 'patch' && hunk && hunk.lines.length) cur.hunks!.push(hunk);
    hunk = null;
  };
  for (const raw of lines) {
    const l = raw;
    let m: RegExpMatchArray | null;
    if (/^\*\*\* (Begin|End) Patch/.test(l)) {
      flush();
      continue;
    }
    if ((m = l.match(/^\*\*\* Add File:\s*(.+)$/))) {
      flush();
      cur = { path: resolvePath(m[1].trim(), cwd), kind: 'write', content: '', create: true };
      out.push(cur);
      continue;
    }
    if ((m = l.match(/^\*\*\* Delete File:\s*(.+)$/))) {
      flush();
      cur = { path: resolvePath(m[1].trim(), cwd), kind: 'delete' };
      out.push(cur);
      continue;
    }
    if ((m = l.match(/^\*\*\* Update File:\s*(.+)$/))) {
      flush();
      cur = { path: resolvePath(m[1].trim(), cwd), kind: 'patch', hunks: [] };
      out.push(cur);
      continue;
    }
    if ((m = l.match(/^\*\*\* Move to:\s*(.+)$/)) && cur) {
      cur.movedTo = resolvePath(m[1].trim(), cwd);
      continue;
    }
    if (!cur) continue;
    if (cur.kind === 'write') {
      if (l.startsWith('+')) cur.content += l.slice(1) + '\n';
      continue;
    }
    if (cur.kind !== 'patch') continue;
    if (l.startsWith('@@')) {
      flush();
      hunk = { oldStart: null, newStart: null, lines: [] };
      continue;
    }
    if (l === '*** End of File') continue;
    if (!hunk) hunk = { oldStart: null, newStart: null, lines: [] };
    if (l.startsWith('+') || l.startsWith('-') || l.startsWith(' ')) hunk.lines.push(l);
    else if (l === '') hunk.lines.push(' ');
  }
  flush();
  return out;
}

/** Find apply_patch bodies inside a shell command or a JS `exec` wrapper (possibly as escaped string literals). */
export function extractPatches(text: string): string[] {
  if (!text || !text.includes('*** Begin Patch')) return [];
  const out: string[] = [];
  const re = /\*\*\* Begin Patch[\s\S]*?\*\*\* End Patch/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    let body = m[0];
    if (!body.includes('\n') && body.includes('\\n')) {
      try {
        body = JSON.parse('"' + body.replace(/(?<!\\)"/g, '\\"') + '"');
      } catch {
        body = body.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      }
    }
    out.push(body);
  }
  return out;
}

/** Commands inside a Codex JS `exec` wrapper: tools.exec_command({cmd:"…"}). */
export function extractExecCommands(raw: string): string[] {
  const out: string[] = [];
  const re = /exec_command\(\s*\{\s*(?:cmd|command)\s*:\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const lit = m[1];
    if (lit[0] === '"') {
      try {
        out.push(JSON.parse(lit));
        continue;
      } catch {}
    }
    out.push(lit.slice(1, -1).replace(/\\n/g, '\n').replace(/\\(['"`\\])/g, '$1'));
  }
  return out;
}
