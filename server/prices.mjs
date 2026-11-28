// Model prices, so token counts can become an estimated cost.
//
// Two public sources, read without an account or key:
//   • LiteLLM's model_prices_and_context_window.json (MIT): first-party list prices for Anthropic, OpenAI,
//     Google and others, plus cache and long-context rates. A filtered snapshot ships with the app
//     (server/prices-snapshot.json) so cost works offline.
//   • OpenRouter's /api/v1/models: prices for models the snapshot doesn't cover (GLM, Kimi, MiniMax…).
//     Only fetched when someone presses "Update prices"; the result is cached in .cache/ and never committed.
// Nothing about the logs is sent anywhere: both requests are plain GETs of public price lists.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SNAPSHOT = path.join(here, 'prices-snapshot.json');
const CACHE = path.join(here, '..', '.cache', 'prices.json');

export const SOURCES = {
  litellm: { name: 'LiteLLM model prices', url: 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json', home: 'https://github.com/BerriAI/litellm', license: 'MIT' },
  openrouter: { name: 'OpenRouter models API', url: 'https://openrouter.ai/api/v1/models', home: 'https://openrouter.ai/models' },
};

// Providers that publish their own list prices. Anything else in LiteLLM is a host or reseller.
const FIRST_PARTY = new Set(['anthropic', 'openai', 'gemini', 'xai', 'mistral', 'deepseek', 'moonshot', 'zai', 'minimax', 'dashscope', 'cohere']);
// Hosts worth keeping as a fallback for open models the first parties don't list in LiteLLM.
const HOSTS = new Set(['azure_ai', 'fireworks_ai', 'together_ai', 'deepinfra']);
const REGIONAL = /^(us|eu|apac|au|jp|global|us-gov)[./]|\/(us|eu|apac|au|jp)\/|^bedrock|^vertex_ai\//;

const num = (x) => (x == null || x === '' ? undefined : Number(x));
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && !(Array.isArray(v) && !v.length)));

/** LiteLLM → compact entries. Prices stay in dollars per token. */
export function fromLiteLLM(json, { snapshot = false } = {}) {
  const out = [];
  for (const [id, v] of Object.entries(json)) {
    if (!v || typeof v !== 'object' || id === 'sample_spec') continue;
    if (v.mode !== 'chat' && v.mode !== 'responses') continue;
    if (v.input_cost_per_token == null || v.output_cost_per_token == null) continue;
    const prov = v.litellm_provider || '';
    if (snapshot && !(FIRST_PARTY.has(prov) || HOSTS.has(prov))) continue;
    if (snapshot && REGIONAL.test(id)) continue;
    // long-context tiers: input_cost_per_token_above_272k_tokens and friends (not the batch/flex/priority variants)
    const tiers = new Map();
    for (const [k, val] of Object.entries(v)) {
      const m = k.match(/^(input_cost_per_token|output_cost_per_token|cache_read_input_token_cost|cache_creation_input_token_cost)_above_(\d+)k_tokens$/);
      if (!m) continue;
      const at = Number(m[2]) * 1000;
      const t = tiers.get(at) || { above: at };
      t[{ input_cost_per_token: 'i', output_cost_per_token: 'o', cache_read_input_token_cost: 'cr', cache_creation_input_token_cost: 'cw' }[m[1]]] = val;
      tiers.set(at, t);
    }
    out.push(
      clean({
        id,
        p: prov,
        s: 'litellm',
        i: v.input_cost_per_token,
        o: v.output_cost_per_token,
        cr: num(v.cache_read_input_token_cost),
        cw: num(v.cache_creation_input_token_cost),
        cw1h: num(v.cache_creation_input_token_cost_above_1hr),
        r: num(v.output_cost_per_reasoning_token),
        t: [...tiers.values()],
        w: num(v.max_input_tokens),
      }),
    );
  }
  return out;
}

/** OpenRouter → compact entries. Its ids are vendor/model; variants (:free, :batch) are skipped. */
export function fromOpenRouter(json) {
  const out = [];
  for (const m of json.data || []) {
    if (!m.id || m.id.includes(':') || !m.pricing) continue;
    const pr = m.pricing;
    const i = num(pr.prompt);
    const o = num(pr.completion);
    if (i == null || o == null || i < 0 || o < 0) continue;
    out.push(
      clean({
        id: m.id,
        p: m.id.split('/')[0],
        s: 'openrouter',
        i,
        o,
        cr: num(pr.input_cache_read),
        cw: num(pr.input_cache_write),
        cw1h: num(pr.input_cache_write_1h),
        r: num(pr.internal_reasoning) || undefined,
        t: (pr.overrides || []).filter((x) => x.min_prompt_tokens).map((x) => clean({ above: x.min_prompt_tokens, i: num(x.prompt), o: num(x.completion), cr: num(x.input_cache_read) })),
        w: num(m.context_length),
      }),
    );
  }
  return out;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** The freshest prices on this machine: the last update if there was one, else the bundled snapshot. */
export function loadPrices() {
  const cached = readJson(CACHE);
  if (cached?.entries?.length) return { ...cached, bundled: false };
  const snap = readJson(SNAPSHOT);
  if (snap?.entries?.length) return { ...snap, bundled: true };
  return { fetchedAt: null, sources: [], entries: [], bundled: true };
}

async function getJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
  return r.json();
}

/** Fetch both sources now, keep whatever succeeded, and cache it locally. */
export async function refreshPrices() {
  const now = new Date().toISOString();
  const [ll, or] = await Promise.allSettled([getJson(SOURCES.litellm.url), getJson(SOURCES.openrouter.url)]);
  const prev = loadPrices();
  const sources = [];
  let entries = [];
  if (ll.status === 'fulfilled') {
    const e = fromLiteLLM(ll.value);
    entries.push(...e);
    sources.push({ id: 'litellm', ...SOURCES.litellm, fetchedAt: now, count: e.length });
  } else {
    const kept = prev.entries.filter((x) => x.s === 'litellm');
    entries.push(...kept);
    const old = prev.sources.find((x) => x.id === 'litellm');
    sources.push({ id: 'litellm', ...SOURCES.litellm, fetchedAt: old?.fetchedAt ?? prev.fetchedAt, count: kept.length, error: String(ll.reason?.message || ll.reason) });
  }
  if (or.status === 'fulfilled') {
    const e = fromOpenRouter(or.value);
    entries.push(...e);
    sources.push({ id: 'openrouter', ...SOURCES.openrouter, fetchedAt: now, count: e.length });
  } else {
    const kept = prev.entries.filter((x) => x.s === 'openrouter');
    entries.push(...kept);
    sources.push({ id: 'openrouter', ...SOURCES.openrouter, fetchedAt: prev.sources.find((x) => x.id === 'openrouter')?.fetchedAt ?? null, count: kept.length, error: String(or.reason?.message || or.reason) });
  }
  if (!sources.some((x) => !x.error)) throw new Error(`Couldn’t reach either price source: ${sources.map((x) => x.error).join('; ')}`);
  const book = { fetchedAt: now, sources, entries };
  fs.mkdirSync(path.dirname(CACHE), { recursive: true });
  fs.writeFileSync(CACHE, JSON.stringify(book));
  return { ...book, bundled: false };
}
