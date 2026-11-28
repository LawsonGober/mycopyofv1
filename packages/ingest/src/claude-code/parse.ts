// Claude Code session logs (~/.claude/projects/<project>/<session>.jsonl), and logs converted to that format.
import type { EditOp, TraceEvent, UnifiedHunk, UsageCall } from '@atv/model';
import { atRecord, cleanPrompt, harnessNote, makeEvent, newHealth, unknownRecord, type ParsedLog } from '../events.ts';
import { imagesIn } from '../images.ts';
import { claudeInstructions } from '../knowledge.ts';
import { applyResult, describeTool, readResultContent, type ToolCtx } from '../tools.ts';
import { asText, canonPath, resolvePath, trunc, tsOf, withoutImageMarks } from '../util.ts';

const KNOWN = new Set(['user', 'assistant', 'system', 'summary', 'custom-title', 'ai-title', 'mode', 'attachment', 'file-history-snapshot', 'last-prompt', 'queue-operation', 'atis-latch', 'pr-link', 'cost-state', 'progress', 'tag',
  // newer Claude Code (2.1.3xx): read below
  'agent-name', 'api-request', 'permission-mode',
  // bookkeeping with nothing for the trace: request payloads stored by hash, account ids, tool lists, file-backup
  // deltas, and data-flow records (empty in every log seen so far)
  'api-request-blob', 'api-request-shape', 'session-owner', 'tools-used', 'file-history-delta', 'data-flow-records', 'data-flow-incomplete']);

export function parseClaude(records: { line: number; rec: any }[]): ParsedLog {
  const health = newHealth();
  const out: ParsedLog = { agent: 'claude-code', events: [], health, seen: new Map() };
  const ev = out.events;
  const calls = new Map<string, TraceEvent>();
  const seenUuid = new Set<string>();
  // the same API message is split over several records, each repeating its usage: keep one per message id
  const usage = new Map<string, UsageCall>();
  const ctx: ToolCtx = { tasks: new Map(), taskSeq: 0 };
  let titleSet = false;
  // where each API call came from (main thread, SDK, a built-in agent), by api-request id; assistant records point to
  // it with requestRef
  const sources = new Map<string, string>();
  let permissionMode: string | undefined;

  for (const { line, rec: r } of records) {
    health.records++;
    // subagent transcripts (and older inline sidechains) belong to a child agent of the main one
    if (r.isSidechain) atRecord(line, r.agentId ? String(r.agentId) : 'sidechain', 'main');
    else atRecord(line);
    if (r.uuid) {
      if (seenUuid.has(r.uuid)) continue; // resumed sessions repeat history
      seenUuid.add(r.uuid);
    }
    const type = r.type;
    if (!KNOWN.has(type)) unknownRecord(health, type, line);
    // every record carries the shell's working directory at that moment, and a `cd` persists between Bash calls,
    // so relative paths resolve against the record's cwd, not the session's first one
    if (r.cwd) {
      const c = canonPath(r.cwd);
      if (!out.cwd) out.cwd = c;
      ctx.cwd = c;
    }
    if (r.sessionId && !out.sessionId) out.sessionId = r.sessionId;
    const ts = tsOf(r.timestamp);

    // what the harness loaded into the agent's context: CLAUDE.md files and the memory index (newer Claude Code). A
    // resumed session records it again; the first one is what the work started from.
    if (type === 'attachment' && r.attachment?.type === 'instructions') {
      if (!out.loadedContext) out.loadedContext = claudeInstructions(r.attachment.files, line);
      continue;
    }
    if (type === 'cost-state') {
      const mu = r.modelUsage || {};
      out.recordedCost = {
        totalUSD: Number(r.totalCostUSD) || 0,
        byModel: Object.entries(mu).map(([model, u]: [string, any]) => ({ model, costUSD: Number(u.costUSD) || 0, input: u.inputTokens || 0, output: u.outputTokens || 0, thinking: u.thinkingTokens || 0, cacheRead: u.cacheReadInputTokens || 0, cacheWrite: u.cacheCreationInputTokens || 0 })),
        apiMs: r.totalAPIDuration,
        toolMs: r.totalToolDuration,
        unknownModelCost: !!r.hasUnknownModelCost,
        atCalls: usage.size, // saved part-way: compare it with the calls before this point
        ts,
      };
      continue;
    }
    if (type === 'custom-title' || type === 'agent-name' || type === 'ai-title' || type === 'summary') {
      const t = r.customTitle || r.agentName || r.aiTitle || r.summary;
      if (t && !titleSet) {
        out.title = t;
        titleSet = type === 'custom-title' || type === 'agent-name'; // named by a person, not generated
      }
      continue;
    }
    if (type === 'api-request') {
      if (r.id && r.querySource) sources.set(String(r.id), String(r.querySource));
      continue;
    }
    if (type === 'permission-mode') {
      // written again on every resume: a step only when the mode changes
      const m = r.permissionMode ? String(r.permissionMode) : undefined;
      if (m && m !== permissionMode) ev.push(makeEvent({ category: 'system', title: `Permission mode: ${m}`, ts }));
      permissionMode = m ?? permissionMode;
      continue;
    }
    if (type === 'system') {
      if (r.subtype === 'compact_boundary') ev.push(makeEvent({ category: 'system', title: 'Context compacted', ts }));
      else if (r.subtype === 'api_error' || r.level === 'error') ev.push(makeEvent({ category: 'system', title: 'API error', text: asText(r.content || r.error), ts, status: 'error' }));
      continue;
    }
    if (type !== 'user' && type !== 'assistant') continue;
    const msg = r.message || {};
    const side = !!r.isSidechain;

    if (type === 'assistant') {
      if (msg.model && msg.model !== '<synthetic>') out.model = out.model || msg.model;
      const u = msg.usage;
      if (u && msg.model !== '<synthetic>') {
        const key = msg.id || r.uuid;
        const cc = u.cache_creation || {};
        const w1h = cc.ephemeral_1h_input_tokens || 0;
        const call: UsageCall = {
          id: 'u:' + key,
          ts,
          model: msg.model,
          messageId: msg.id,
          fresh: u.input_tokens || 0,
          cacheRead: u.cache_read_input_tokens || 0,
          cacheWrite1h: w1h,
          cacheWrite5m: cc.ephemeral_5m_input_tokens ?? Math.max(0, (u.cache_creation_input_tokens || 0) - w1h),
          output: u.output_tokens || 0,
          reasoning: u.output_tokens_details?.thinking_tokens || 0,
          sidechain: side,
        };
        const source = r.requestRef ? sources.get(String(r.requestRef)) : undefined;
        if (source) call.source = source;
        const prev = usage.get(key);
        if (!prev || call.output >= prev.output) usage.set(key, prev ? { ...call, ts: prev.ts } : call);
      }
      const blocks = Array.isArray(msg.content) ? msg.content : [{ type: 'text', text: asText(msg.content) }];
      for (const b of blocks) {
        if (!b || typeof b !== 'object') continue;
        if (b.type === 'thinking' || b.type === 'redacted_thinking') {
          const text = String(b.thinking || '').trim();
          if (!text) {
            health.encryptedReasoning++;
            continue;
          }
          ev.push(makeEvent({ category: 'thinking', title: 'Reasoning', text, ts, messageId: msg.id, sidechain: side }));
        } else if (b.type === 'text') {
          const text = String(b.text || '').trim();
          if (!text || text === '(no content)') continue;
          ev.push(makeEvent({ category: 'message', title: 'Said', text, ts, messageId: msg.id, sidechain: side }));
        } else if (b.type === 'tool_use' || b.type === 'server_tool_use') {
          const d = describeTool(b.name, b.input, ctx);
          const e = makeEvent({ id: b.id, category: d.category, title: d.title, subtitle: d.subtitle, purpose: d.purpose, tool: b.name, input: b.input, ts, touches: d.touches, edits: d.edits, messageId: msg.id, sidechain: side, status: 'pending', waitsFor: d.waitsFor || undefined });
          if (d.plan || d.planUpdate) (e as any).plan = d.plan ?? d.planUpdate;
          if (d.truncated) e.flags.push('approx');
          if (d.shellKind) e.shellKind = d.shellKind;
          if (b.input && typeof b.input === 'object' && !Object.keys(b.input).length && b.name) e.flags.push('approx');
          calls.set(b.id, e);
          ev.push(e);
        }
      }
      continue;
    }

    // user record: a prompt, harness note, or tool results
    const content = msg.content;
    if (typeof content === 'string' || (Array.isArray(content) && !content.some((b: any) => b && b.type === 'tool_result'))) {
      const text = typeof content === 'string' ? content : asText(content);
      if (!text.trim()) continue;
      const note = harnessNote(text);
      if (r.isMeta || note) {
        if (note && !note.drop) ev.push(makeEvent({ category: 'system', title: note.title, text, ts }));
        continue;
      }
      const p = cleanPrompt(text);
      if (!p) continue;
      const pasted = imagesIn(content);
      const pe = makeEvent({ category: 'prompt', title: 'You asked', text: pasted.length ? withoutImageMarks(p, pasted.length) : p, ts, sidechain: side });
      if (pasted.length) pe.images = pasted;
      ev.push(pe);
      continue;
    }
    if (!Array.isArray(content)) continue;
    let first = true;
    for (const b of content) {
      if (!b || b.type !== 'tool_result') continue;
      const call = calls.get(b.tool_use_id);
      if (!call) {
        health.orphanResults++;
        continue;
      }
      const text = asText(b.content);
      if (/…$/.test(text) && text.length < 2000) health.truncatedOutputs++;
      const tur = first && r.toolUseResult && typeof r.toolUseResult === 'object' ? r.toolUseResult : null;
      first = false;
      const exit = tur && typeof tur.exitCode === 'number' ? tur.exitCode : null;
      applyResult(call, text, !!b.is_error || (tur && tur.interrupted === true), exit);
      // images cost tokens by pixel size; Claude Code logs the size it sent the model (toolUseResult.file.dimensions)
      const dims = tur && tur.type === 'image' && tur.file?.dimensions ? [{ width: tur.file.dimensions.displayWidth ?? tur.file.dimensions.originalWidth, height: tur.file.dimensions.displayHeight ?? tur.file.dimensions.originalHeight }] : [];
      const imgs = imagesIn(b.content, dims);
      if (imgs.length) call.images = [...(call.images || []), ...imgs];
      if (call.raw && call.raw.line !== line) call.raw.resultLine = line;
      call.ts = call.ts ?? ts;
      if (tur) enrichFromToolUseResult(call, tur, out, ctx.cwd);
      if (call.tool && /^(read|read_file|view_file|view)$/i.test(call.tool) && call.status === 'ok' && call.touches[0]) {
        const c = readResultContent(text, call.input);
        if (c != null) addSeen(out, call.id, call.touches[0].path, c);
      }
    }
  }
  for (const c of calls.values()) if (c.status === 'pending' && !c.backgroundId) health.missingResults++;
  out.usage = [...usage.values()];
  atRecord(0);
  return out;
}

function addSeen(out: ParsedLog, id: string, path: string, content: string) {
  const arr = out.seen.get(id) || [];
  arr.push({ path, content });
  out.seen.set(id, arr);
}

/** Native Claude Code logs carry real diffs: structuredPatch for Write/Edit, bashEditDiff for shell changes. */
function enrichFromToolUseResult(call: TraceEvent, tur: any, out: ParsedLog, cwd?: string) {
  if (typeof tur.originalFile === 'string' && call.edits[0]) {
    call.edits[0].baseline = tur.originalFile;
    addSeen(out, call.id, call.edits[0].path, tur.originalFile);
  }
  if (tur.type === 'create' && call.edits[0]) call.edits[0].create = true;
  if (tur.file && typeof tur.file.content === 'string' && tur.file.filePath && call.category === 'explore') {
    const full = tur.file.numLines == null || tur.file.totalLines == null || tur.file.numLines >= tur.file.totalLines;
    if (full && (!tur.file.startLine || tur.file.startLine === 1)) addSeen(out, call.id, resolvePath(tur.file.filePath, cwd), tur.file.content.endsWith('\n') ? tur.file.content : tur.file.content + '\n');
  }
  const bed = tur.bashEditDiff;
  if (bed && Array.isArray(bed.files)) {
    const ops: EditOp[] = [];
    for (const f of bed.files) {
      if (!f || !f.filePath) continue;
      const path = resolvePath(f.filePath, cwd);
      if (f.deleted) ops.push({ path, kind: 'delete' });
      else ops.push({ path, kind: 'hunks', hunks: (f.hunks || []).map((h: any): UnifiedHunk => ({ oldStart: h.oldStart ?? null, newStart: h.newStart ?? null, lines: h.lines || [] })), create: !!f.created });
    }
    // git checkout / pull, builds and installs change files as a side effect; scripts the agent wrote are real edits
    if (call.shellKind && ['vcs', 'build', 'install', 'bench'].includes(call.shellKind)) for (const o of ops) o.sideEffect = true;
    const extra = (bed.changedFiles || []).filter((p: string) => !ops.some((o) => o.path === p));
    for (const p of extra) ops.push({ path: resolvePath(p, cwd), kind: 'opaque', approx: true, sideEffect: true });
    if (ops.length) {
      // Shell commands that change files: keep their own category (a git checkout is still a git command), but record the change.
      call.edits = mergeOps(call.edits, ops);
      for (const o of ops) if (!call.touches.some((t) => t.path === o.path && t.op !== 'read')) call.touches.push({ path: o.path, op: o.kind === 'delete' ? 'delete' : 'edit' });
      if (call.category === 'explore' || call.category === 'run') {
        call.category = 'edit';
        if (/^Ran |^Read |^Listed|^Searched/.test(call.title) || !call.title) call.title = `Changed ${ops.length} file${ops.length > 1 ? 's' : ''} via shell`;
      }
      if (bed.moreFiles) call.subtitle = (call.subtitle || '') + ` (+${bed.moreFiles} more files)`;
    }
  }
  if (tur.gitOperation && tur.gitOperation.push) call.title = 'Pushed ' + trunc(String(tur.gitOperation.push.branch || ''), 50);
}

function mergeOps(a: EditOp[], b: EditOp[]): EditOp[] {
  const byPath = new Map(a.map((o) => [o.path, o]));
  for (const o of b) byPath.set(o.path, o); // recorded diffs beat our reconstruction
  return [...byPath.values()];
}
