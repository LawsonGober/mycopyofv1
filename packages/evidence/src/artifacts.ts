// What each kind of artifact cost (#81): every token the session paid for, filed under the thing that caused it.
//
// A model call pays for three things, and each is shared out by what was in it:
//   • What the agent wrote on this call (output): its words, its tool calls, the code in its edits, and its hidden
//     reasoning. Codex logs reasoning tokens; Claude Code doesn't, so there reasoning is the output left over once the
//     visible blocks are counted.
//   • What arrived since its previous call (fresh input and cache writes): your prompts, tool results (file reads,
//     command output, searches, images, subagent reports …), and its own previous output, now part of the conversation.
//   • The conversation re-read from cache (cache reads): every earlier artifact still in context, until a compaction.
// Inside a call, tokens are shared by each artifact's size (characters / 4; images by pixel size). What the counted
// artifacts don't explain is the harness's own context: system prompt, tool definitions, project instructions and
// reminders. So every token lands in exactly one row, and the rows add up to the session total.
// Token counts per call are Recorded; the split between artifacts is Derived, and an estimate.
import type { Certainty, ImageRef, Session, TraceEvent } from '@atv/model';
import type { CallCost, SessionCost } from './cost.ts';

export type ArtifactKind = 'said' | 'calls' | 'code' | 'reasoning' | 'prompts' | 'reads' | 'output' | 'search' | 'images' | 'subagents' | 'tools' | 'context' | 'unplaced';
export type ArtifactGroup = 'wrote' | 'arrived' | 'harness';

export const ARTIFACT: Record<ArtifactKind, { label: string; help: string; group: ArtifactGroup }> = {
  said: { label: 'The agent’s words', help: 'Text the agent wrote to you, then carried in the conversation', group: 'wrote' },
  calls: { label: 'Tool calls', help: 'The commands, paths and patterns the agent sent to its tools', group: 'wrote' },
  code: { label: 'Code it wrote', help: 'New content in its edits and new files', group: 'wrote' },
  reasoning: { label: 'Hidden reasoning', help: 'Output the log doesn’t show as text: the model’s thinking', group: 'wrote' },
  prompts: { label: 'Your prompts', help: 'What you asked, carried in the conversation from then on', group: 'arrived' },
  reads: { label: 'Files it read', help: 'File contents returned to the agent', group: 'arrived' },
  output: { label: 'Command and test output', help: 'What builds, scripts and test runs printed', group: 'arrived' },
  search: { label: 'Searches and listings', help: 'Search results, directory listings and web searches', group: 'arrived' },
  images: { label: 'Images', help: 'Screenshots and pictures shown to the model, priced by pixel size', group: 'arrived' },
  subagents: { label: 'Subagent reports', help: 'What delegated agents handed back', group: 'arrived' },
  tools: { label: 'Other tool results', help: 'Edit confirmations, plan updates, MCP and web-fetch results', group: 'arrived' },
  context: { label: 'System prompt and harness', help: 'Instructions, tool definitions and reminders the harness adds: what the counted artifacts don’t explain', group: 'harness' },
  unplaced: { label: 'Calls not tied to a step', help: 'Model calls the log can’t place, so their tokens can’t be split', group: 'harness' },
};
export const ARTIFACT_ORDER: ArtifactKind[] = ['said', 'calls', 'code', 'reasoning', 'prompts', 'reads', 'output', 'search', 'images', 'subagents', 'tools', 'context', 'unplaced'];

/** Sizes are estimated from text length. */
export const CHARS_PER_TOKEN = 4;
const est = (chars: number) => chars / CHARS_PER_TOKEN;

export interface ArtifactSpend {
  tokens: number;
  cost: number;
}
export interface ArtifactRow {
  kind: ArtifactKind;
  wrote: ArtifactSpend; // output tokens the agent spent producing it
  arrived: ArtifactSpend; // the call it first appeared on (fresh input or cache write)
  carried: ArtifactSpend; // re-read from cache on later calls
  total: ArtifactSpend;
  share: number; // of the session's cost (or tokens, when nothing is priced)
  items: number;
  certainty: Certainty;
}
export interface ArtifactItem {
  key: string;
  eventId: string;
  kind: ArtifactKind;
  label: string;
  size: number; // estimated tokens of the artifact itself
  enterCall: number | null; // index into cost.calls of the call it first arrived on
  carriedCalls: number; // later calls that re-read it from cache
  wrote: ArtifactSpend;
  arrived: ArtifactSpend;
  carried: ArtifactSpend;
  total: ArtifactSpend;
}
export interface ArtifactCost {
  priced: boolean;
  measure: (x: ArtifactSpend) => number; // cost when priced, else tokens
  total: ArtifactSpend;
  rows: ArtifactRow[]; // non-empty rows, costliest first
  items: ArtifactItem[]; // every artifact that cost something, costliest first
  top: ArtifactItem[]; // the first few of `items`
  notes: string[]; // how the split was made, and what the log can't show
  /** Index into cost.calls of the call that produced each agent step (its words, tool calls, reasoning). */
  producedBy: Map<string, number>;
  /** Each context stream (the main agent, each subagent) and its calls, as indexes into cost.calls. */
  streams: Map<string, number[]>;
  /** What one artifact cost to read again on the calls in [fromCall, toCall) (indexes into cost.calls). */
  carriedDuring: (itemKey: string, fromCall: number, toCall: number) => ArtifactSpend;
}

/** Tokens a model is charged for one image, from its pixel size; null when the size isn't known. */
export function imageTokens(img: ImageRef, model?: string): number | null {
  if (!img.width || !img.height) return null;
  let w = img.width;
  let h = img.height;
  const m = (model || '').toLowerCase().split('/').pop()!;
  if (/^(gpt|o\d|codex|chatgpt)/.test(m)) {
    // OpenAI, high detail: fit in 2048 × 2048, shortest side to 768, then 170 per 512-px tile plus 85
    const fit = Math.min(1, 2048 / Math.max(w, h));
    w *= fit;
    h *= fit;
    const short = Math.min(1, 768 / Math.min(w, h));
    w *= short;
    h *= short;
    return 85 + 170 * Math.ceil(w / 512) * Math.ceil(h / 512);
  }
  // Anthropic (and the default): long edge at most 1568 px, about width × height / 750, at most about 1,600 tokens
  const edge = Math.min(1, 1568 / Math.max(w, h));
  return Math.min(1600, Math.round((w * edge * h * edge) / 750));
}
const UNKNOWN_IMAGE_TOKENS = 1600;

/** Characters of new file content in an edit's input (Edit, MultiEdit, Write, NotebookEdit, Codex apply_patch). */
function codeChars(e: TraceEvent): number {
  const i = e.input as any;
  if (e.category !== 'edit' || !i || typeof i !== 'object') return 0;
  let n = 0;
  for (const k of ['new_string', 'content', 'new_source', 'patch']) if (typeof i[k] === 'string') n += i[k].length;
  if (Array.isArray(i.edits)) for (const x of i.edits) if (x && typeof x.new_string === 'string') n += x.new_string.length;
  if (typeof i.raw === 'string' && /\*\*\* (Begin Patch|Update File|Add File)/.test(i.raw)) n += i.raw.length;
  return n;
}

function resultKind(e: TraceEvent): ArtifactKind {
  if (e.category === 'delegate') return 'subagents';
  if (e.tool && /^mcp__/.test(e.tool)) return 'tools';
  if (e.category === 'explore') {
    if (e.tool && /fetch/i.test(e.tool)) return 'tools';
    return e.touches.some((t) => t.op === 'read') ? 'reads' : 'search';
  }
  if (e.category === 'test' || (e.category === 'run' && e.shellKind)) return 'output'; // a shell command printed it
  return 'tools';
}

const quote = (t: string | undefined, n = 48) => {
  const s = (t || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};

interface Item {
  key: string;
  eventId: string;
  kind: ArtifactKind;
  label: string;
  size: number;
  stream: string;
  producedBy?: number; // call index (within its stream) that wrote it, for agent output
  enter?: number; // call index (within its stream) where it first arrives as input
  leave: number; // first call (within its stream) that no longer carries it: a compaction, or the end
  carriedCalls: number;
  wrote: ArtifactSpend;
  arrived: ArtifactSpend;
  carried: ArtifactSpend;
}

const zero = (): ArtifactSpend => ({ tokens: 0, cost: 0 });
const addTo = (a: ArtifactSpend, tokens: number, cost: number) => {
  a.tokens += tokens;
  a.cost += cost;
};
const sumOf = (...xs: ArtifactSpend[]): ArtifactSpend => ({ tokens: xs.reduce((n, x) => n + x.tokens, 0), cost: xs.reduce((n, x) => n + x.cost, 0) });

interface Stream {
  idx: number[]; // indexes into cost.calls, in order
  seq: number[]; // each call's position in the trace (its step), kept non-decreasing
  byMsg: Map<string, number>; // message id → call index within the stream
}

/** First call in a stream whose position is after (or, inclusive, at or after) a step's position. */
function firstCall(seqs: number[], seq: number, inclusive: boolean): number | undefined {
  let lo = 0;
  let hi = seqs.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (inclusive ? seqs[m] >= seq : seqs[m] > seq) hi = m;
    else lo = m + 1;
  }
  return lo < seqs.length ? lo : undefined;
}

export function costByArtifact(s: Session, cost: SessionCost): ArtifactCost {
  const priced = cost.calls.some((c) => c.total != null && c.total > 0);
  const measure = (x: ArtifactSpend) => (priced ? x.cost : x.tokens);
  const rows = new Map<ArtifactKind, ArtifactRow>(ARTIFACT_ORDER.map((k) => [k, { kind: k, wrote: zero(), arrived: zero(), carried: zero(), total: zero(), share: 0, items: 0, certainty: 'Derived' as Certainty }]));
  const row = (k: ArtifactKind) => rows.get(k)!;
  let derivedReasoning = 0;
  let recordedReasoning = 0;
  let unknownImages = 0;
  let resent = 0; // tokens of earlier context sent again uncached (the cache had expired)
  // a log that counts reasoning on some calls counts it on all of them (a 0 means none)
  const countsReasoning = cost.calls.some((c) => (c.call.reasoning || 0) > 0);

  // ── calls, by context stream: the main agent and each subagent keep their own conversation ──
  const streamOf = (c: CallCost) => (c.eventId ? s.byId.get(c.eventId)?.agentId : undefined) ?? (c.call.sidechain ? 'sidechain' : 'main');
  const streams = new Map<string, Stream>();
  cost.calls.forEach((c, i) => {
    const key = streamOf(c);
    let st = streams.get(key);
    if (!st) streams.set(key, (st = { idx: [], seq: [], byMsg: new Map() }));
    const prev = st.seq.length ? st.seq[st.seq.length - 1] : -1;
    st.idx.push(i);
    st.seq.push(Math.max(c.eventId ? (s.byId.get(c.eventId)?.seq ?? prev) : prev, prev));
    if (c.call.messageId) st.byMsg.set(c.call.messageId, st.idx.length - 1);
  });
  const imageSize = (img: ImageRef, model?: string) => {
    const t = imageTokens(img, model);
    if (t == null) unknownImages++;
    return t ?? UNKNOWN_IMAGE_TOKENS;
  };

  // ── artifacts: what each step put into the conversation ──
  const items: Item[] = [];
  const producedBy = new Map<string, number>();
  const cuts = new Map<string, number[]>(); // per stream: call indexes where a compaction starts a fresh context
  for (const e of s.events) {
    const st = streams.get(e.agentId);
    if (!st) continue; // a stream with no model calls cost nothing
    const modelAt = (k: number | undefined) => cost.calls[st.idx[Math.min(k ?? 0, st.idx.length - 1)]]?.call.model;
    const mk = (kind: ArtifactKind, size: number, label: string, at: { producedBy?: number; enter?: number }) => {
      if (size > 0) items.push({ key: `${e.id}:${kind}:${items.length}`, eventId: e.id, kind, label, size, stream: e.agentId, leave: Infinity, carriedCalls: 0, wrote: zero(), arrived: zero(), carried: zero(), ...at });
    };
    // the call that produced an agent step: by message id, else the first call at or after it (Codex logs its
    // token count after the response it covers)
    const produced = () => {
      const k = e.messageId && st.byMsg.has(e.messageId) ? st.byMsg.get(e.messageId) : firstCall(st.seq, e.seq, true);
      if (k != null) producedBy.set(e.id, st.idx[k]);
      return k;
    };

    if (e.category === 'system') {
      if (/^Context compacted/.test(e.title)) {
        const k = firstCall(st.seq, e.seq, false);
        if (k != null) cuts.set(e.agentId, [...(cuts.get(e.agentId) || []), k]);
      }
    } else if (e.category === 'prompt') {
      const enter = firstCall(st.seq, e.seq, false);
      mk('prompts', est((e.text || '').length), `You asked “${quote(e.text)}”`, { enter });
      for (const img of e.images ?? []) mk('images', imageSize(img, modelAt(enter)), 'Image in your prompt', { enter });
    } else if (e.category === 'message') {
      const p = produced();
      mk('said', est((e.text || '').length), `Said “${quote(e.text)}”`, { producedBy: p, enter: p != null ? p + 1 : undefined });
    } else if (e.category === 'thinking') {
      mk('reasoning', est((e.text || '').length), 'Reasoning', { producedBy: produced() }); // output only; not carried
    } else {
      // a tool call: what the agent sent, then what came back on its next call
      const p = produced();
      const enter = p != null ? p + 1 : firstCall(st.seq, e.seq, false);
      const code = codeChars(e);
      const args = e.input === undefined ? 0 : JSON.stringify(e.input).length;
      mk('code', est(code), e.title, { producedBy: p, enter });
      mk('calls', est(Math.max(0, args - code)), e.title, { producedBy: p, enter });
      mk(resultKind(e), est((e.output || '').replace(/\[image\]/g, '').length), e.title, { enter });
      for (const img of e.images ?? []) mk('images', imageSize(img, modelAt(enter)), `${e.title} (image)`, { enter });
    }
  }

  // ── share out each stream's calls ──
  const rates = new Map<string, { tok: Float64Array; cost: Float64Array }>();
  for (const [key, st] of streams) {
    const n = st.idx.length;
    const mine = items.filter((it) => it.stream === key);
    const streamCuts = (cuts.get(key) || []).sort((a, b) => a - b);
    const byProducer = new Map<number, Item[]>();
    const byEnter = new Map<number, Item[]>();
    const inCtx = new Float64Array(n + 1); // difference array: an item is re-read from enter + 1 until leave
    for (const it of mine) {
      if (it.producedBy != null) (byProducer.get(it.producedBy) ?? byProducer.set(it.producedBy, []).get(it.producedBy)!).push(it);
      if (it.enter == null || it.enter >= n || it.kind === 'reasoning') continue;
      it.leave = streamCuts.find((c) => c > it.enter!) ?? n;
      (byEnter.get(it.enter) ?? byEnter.set(it.enter, []).get(it.enter)!).push(it);
      if (it.enter + 1 < it.leave) {
        inCtx[it.enter + 1] += it.size;
        inCtx[it.leave] -= it.size;
      }
    }
    // per-unit-of-size rates for cache reads, as prefix sums: an item's carried cost is two lookups
    const tokRate = new Float64Array(n + 1);
    const costRate = new Float64Array(n + 1);
    rates.set(key, { tok: tokRate, cost: costRate });
    let W = 0; // size of everything in context at this call
    for (let k = 0; k < n; k++) {
      const i = st.idx[k];
      const c = cost.calls[i];
      const parts = c.costParts ?? { fresh: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
      W += inCtx[k];
      tokRate[k + 1] = tokRate[k];
      costRate[k + 1] = costRate[k];
      if (!c.eventId) {
        // a call the log can't place: its tokens go to one row, unsplit
        addTo(row('unplaced').arrived, c.fresh + c.cacheWrite, parts.fresh + parts.cacheWrite);
        addTo(row('unplaced').carried, c.cacheRead, parts.cacheRead);
        addTo(row('unplaced').wrote, c.output, parts.output);
        continue;
      }
      const give = (it: Item, part: 'wrote' | 'arrived', tokens: number, perToken: number) => {
        addTo(it[part], tokens, tokens * perToken);
        addTo(row(it.kind)[part], tokens, tokens * perToken);
      };

      // 1. output: what this call wrote
      const wrote = byProducer.get(k) || [];
      const visible = wrote.filter((it) => it.kind !== 'reasoning');
      const vis = visible.reduce((x, it) => x + it.size, 0);
      const perOut = c.output ? parts.output / c.output : 0;
      if (countsReasoning) {
        // the log counts reasoning, so the rest of the output is shared by the visible blocks; output with no block
        // to match is most likely text the adapter folded into an identical message on another call
        const counted = Math.min(c.call.reasoning || 0, c.output);
        addTo(row('reasoning').wrote, counted, counted * perOut);
        recordedReasoning += counted;
        const rest = c.output - counted;
        if (vis > 0) for (const it of visible) give(it, 'wrote', (rest * it.size) / vis, perOut);
        else addTo(row('said').wrote, rest, rest * perOut);
      } else {
        const think = wrote.reduce((x, it) => x + (it.kind === 'reasoning' ? it.size : 0), 0);
        const scale = vis + think > c.output ? c.output / (vis + think) : 1;
        for (const it of visible) give(it, 'wrote', it.size * scale, perOut);
        const rest = c.output - vis * scale; // visible thinking text plus what the log doesn't show
        if (rest > 0) {
          addTo(row('reasoning').wrote, rest, rest * perOut);
          derivedReasoning += rest;
        }
      }

      // 2. new input: what arrived since the previous call takes its share of the uncached input first
      const newIn = c.fresh + c.cacheWrite;
      const perIn = newIn ? (parts.fresh + parts.cacheWrite) / newIn : 0;
      const arriving = byEnter.get(k) || [];
      const wIn = arriving.reduce((x, it) => x + it.size, 0);
      const dIn = Math.max(wIn, newIn) || 1;
      for (const it of arriving) give(it, 'arrived', (newIn * it.size) / dIn, perIn);

      // 3. the rest of the input is earlier context read again: from cache, or sent again in full when the cache had
      //    expired. Everything still in context shares it by size; what's left is the harness's own context.
      const again = Math.max(0, newIn - wIn); // uncached, beyond what was new
      const pool = again + c.cacheRead;
      const poolCost = again * perIn + parts.cacheRead;
      const dCtx = Math.max(W, pool) || 1;
      tokRate[k + 1] += pool / dCtx;
      costRate[k + 1] += poolCost / dCtx;
      if (pool > W) {
        // the harness's share of each part: first-time instructions count as arrived, re-reads as carried
        const f = (pool - W) / pool;
        addTo(row('context').arrived, again * f, again * perIn * f);
        addTo(row('context').carried, c.cacheRead * f, parts.cacheRead * f);
      }
      // A cache miss: this call read far less from cache than the last one sent, so the conversation went again
      // uncached. Uncached input on a call that still read its cache is harness reminders or a size estimate that ran
      // short, not an expired cache, so the note below doesn't claim it.
      const prevPrompt = k > 0 ? cost.calls[st.idx[k - 1]].prompt : 0;
      if (W > 0 && k > 0 && c.cacheRead < prevPrompt * 0.5) resent += Math.min(again, (again * W) / dCtx);
    }
    for (const it of mine) {
      if (it.enter == null || it.enter >= n || it.kind === 'reasoning' || it.enter + 1 >= it.leave) continue;
      const t = it.size * (tokRate[it.leave] - tokRate[it.enter + 1]);
      const cc = it.size * (costRate[it.leave] - costRate[it.enter + 1]);
      addTo(it.carried, t, cc);
      addTo(row(it.kind).carried, t, cc);
      it.carriedCalls = it.leave - it.enter - 1;
    }
  }

  // ── totals, shares, certainty ──
  const total = zero();
  for (const it of items) row(it.kind).items++;
  for (const r of rows.values()) {
    r.total = sumOf(r.wrote, r.arrived, r.carried);
    addTo(total, r.total.tokens, r.total.cost);
  }
  const whole = measure(total) || 1;
  for (const r of rows.values()) r.share = measure(r.total) / whole;
  // reasoning counted in the log is Recorded as tokens; shown in dollars it is list price, so Derived like any cost
  row('reasoning').certainty = recordedReasoning > 0 && derivedReasoning === 0 && !priced ? 'Recorded' : 'Derived';
  row('unplaced').certainty = 'Unknown';

  const callIndex = new Map<string, number[]>([...streams].map(([k, st]) => [k, st.idx]));
  const pub: ArtifactItem[] = items
    .filter((it) => it.kind !== 'reasoning')
    .map((it) => ({
      key: it.key,
      eventId: it.eventId,
      kind: it.kind,
      label: it.label,
      size: it.size,
      enterCall: it.enter != null ? (callIndex.get(it.stream)?.[it.enter] ?? null) : null,
      carriedCalls: it.carriedCalls,
      wrote: it.wrote,
      arrived: it.arrived,
      carried: it.carried,
      total: sumOf(it.wrote, it.arrived, it.carried),
    }))
    .filter((it) => it.total.tokens > 0)
    .sort((a, b) => measure(b.total) - measure(a.total));

  const notes: string[] = [`Each call’s tokens are Recorded. Sharing them between artifacts is an estimate: text at about ${CHARS_PER_TOKEN} characters per token, images by their pixel size.`];
  if (derivedReasoning > 0) notes.push('This log doesn’t count reasoning tokens, so hidden reasoning is the output left after the visible text, tool calls and code: an estimate.');
  if (recordedReasoning > 0) notes.push(`Reasoning tokens are counted in the log (Recorded)${priced ? '; their cost is list price, so the row is Derived' : ''}.`);
  if (unknownImages) notes.push(`${unknownImages} image${unknownImages === 1 ? '’s size isn’t' : 's’ sizes aren’t'} in the log; each is counted at the most an image costs, about ${UNKNOWN_IMAGE_TOKENS.toLocaleString('en-US')} tokens.`);
  if (resent >= 1000) notes.push(`About ${Math.round(resent).toLocaleString('en-US')} tokens of earlier conversation were sent again uncached on calls that missed the cache (it had expired); they count as context read again, at the uncached price.`);
  if (row('unplaced').total.tokens > 0) notes.push('Some calls can’t be tied to a step, so their tokens aren’t split.');
  notes.push('“System prompt and harness” is what the counted artifacts don’t explain: instructions, tool definitions, project files and reminders the harness sends, which the log doesn’t show.');

  const out = [...rows.values()].filter((r) => r.total.tokens > 0).sort((a, b) => measure(b.total) - measure(a.total));
  const byKey = new Map(items.map((it) => [it.key, it]));
  const lowerBound = (xs: number[], v: number) => {
    let lo = 0;
    let hi = xs.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (xs[m] < v) lo = m + 1;
      else hi = m;
    }
    return lo;
  };
  const carriedDuring = (itemKey: string, fromCall: number, toCall: number): ArtifactSpend => {
    const it = byKey.get(itemKey);
    const st = it && streams.get(it.stream);
    const r = it && rates.get(it.stream);
    if (!it || !st || !r || it.enter == null) return zero();
    const a = Math.max(lowerBound(st.idx, fromCall), it.enter + 1);
    const b = Math.min(lowerBound(st.idx, toCall), it.leave, st.idx.length);
    if (b <= a) return zero();
    return { tokens: it.size * (r.tok[b] - r.tok[a]), cost: it.size * (r.cost[b] - r.cost[a]) };
  };
  const streamCalls = new Map([...streams].map(([k, st]) => [k, st.idx]));
  return { priced, measure, total, rows: out, items: pub, top: pub.slice(0, 8), notes, producedBy, streams: streamCalls, carriedDuring };
}
