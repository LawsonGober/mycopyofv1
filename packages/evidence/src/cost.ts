// Tokens → estimated cost. Token counts are Recorded (the log has them per model call). Cost is Derived: those
// counts times a published list price. A model name that only matches a price after normalizing ("5-5" vs
// "5.5", a date or effort suffix) is labelled Inferred, and a model with no price is Unknown and not counted.
// When the harness records its own running cost (Claude Code's cost-state), that is shown next to the estimate.
import type { Session, UsageCall } from '@atv/model';
import type { Story } from './story.ts';

export interface PriceEntry {
  id: string;
  p: string; // provider in the source (anthropic, openai, azure_ai…)
  s: 'litellm' | 'openrouter';
  i: number; // $ per input token
  o: number; // $ per output token
  cr?: number; // cache read
  cw?: number; // cache write (5-minute)
  cw1h?: number; // cache write (1-hour)
  r?: number; // reasoning, when billed apart from output
  t?: { above: number; i?: number; o?: number; cr?: number; cw?: number }[]; // long-context tiers by prompt size
  w?: number; // context window
}

export interface PriceSource {
  id: string;
  name: string;
  url: string;
  home: string;
  license?: string;
  fetchedAt: string | null;
  count: number;
  error?: string;
}

export interface PriceBook {
  fetchedAt: string | null;
  sources: PriceSource[];
  entries: PriceEntry[];
  bundled: boolean; // the snapshot that ships with the app, not a local update
}

export type MatchHow = 'exact' | 'close' | 'none';

export interface ModelPrice {
  model: string; // as the log names it
  entry: PriceEntry | null;
  how: MatchHow;
  firstParty: boolean; // the model maker's own list price, not a host or reseller
  note: string;
}

export interface CallCost {
  call: UsageCall;
  prompt: number; // tokens the model read this call: fresh + cache read + cache write
  fresh: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
  total: number | null; // null when the model has no price
  costParts: Parts | null; // what each kind of token cost on this call; null when the model has no price
  cumulative: number;
  taskId?: string;
  eventId?: string; // the first event this call produced, for "show me"
  tier?: number; // long-context tier applied
}

export interface Parts {
  fresh: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

export interface SessionCost {
  calls: CallCost[];
  tokens: Parts & { reasoning: number; total: number };
  cost: Parts & { total: number };
  models: (ModelPrice & { calls: number; tokens: number; cost: number | null })[];
  byTask: { taskId: string; index: number; title: string; calls: number; tokens: number; cost: number }[];
  unpriced: number; // calls whose model has no price
  peakPrompt: number;
  window?: number;
  incomplete: string | null; // why the log's usage looks partial, if it does
  recorded?: {
    totalUSD: number;
    tokens: number;
    ours: number; // our estimate for the same calls (those logged before the harness saved its cost)
    oursTokens: number;
    tokenGap: number; // tokens the harness counted that the transcript doesn't show
    atCalls: number;
    partial: boolean; // saved before the session ended
    hidden: { model: string; costUSD: number }[]; // models it billed that never appear in the transcript
  };
}

// which company makes a model, from its name, so its own price wins over a reseller's
const MAKER: [RegExp, string[]][] = [
  [/claude|opus|sonnet|haiku|fable/, ['anthropic']],
  [/^(gpt|o\d|codex|chatgpt)/, ['openai']],
  [/gemini|gemma/, ['gemini', 'google']],
  [/grok/, ['xai', 'x-ai']],
  [/glm/, ['zai', 'z-ai']],
  [/kimi/, ['moonshot', 'moonshotai']],
  [/deepseek/, ['deepseek']],
  [/minimax/, ['minimax']],
  [/qwen/, ['dashscope', 'qwen']],
  [/mistral|codestral|devstral/, ['mistral', 'mistralai']],
];
const makerOf = (m: string) => MAKER.find(([re]) => re.test(m))?.[1] || [];

const keyOf = (id: string) => id.toLowerCase().split('/').pop()!.replace(/^(anthropic|openai|google|meta|amazon)\./, '');

/** Spellings to try, most faithful first. The first is the name with only a vendor prefix and [1m] removed. */
function variants(model: string): string[] {
  const base = model.toLowerCase().trim().replace(/\[[^\]]*\]$/, '').split('/').pop()!.replace(/^(anthropic|openai|google|stealth|tencent)[_.]/, '');
  const out = [base];
  const add = (x: string) => {
    if (x && !out.includes(x)) out.push(x);
  };
  const dots = (x: string) => x.replace(/(\d)-(\d)(?=$|-|[a-z])/g, '$1.$2');
  const dashes = (x: string) => x.replace(/(\d)\.(\d)/g, '$1-$2');
  for (const x of [...out]) {
    add(dots(x));
    add(dashes(x));
  }
  const strip = (x: string) =>
    x
      .replace(/-(20\d{6}|\d{4}-\d{2}-\d{2}|\d{4})$/, '')
      .replace(/-(preview|latest|exp)$/, '')
      .replace(/-(minimal|low|medium|high|xhigh|max|thinking|reasoning|build|fast|code)$/, '')
      .replace(/-v\d+(:\d+)?$/, '');
  for (const x of [...out]) {
    let y = x;
    for (let i = 0; i < 3; i++) {
      const z = strip(y);
      if (z === y) break;
      y = z;
      add(y);
      add(dots(y));
      add(dashes(y));
    }
  }
  return out;
}

export function indexBook(book: PriceBook): Map<string, PriceEntry[]> {
  const idx = new Map<string, PriceEntry[]>();
  for (const e of book.entries) {
    const k = keyOf(e.id);
    idx.set(k, [...(idx.get(k) || []), e]);
  }
  return idx;
}

export function matchPrice(model: string, idx: Map<string, PriceEntry[]>): ModelPrice {
  const makers = makerOf(model.toLowerCase());
  const rank = (e: PriceEntry) => (makers.includes(e.p) ? (e.s === 'litellm' ? 0 : 1) : e.s === 'openrouter' ? 3 : 2);
  const vs = variants(model);
  for (let i = 0; i < vs.length; i++) {
    const hits = idx.get(vs[i]);
    if (!hits?.length) continue;
    const best = [...hits].sort((a, b) => rank(a) - rank(b) || a.id.length - b.id.length)[0];
    const firstParty = makers.includes(best.p);
    const where = best.s === 'litellm' ? 'LiteLLM' : 'OpenRouter';
    const who = firstParty ? `${best.p} list price` : `${best.p} price (a host, not the model maker)`;
    return {
      model,
      entry: best,
      how: i === 0 ? 'exact' : 'close',
      firstParty,
      note: i === 0 ? `${who}, from ${where}` : `Closest name: ${best.id}. ${who}, from ${where}`,
    };
  }
  return { model, entry: null, how: 'none', firstParty: false, note: 'No price found for this model name' };
}

export function priceCall(u: UsageCall, e: PriceEntry): { fresh: number; cacheWrite: number; cacheRead: number; output: number; tier?: number } {
  const prompt = u.fresh + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h;
  const tier = (e.t || []).filter((t) => prompt > t.above).sort((a, b) => b.above - a.above)[0];
  const i = tier?.i ?? e.i;
  const o = tier?.o ?? e.o;
  const cr = tier?.cr ?? e.cr ?? i; // no cache price published: billed as input
  const cw = tier?.cw ?? e.cw ?? i;
  const cw1h = e.cw1h ?? cw;
  // reasoning is part of output; only a separate reasoning rate changes its price
  const reasoning = e.r != null && e.r !== o ? u.reasoning * (e.r - o) : 0;
  return { fresh: u.fresh * i, cacheWrite: u.cacheWrite5m * cw + u.cacheWrite1h * cw1h, cacheRead: u.cacheRead * cr, output: u.output * o + reasoning, tier: tier?.above };
}

export function sessionCost(s: Session, story: Story, book: PriceBook): SessionCost {
  const idx = indexBook(book);
  const prices = new Map<string, ModelPrice>();
  const priceOf = (m: string | undefined) => {
    const k = m || s.model || 'unknown';
    if (!prices.has(k)) prices.set(k, matchPrice(k, idx));
    return prices.get(k)!;
  };

  // which event (and so which request) each call belongs to: its message id, else the last event before it
  const firstByMsg = new Map<string, string>();
  for (const e of s.events) if (e.messageId && !firstByMsg.has(e.messageId)) firstByMsg.set(e.messageId, e.id);
  const timed = s.events.filter((e) => e.ts != null);
  const eventAt = (ts: number | null): string | undefined => {
    if (ts == null || !timed.length) return undefined;
    let lo = 0;
    let hi = timed.length - 1;
    while (lo < hi) {
      const m = (lo + hi + 1) >> 1;
      if (timed[m].ts! <= ts) lo = m;
      else hi = m - 1;
    }
    return timed[lo].id;
  };

  const tokens = { fresh: 0, cacheWrite: 0, cacheRead: 0, output: 0, reasoning: 0, total: 0 };
  const cost = { fresh: 0, cacheWrite: 0, cacheRead: 0, output: 0, total: 0 };
  const perModel = new Map<string, { calls: number; tokens: number; cost: number | null }>();
  const perTask = new Map<string, { calls: number; tokens: number; cost: number }>();
  const calls: CallCost[] = [];
  let unpriced = 0;
  let cumulative = 0;
  let peakPrompt = 0;
  for (const u of s.usage) {
    const mp = priceOf(u.model);
    const prompt = u.fresh + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h;
    peakPrompt = Math.max(peakPrompt, prompt);
    const t = { fresh: u.fresh, cacheWrite: u.cacheWrite5m + u.cacheWrite1h, cacheRead: u.cacheRead, output: u.output };
    tokens.fresh += t.fresh;
    tokens.cacheWrite += t.cacheWrite;
    tokens.cacheRead += t.cacheRead;
    tokens.output += t.output;
    tokens.reasoning += u.reasoning;
    const all = prompt + u.output;
    tokens.total += all;
    let total: number | null = null;
    let tier: number | undefined;
    let costParts: Parts | null = null;
    if (mp.entry) {
      const c = priceCall(u, mp.entry);
      total = c.fresh + c.cacheWrite + c.cacheRead + c.output;
      tier = c.tier;
      costParts = { fresh: c.fresh, cacheWrite: c.cacheWrite, cacheRead: c.cacheRead, output: c.output };
      cost.fresh += c.fresh;
      cost.cacheWrite += c.cacheWrite;
      cost.cacheRead += c.cacheRead;
      cost.output += c.output;
      cost.total += total;
      cumulative += total;
    } else unpriced++;
    const eventId = (u.messageId && firstByMsg.get(u.messageId)) || eventAt(u.ts);
    const taskId = eventId ? story.taskOfEvent.get(eventId) : undefined;
    calls.push({ call: u, prompt, ...t, total, costParts, cumulative, taskId, eventId, tier });
    const pm = perModel.get(mp.model) || { calls: 0, tokens: 0, cost: mp.entry ? 0 : null };
    pm.calls++;
    pm.tokens += all;
    if (pm.cost != null && total != null) pm.cost += total;
    perModel.set(mp.model, pm);
    if (taskId) {
      const pt = perTask.get(taskId) || { calls: 0, tokens: 0, cost: 0 };
      pt.calls++;
      pt.tokens += all;
      pt.cost += total ?? 0;
      perTask.set(taskId, pt);
    }
  }

  const models = [...prices.values()].filter((p) => perModel.has(p.model)).map((p) => ({ ...p, ...perModel.get(p.model)! })).sort((a, b) => b.tokens - a.tokens);
  const byTask = story.tasks.filter((t) => perTask.has(t.id)).map((t) => ({ taskId: t.id, index: t.index, title: t.title, ...perTask.get(t.id)! }));

  // a log whose calls barely produce output is missing usage (some converted traces keep only a stub)
  const outPerCall = s.usage.length ? tokens.output / s.usage.length : 0;
  const steps = s.events.filter((e) => e.category !== 'system' && e.category !== 'prompt').length;
  let incomplete: string | null = null;
  if (s.usage.length >= 20 && outPerCall < 20) incomplete = `The log records about ${Math.round(outPerCall)} output tokens per call, far below what its ${steps} steps would take. Its usage looks partial, so treat these totals as a floor.`;
  else if (s.usage.length && steps > 40 && s.usage.length < steps / 25) incomplete = `Only ${s.usage.length} model calls carry usage for ${steps} steps. Some calls are probably missing from the counts.`;

  let recorded: SessionCost['recorded'];
  if (s.recordedCost) {
    const rc = s.recordedCost;
    const rt = rc.byModel.reduce((n, m) => n + m.input + m.output + m.cacheRead + m.cacheWrite, 0);
    const upTo = calls.slice(0, rc.atCalls);
    const oursTokens = upTo.reduce((n, c) => n + c.prompt + c.output, 0);
    const seen = new Set(s.usage.map((u) => (u.model || '').replace(/\[[^\]]*\]$/, '')));
    recorded = {
      totalUSD: rc.totalUSD,
      tokens: rt,
      ours: upTo.length ? upTo[upTo.length - 1].cumulative : 0,
      oursTokens,
      tokenGap: rt - oursTokens,
      atCalls: rc.atCalls,
      partial: rc.atCalls < calls.length,
      hidden: rc.byModel.filter((m) => !seen.has(m.model.replace(/\[[^\]]*\]$/, ''))).map((m) => ({ model: m.model, costUSD: m.costUSD })),
    };
  }

  const windows = s.usage.map((u) => u.contextWindow).filter(Boolean) as number[];
  const window = windows[windows.length - 1] ?? models.find((m) => m.entry?.w)?.entry?.w;
  return { calls, tokens, cost, models, byTask, unpriced, peakPrompt, window, incomplete, recorded };
}

export function usd(x: number | null | undefined): string {
  if (x == null || !Number.isFinite(x)) return '—';
  if (x === 0) return '$0';
  if (x < 0.01) return '<$0.01';
  if (x < 100) return '$' + x.toFixed(2);
  return '$' + Math.round(x).toLocaleString();
}

export function tok(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1e6) return (n / 1000).toFixed(n < 1e4 ? 1 : 0).replace(/\.0$/, '') + 'k';
  return (n / 1e6).toFixed(n < 1e7 ? 2 : 1).replace(/\.?0+$/, '') + 'M';
}

/** $ per million tokens, the way price pages show it. */
export const perM = (x: number | undefined) => (x == null ? '—' : '$' + (x * 1e6).toFixed(x * 1e6 < 1 ? 2 : x * 1e6 < 10 ? 2 : 1).replace(/\.0+$/, ''));
