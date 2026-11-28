// Tool calls → what they did. Agents name their tools differently (Bash, exec_command, run_command,
// shell…), so the input's shape matters more than the tool name.
import type { Category, EditOp, FileTouch, TraceEvent } from '@atv/model';
import { analyzeShell, backgroundIdOf, commandOf, looksTruncated, testVerdict, unwrapShell } from './shell.ts';
import { extractExecCommands, extractPatches, parseApplyPatch } from './patch.ts';
import { basename, canonPath, oneLine, resolvePath, trunc, asText } from './util.ts';

export interface ToolCtx {
  cwd?: string;
  tasks: Map<string, string>; // plan task id → subject (TaskCreate/TaskUpdate)
  taskSeq: number;
}

export interface ToolDesc {
  category: Category;
  title: string;
  subtitle?: string;
  touches: FileTouch[];
  edits: EditOp[];
  waitsFor?: string;
  plan?: { text: string; status: 'done' | 'active' | 'pending' }[];
  planUpdate?: { id: string; status: string; subject?: string };
  purpose?: string;
  truncated?: boolean; // the log kept only part of the command
  shellKind?: string;
}

const pick = (o: any, keys: string[]): any => {
  for (const k of keys) if (o && o[k] != null && o[k] !== '') return o[k];
  return undefined;
};
const PATH_KEYS = ['file_path', 'filePath', 'path', 'target_file', 'TargetFile', 'AbsolutePath', 'file', 'filename', 'notebook_path'];
const OLD_KEYS = ['old_string', 'oldString', 'old_str', 'old', 'search', 'TargetContent'];
const NEW_KEYS = ['new_string', 'newString', 'new_str', 'new', 'replace', 'ReplacementContent'];
const CONTENT_KEYS = ['content', 'file_text', 'streamContent', 'CodeContent', 'contents', 'text', 'code'];

const names = (paths: string[]) => {
  const u = [...new Set(paths.map(basename))];
  return u.length <= 2 ? u.join(', ') : `${u.slice(0, 2).join(', ')} +${u.length - 2}`;
};

function statusWord(s: string): 'done' | 'active' | 'pending' {
  return /complete|done/i.test(s) ? 'done' : /progress|active|doing/i.test(s) ? 'active' : 'pending';
}

export function describeTool(nameIn: string, input: any, ctx: ToolCtx): ToolDesc {
  const d = describeInner(nameIn, input, ctx);
  const inp = input && typeof input === 'object' ? input : {};
  const why = inp.description ?? inp.instruction ?? inp.Instruction ?? inp.explanation ?? inp.Description ?? inp.reason;
  if (typeof why === 'string' && why.trim() && d.category !== 'delegate' && d.category !== 'plan') d.purpose = trunc(oneLine(why), 240);
  return d;
}

function describeInner(nameIn: string, input: any, ctx: ToolCtx): ToolDesc {
  const name = nameIn || 'tool';
  const lname = name.toLowerCase().replace(/^mcp__[^_]+__/, '');
  const inp = input && typeof input === 'object' ? input : { raw: input };
  const cwd = canonPath(inp.workdir || inp.workingDirectory || inp.cwd) || ctx.cwd;
  const d: ToolDesc = { category: 'run', title: name, touches: [], edits: [] };

  // ── plans / todos ──────────────────────────────────────────────
  if (lname === 'todowrite' && Array.isArray(inp.todos)) {
    d.category = 'plan';
    d.plan = inp.todos.map((t: any) => ({ text: String(t.content || t.activeForm || ''), status: statusWord(String(t.status || '')) }));
    const act = d.plan!.find((x) => x.status === 'active');
    d.title = act ? 'Plan: ' + act.text : 'Updated plan';
    d.subtitle = `${d.plan!.filter((x) => x.status === 'done').length}/${d.plan!.length} done`;
    return d;
  }
  if (lname === 'update_plan' && Array.isArray(inp.plan)) {
    d.category = 'plan';
    d.plan = inp.plan.map((t: any) => ({ text: String(t.step || t.content || ''), status: statusWord(String(t.status || '')) }));
    const act = d.plan!.find((x) => x.status === 'active');
    d.title = act ? 'Plan: ' + act.text : 'Updated plan';
    d.subtitle = inp.explanation ? trunc(oneLine(inp.explanation), 120) : `${d.plan!.filter((x) => x.status === 'done').length}/${d.plan!.length} done`;
    return d;
  }
  if (lname === 'taskcreate' && inp.subject) {
    const id = String(++ctx.taskSeq);
    ctx.tasks.set(id, String(inp.subject));
    d.category = 'plan';
    d.title = 'Planned: ' + inp.subject;
    d.subtitle = inp.description ? trunc(oneLine(inp.description), 140) : undefined;
    d.planUpdate = { id, status: 'pending', subject: inp.subject };
    return d;
  }
  if (lname === 'taskupdate' && inp.taskId != null) {
    const subj = ctx.tasks.get(String(inp.taskId));
    if (inp.subject) ctx.tasks.set(String(inp.taskId), String(inp.subject));
    d.category = 'plan';
    const st = String(inp.status || '');
    const verb = /complete/.test(st) ? 'Finished' : /progress/.test(st) ? 'Started' : /delete/.test(st) ? 'Dropped' : 'Updated';
    d.title = `${verb}: ${subj || inp.subject || 'task ' + inp.taskId}`;
    d.planUpdate = { id: String(inp.taskId), status: st, subject: subj || inp.subject };
    return d;
  }
  if (lname === 'manage_task') {
    d.category = 'plan';
    d.title = `${inp.Action || 'Updated'} task ${inp.TaskId ?? ''}`.trim();
    return d;
  }

  // ── sub-agents & background work ───────────────────────────────
  if (['task', 'agent', 'spawn_agent', 'dispatch_agent'].includes(lname) && (inp.prompt || inp.description || inp.message)) {
    d.category = 'delegate';
    d.title = 'Delegated: ' + trunc(oneLine(inp.description || inp.message || inp.prompt), 70);
    d.subtitle = inp.subagent_type ? String(inp.subagent_type) : undefined;
    return d;
  }
  if (['taskoutput', 'bashoutput', 'wait', 'await', 'get_command_or_subagent_output', 'write_stdin', 'monitor', 'taskstop', 'killshell', 'command_status'].includes(lname)) {
    d.category = 'run';
    d.waitsFor = String(pick(inp, ['task_id', 'taskId', 'bash_id', 'shell_id', 'session_id', 'cell_id', 'CommandId']) ?? '');
    d.title = lname === 'taskstop' || lname === 'killshell' ? 'Stopped background task' : 'Waited for background task';
    if (lname === 'monitor' && inp.command) d.subtitle = trunc(oneLine(String(inp.command)), 140);
    return d;
  }
  if (lname === 'schedule') {
    d.category = 'run';
    d.title = 'Scheduled a wake-up';
    d.subtitle = inp.Prompt ? trunc(oneLine(inp.Prompt), 100) : undefined;
    return d;
  }

  // ── patches ────────────────────────────────────────────────────
  const rawText = typeof inp.raw === 'string' ? inp.raw : typeof inp.input === 'string' ? inp.input : typeof inp.patch === 'string' ? inp.patch : '';
  if (lname === 'apply_patch' || (rawText && rawText.includes('*** Begin Patch') && lname !== 'exec')) {
    const ops = extractPatches(rawText).flatMap((p) => parseApplyPatch(p, cwd));
    return editDesc(d, ops.length ? ops : [], 'patch');
  }

  // ── file reads ─────────────────────────────────────────────────
  const path = pick(inp, PATH_KEYS);
  const oldS = pick(inp, OLD_KEYS);
  const newS = pick(inp, NEW_KEYS);
  const content = pick(inp, CONTENT_KEYS);
  if (/^(read|read_file|view_file|view|cat|open_file|readfile|notebookread)$/.test(lname) && path) {
    d.category = 'explore';
    const p = resolvePath(String(path), cwd);
    d.title = 'Read ' + basename(p);
    const off = pick(inp, ['offset', 'start_line', 'StartLine']);
    const lim = pick(inp, ['limit', 'end_line', 'EndLine']);
    d.subtitle = off != null || lim != null ? `${p} · lines ${off ?? 1}${lim != null ? '…' + (off != null && /end/i.test(Object.keys(inp).join()) ? lim : (Number(off) || 0) + Number(lim)) : ''}` : p;
    d.touches.push({ path: p, op: 'read' });
    return d;
  }
  if (/^(grep|glob|search|search_files|codebase_search|find|list_dir|ls|find_by_name|grep_search|list_files|file_search|toolsearch|websearch|webfetch|web_search|fetch|read_url_content)$/.test(lname)) {
    d.category = lname === 'toolsearch' ? 'system' : 'explore';
    const q = pick(inp, ['pattern', 'query', 'globPattern', 'Query', 'url', 'regex', 'SearchPath']);
    const where = pick(inp, ['path', 'targetDirectory', 'target_directory', 'DirectoryPath', 'SearchDirectory', 'glob']);
    if (/web|fetch|url/.test(lname)) d.title = /fetch|url/.test(lname) ? 'Fetched ' + trunc(String(q || 'a page'), 50) : 'Searched the web: ' + trunc(String(q || ''), 50);
    else if (/list|ls/.test(lname)) d.title = 'Listed ' + (where ? basename(String(where)) : 'files');
    else if (lname === 'toolsearch') d.title = 'Loaded tools';
    else d.title = 'Searched for ' + trunc(String(q ?? ''), 48);
    d.subtitle = where ? String(where) : undefined;
    if (where && /^(grep|search)/.test(lname)) d.touches.push({ path: resolvePath(String(where), cwd), op: 'search' });
    return d;
  }

  // ── file edits (by input shape) ────────────────────────────────
  if (path && (oldS != null || newS != null) && typeof (oldS ?? '') === 'string') {
    const p = resolvePath(String(path), cwd);
    return editDesc(d, [{ path: p, kind: 'replace', oldStr: String(oldS ?? ''), newStr: String(newS ?? ''), replaceAll: !!(inp.replace_all || inp.allow_multiple || inp.AllowMultiple) }], 'replace');
  }
  if (path && Array.isArray(inp.edits)) {
    const p = resolvePath(String(path), cwd);
    const ops: EditOp[] = inp.edits.map((e: any) => ({ path: p, kind: 'replace', oldStr: String(pick(e, OLD_KEYS) ?? ''), newStr: String(pick(e, NEW_KEYS) ?? ''), replaceAll: !!e.replace_all }));
    return editDesc(d, ops, 'replace');
  }
  if (path && typeof content === 'string' && /write|edit|create|save|str_replace|file/.test(lname)) {
    const p = resolvePath(String(path), cwd);
    return editDesc(d, [{ path: p, kind: 'write', content }], 'write');
  }
  if (path && /^(write|write_file|write_to_file|create_file|edit|edit_file|replace_file_content|multi_replace_file_content|str_replace_editor|replace)$/.test(lname)) {
    // The log kept the target but not the new text.
    const p = resolvePath(String(path), cwd);
    return editDesc(d, [{ path: p, kind: 'opaque', approx: true }], 'opaque');
  }
  if (/^(edit_file|write_file|read_file)$/.test(lname) && inp.operation) {
    d.category = /read/.test(lname) ? 'explore' : 'edit';
    d.title = /read/.test(lname) ? 'Read a file' : 'Edited a file';
    d.subtitle = 'The log does not record which file';
    return d;
  }

  // ── shell ──────────────────────────────────────────────────────
  let cmd = commandOf(inp);
  if (!cmd && lname === 'exec' && rawText) {
    // Codex JS wrapper: several exec_command / apply_patch calls in one cell.
    const cmds = extractExecCommands(rawText);
    const ops = extractPatches(rawText).flatMap((p) => parseApplyPatch(p, cwd));
    if (ops.length) {
      const e = editDesc(d, ops, 'patch');
      e.subtitle = cmds.length ? trunc(oneLine(cmds.join(' ; ')), 160) : e.subtitle;
      return e;
    }
    if (cmds.length) cmd = cmds.join('\n');
    else {
      d.title = 'Ran a script';
      d.subtitle = trunc(oneLine(rawText), 160);
      return d;
    }
  }
  if (cmd) {
    const unwrapped = unwrapShell(cmd);
    const patches = extractPatches(unwrapped.cmd);
    if (patches.length) return editDesc(d, patches.flatMap((p) => parseApplyPatch(p, unwrapped.cwd || cwd)), 'patch', trunc(oneLine(unwrapped.cmd.split('\n')[0]), 140));
    const sh = analyzeShell(cmd, cwd);
    d.shellKind = sh.kind;
    d.category = sh.kind === 'test' ? 'test' : sh.kind === 'explore' ? 'explore' : sh.kind === 'edit' && sh.edits.length ? 'edit' : 'run';
    d.title = sh.title;
    d.subtitle = trunc(oneLine(unwrapped.cmd), 220);
    d.touches = sh.touches;
    d.edits = sh.edits;
    for (const e of sh.edits) d.touches.push({ path: e.path, op: e.kind === 'delete' ? 'delete' : 'edit' });
    if (inp.description && typeof inp.description === 'string' && d.category === 'run' && /^Ran /.test(d.title)) d.title = trunc(inp.description, 70);
    if (looksTruncated(unwrapped.cmd)) d.truncated = true;
    return d;
  }
  if (lname === 'bash' && inp.operation) {
    d.title = 'Ran a command';
    d.subtitle = 'The log does not record the command';
    d.truncated = true;
    return d;
  }

  // ── anything else (MCP tools, skills…) ─────────────────────────
  d.category = /skill/.test(lname) ? 'system' : 'run';
  d.title = name.startsWith('mcp__') ? 'Called ' + name.replace(/^mcp__/, '').replace(/__/, ' › ') : 'Called ' + name;
  const s = asText(inp);
  d.subtitle = s && s !== '{}' ? trunc(oneLine(s), 160) : undefined;
  return d;
}

function editDesc(d: ToolDesc, ops: EditOp[], how: 'replace' | 'write' | 'patch' | 'opaque', subtitle?: string): ToolDesc {
  d.category = 'edit';
  d.edits = ops;
  for (const e of ops) d.touches.push({ path: e.path, op: e.kind === 'delete' ? (e.movedTo ? 'move' : 'delete') : e.create ? 'create' : 'edit' });
  const paths = ops.map((e) => e.path);
  if (!ops.length) {
    d.title = 'Applied a patch';
    d.subtitle = subtitle || 'The patch could not be read';
    return d;
  }
  const verb = ops.every((e) => e.kind === 'delete') ? 'Deleted' : ops.every((e) => e.create) ? 'Created' : how === 'write' ? 'Wrote' : 'Edited';
  d.title = `${verb} ${names(paths)}`;
  d.subtitle = subtitle || (paths.length === 1 ? paths[0] : `${new Set(paths).size} files`);
  return d;
}

/** After a call's result arrives: status, tests, background ids, and how the file looked (for Read). */
export function applyResult(ev: TraceEvent, text: string, isError: boolean, exitCode: number | null) {
  ev.output = text;
  ev.exitCode = exitCode;
  const toolErr = /^<tool_use_error>|^Error: |String to replace not found|File has not been read yet|old_string not found|No changes to make|did not match|Failed to apply patch|patch failed|InputValidationError/i.test(text.slice(0, 400));
  ev.status = isError || toolErr || (exitCode != null && exitCode !== 0) ? 'error' : 'ok';
  if (ev.category === 'edit' && ev.status === 'error' && !ev.flags.includes('failed-edit')) ev.flags.push('failed-edit');
  const bg = backgroundIdOf(text.slice(0, 1200));
  if (bg && ev.category !== 'edit' && (/background|session ID/i.test(text.slice(0, 600)) || text.length < 600)) ev.backgroundId = bg;
  if (ev.category === 'test') ev.testResult = ev.backgroundId && text.length < 600 ? null : testVerdict(text, exitCode, isError);
  if (ev.backgroundId && ev.category === 'test') ev.status = 'pending';
}

/** Parse a Read result ("   12→code" or "12\tcode") back into file text, if it is the whole file. */
export function readResultContent(text: string, input: any): string | null {
  if (!text || input?.offset || input?.start_line || input?.StartLine) return null;
  if (input?.limit && Number(input.limit) > 0) {
    // A limit that the file fits inside still gives the whole file; we can only tell by line count below.
  }
  const lines = text.split('\n');
  const out: string[] = [];
  let expect = 1;
  for (const l of lines) {
    const m = l.match(/^\s*(\d+)(?:→|\t)(.*)$/);
    if (!m) {
      if (/^<system-reminder>|^\s*$/.test(l) && out.length) break;
      if (out.length === 0 && /^\s*$/.test(l)) continue;
      if (!out.length) return null;
      break;
    }
    if (Number(m[1]) !== expect) return null;
    out.push(m[2]);
    expect++;
  }
  if (!out.length) return null;
  if (input?.limit && out.length >= Number(input.limit)) return null; // probably cut off
  if (/\[truncated|lines? (were )?omitted|… \(\d+ more/i.test(text.slice(-300))) return null;
  return out.join('\n') + '\n';
}
