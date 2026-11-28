// Codex rollouts (~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl).
// Envelope {timestamp, type: session_meta | turn_context | response_item | event_msg, payload}.
// Older rollouts put response items at the top level; both are accepted.
import type { EditOp, ImageRef, TraceEvent } from '@atv/model';
import { atRecord, cleanPrompt, cursor, harnessNote, makeEvent, newHealth, unknownRecord, type ParsedLog } from '../events.ts';
import { imagesIn } from '../images.ts';
import { codexInstructions } from '../knowledge.ts';
import { applyResult, describeTool, type ToolCtx } from '../tools.ts';
import { asText, canonPath, resolvePath, tsOf, withoutImageMarks } from '../util.ts';

const RESPONSE = new Set(['message', 'reasoning', 'function_call', 'function_call_output', 'custom_tool_call', 'custom_tool_call_output', 'local_shell_call', 'web_search_call']);

function parseArgs(a: unknown): any {
  if (a && typeof a === 'object') return a;
  try {
    return JSON.parse(String(a));
  } catch {
    return { raw: a };
  }
}

function outputOf(o: unknown): { text: string; exit: number | null; running: string | null } {
  let text = asText(o);
  let exit: number | null = null;
  const running = text.slice(0, 400).match(/Process running with session ID\s*(\d+)/i)?.[1] ?? null;
  if (typeof o === 'string' && o.startsWith('{')) {
    try {
      const j = JSON.parse(o);
      if (j && typeof j === 'object') {
        if (j.metadata && j.metadata.exit_code != null) exit = j.metadata.exit_code;
        if (j.output != null) text = String(j.output);
      }
    } catch {}
  }
  const m = text.match(/Process exited with code (-?\d+)|Exit code:?\s*(-?\d+)/i);
  if (exit == null && m) exit = Number(m[1] ?? m[2]);
  const body = text.match(/\nOutput:\n([\s\S]*)$/);
  if (body && /^Chunk ID:|^Wall time:|^Process/.test(text)) text = body[1];
  return { text, exit, running };
}

function changesFromMap(changes: any, cwd?: string): EditOp[] {
  const out: EditOp[] = [];
  const entries: [string, any][] = Array.isArray(changes) ? changes.map((c: any) => [c.path || c.file, c]) : Object.entries(changes || {});
  for (const [p, c] of entries) {
    if (!p || !c) continue;
    const path = resolvePath(p, cwd);
    const kind = String((c.kind && (c.kind.type || c.kind)) || c.type || (c.add ? 'add' : c.delete ? 'delete' : c.update ? 'update' : ''));
    const body = c.add || c.update || c.delete || c;
    const content = body.content != null ? body.content : c.content;
    if (/add|create/i.test(kind) && typeof content === 'string') out.push({ path, kind: 'write', content, create: true });
    else if (/delete|remove/i.test(kind)) out.push({ path, kind: 'delete' });
    else {
      const diff: string | undefined = body.unified_diff || body.diff || c.unified_diff;
      if (diff) out.push({ path, kind: 'hunks', hunks: parseUnified(diff), movedTo: c.move_path ? resolvePath(c.move_path, cwd) : undefined });
    }
  }
  return out;
}

export function parseUnified(diff: string) {
  const hunks: { oldStart: number | null; newStart: number | null; lines: string[] }[] = [];
  let h: (typeof hunks)[number] | null = null;
  for (const l of diff.split('\n')) {
    const m = l.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (m) {
      h = { oldStart: +m[1], newStart: +m[2], lines: [] };
      hunks.push(h);
    } else if (h && /^[ +-]/.test(l) && !/^(\+\+\+|---) /.test(l)) h.lines.push(l);
  }
  return hunks;
}

export function parseCodex(records: { line: number; rec: any }[]): ParsedLog {
  const usageCalls: import('@atv/model').UsageCall[] = [];
  let usageTotals: any = null;
  let currentModel: string | undefined;
  const health = newHealth();
  const out: ParsedLog = { agent: 'codex', events: [], health, seen: new Map() };
  const ev = out.events;
  const calls = new Map<string, TraceEvent>();
  const ctx: ToolCtx = { tasks: new Map(), taskSeq: 0 };
  const promptTexts = new Set<string>();
  const sayTexts = new Set<string>();
  let n = 0;

  const promptByText = new Map<string, TraceEvent>();
  const prompt = (text: string, ts: number | null, images: ImageRef[] = []) => {
    // the AGENTS.md files Codex loaded arrive as a user turn; keep them as what the agent started with, not a prompt
    const agents = codexInstructions(text.trim(), cursor.line);
    if (agents) {
      if (!out.loadedContext) out.loadedContext = [agents];
      else if (!out.loadedContext.some((c) => c.hash === agents.hash)) out.loadedContext.push(agents);
      return;
    }
    const note = harnessNote(text);
    const p = cleanPrompt(text);
    // The same prompt arrives as a response_item and an event_msg; keep the first, but take images from either.
    const seen = p ? promptByText.get(p) : undefined;
    if (seen && images.length && !seen.images?.length) seen.images = images;
    if (!p || /^# AGENTS\.md|^<user_instructions>|^<environment_context>/.test(p) || promptTexts.has(p)) return;
    promptTexts.add(p);
    if (note) {
      if (!note.drop) ev.push(makeEvent({ category: 'system', title: note.title, text: p, ts }));
      return;
    }
    const pe = makeEvent({ category: 'prompt', title: 'You asked', text: images.length ? withoutImageMarks(p, images.length) : p, ts });
    if (images.length) pe.images = images;
    promptByText.set(p, pe);
    ev.push(pe);
  };
  const say = (text: string, ts: number | null) => {
    const t = text.trim();
    if (!t || sayTexts.has(t)) return;
    sayTexts.add(t);
    ev.push(makeEvent({ category: 'message', title: 'Said', text: t, ts }));
  };

  for (const { line, rec: r } of records) {
    health.records++;
    atRecord(line);
    const wrapped = r.payload && typeof r.payload === 'object';
    const p = wrapped ? r.payload : r;
    const type = wrapped ? r.type : RESPONSE.has(r.type) ? 'response_item' : r.type;
    const ts = tsOf(r.timestamp || p.timestamp);

    if (type === 'session_meta') {
      out.sessionId = p.id || p.session_id;
      out.cwd = canonPath(p.cwd) || out.cwd;
      ctx.cwd = out.cwd;
      out.harness = p.originator;
      if (p.model) out.model = currentModel = p.model;
      continue;
    }
    if (type === 'turn_context') {
      if (p.model) out.model = out.model || p.model;
      if (p.model) currentModel = p.model;
      if (p.cwd && !out.cwd) ctx.cwd = out.cwd = canonPath(p.cwd);
      continue;
    }
    if (!wrapped && r.id && r.instructions !== undefined && !r.type) continue; // legacy header
    if (type === 'compacted') {
      ev.push(makeEvent({ category: 'system', title: 'Context compacted', ts }));
      continue;
    }

    if (type === 'response_item') {
      switch (p.type) {
        case 'message': {
          const text = asText(p.content);
          if (p.role === 'user') prompt(text, ts, imagesIn(p.content));
          else if (p.role === 'assistant') say(text, ts);
          break;
        }
        case 'reasoning': {
          const text = asText(p.summary).trim() || asText(p.content).trim();
          if (text) ev.push(makeEvent({ category: 'thinking', title: 'Reasoning', text, ts }));
          else if (p.encrypted_content) health.encryptedReasoning++;
          break;
        }
        case 'function_call':
        case 'custom_tool_call':
        case 'local_shell_call': {
          const name = p.name || (p.type === 'local_shell_call' ? 'shell' : 'tool');
          const id = p.call_id || p.id || 'call' + n++;
          const args = p.type === 'custom_tool_call' ? (name === 'apply_patch' ? { raw: p.input } : { raw: p.input }) : p.type === 'local_shell_call' ? p.action || {} : parseArgs(p.arguments);
          const d = describeTool(name, args, ctx);
          const e = makeEvent({ id, category: d.category, title: d.title, subtitle: d.subtitle, purpose: d.purpose, tool: name, input: args, ts, touches: d.touches, edits: d.edits, status: 'pending', waitsFor: d.waitsFor || undefined });
          if (d.plan || d.planUpdate) (e as any).plan = d.plan ?? d.planUpdate;
          if (d.truncated) e.flags.push('approx');
          if (d.shellKind) e.shellKind = d.shellKind;
          calls.set(id, e);
          ev.push(e);
          break;
        }
        case 'function_call_output':
        case 'custom_tool_call_output': {
          const call = calls.get(p.call_id);
          if (!call) {
            health.orphanResults++;
            break;
          }
          const o = outputOf(p.output);
          applyResult(call, o.text, false, o.exit);
          const imgs = imagesIn(p.output); // e.g. view_image returns { type: 'input_image', image_url: 'data:…' }
          if (imgs.length) call.images = [...(call.images || []), ...imgs];
          if (call.raw && call.raw.line !== line) call.raw.resultLine = line;
          if (o.running && o.exit == null) {
            // still running: later write_stdin polls carry the rest of the output
            call.backgroundId = o.running;
            call.testResult = null;
            if (call.category === 'test') call.status = 'pending';
          }
          break;
        }
        case 'web_search_call': {
          const q = (p.action && (p.action.query || p.action.url)) || '';
          ev.push(makeEvent({ category: 'explore', title: 'Searched the web: ' + String(q).slice(0, 60), ts, status: 'ok' }));
          break;
        }
      }
      continue;
    }

    if (type === 'event_msg') {
      switch (p.type) {
        case 'user_message':
          prompt(String(p.message || ''), ts, imagesIn(p.images));
          break;
        case 'agent_message':
          say(String(p.message || ''), ts);
          break;
        case 'item_completed': {
          const it = p.item || {};
          if (it.type === 'UserMessage') prompt(asText(it.content), ts);
          else if (it.type === 'AgentMessage') say(asText(it.content), ts);
          else if (it.type === 'CommandExecution') {
            const call = calls.get(it.id);
            const text = it.aggregated_output != null ? String(it.aggregated_output) : String(it.stdout || '') + (it.stderr ? '\n' + it.stderr : '');
            if (call) {
              if (call.status === 'pending' || call.status === 'none') applyResult(call, text, it.status === 'failed', it.exit_code ?? null);
            } else if (it.source !== 'unified_exec_startup') {
              const cmd = Array.isArray(it.command) ? it.command.join(' ') : String(it.command || '');
              const d = describeTool('exec_command', { cmd, workdir: it.cwd ? resolvePath(it.cwd) : undefined }, ctx);
              const e = makeEvent({ id: it.id || 'exec' + n++, category: d.category, title: d.title, subtitle: d.subtitle, purpose: d.purpose, tool: 'exec_command', input: { cmd }, ts, touches: d.touches, edits: d.edits });
              applyResult(e, text, it.status === 'failed', it.exit_code ?? null);
              ev.push(e);
            }
          } else if (/FileChange|Patch/i.test(it.type || '') && it.changes) {
            const ops = changesFromMap(it.changes, out.cwd);
            const call = calls.get(it.id);
            if (call) {
              // The recorded change map has whole-file content for adds; prefer it over the patch text.
              for (const o of ops) {
                const i = call.edits.findIndex((x) => x.path === o.path);
                if (i >= 0 && (o.kind === 'write' || !call.edits[i].hunks?.length)) call.edits[i] = { ...call.edits[i], ...o };
                else if (i < 0) call.edits.push(o);
              }
              if (it.status === 'failed') call.status = 'error';
            }
          }
          break;
        }
        case 'exec_command_end': {
          const call = calls.get(p.call_id);
          const text = p.aggregated_output != null ? String(p.aggregated_output) : String(p.stdout || '') + (p.stderr ? '\n' + p.stderr : '');
          if (call && call.status === 'pending') applyResult(call, text, false, p.exit_code ?? null);
          break;
        }
        case 'patch_apply_end': {
          const call = calls.get(p.call_id);
          if (call && p.success === false) {
            call.status = 'error';
            call.flags.push('failed-edit');
          }
          break;
        }
        case 'thread_name_updated':
        case 'thread_renamed':
          if (p.name || p.thread_name) out.title = p.name || p.thread_name;
          break;
        case 'task_complete':
        case 'task_started':
        case 'token_count': {
          const info = p.info;
          if (p.rate_limits) {
            const rl = p.rate_limits;
            const lim = (name: string, x: any) => (x && x.used_percent != null ? [{ name, usedPercent: x.used_percent, windowMinutes: x.window_minutes, resetsAt: x.resets_at ? x.resets_at * 1000 : undefined }] : []);
            out.plan = { plan: rl.plan_type || undefined, limits: [...lim('primary', rl.primary), ...lim('secondary', rl.secondary)] };
          }
          const tot = info?.total_token_usage;
          if (!tot) break;
          // running totals: each increase is one model call's worth of tokens
          const prev = usageTotals;
          if (prev && (tot.total_tokens ?? 0) <= (prev.total_tokens ?? 0)) break;
          const d = (k: string) => Math.max(0, (tot[k] || 0) - ((prev && prev[k]) || 0));
          const cached = d('cached_input_tokens');
          const written = d('cache_write_input_tokens');
          usageCalls.push({ id: 'u' + usageCalls.length, ts, model: currentModel, fresh: Math.max(0, d('input_tokens') - cached - written), cacheRead: cached, cacheWrite5m: written, cacheWrite1h: 0, output: d('output_tokens'), reasoning: d('reasoning_output_tokens'), contextWindow: info.model_context_window || undefined });
          usageTotals = tot;
          break;
        }
        default:
          break;
      }
      continue;
    }
    unknownRecord(health, type, line);
  }
  for (const c of calls.values()) if (c.status === 'pending' && !c.backgroundId) health.missingResults++;
  out.usage = usageCalls;
  atRecord(0);
  return out;
}
