// Work profile: ask Claude what kind of software-engineering work a session was.
//   GET  /api/profile/status   whether it's on, and with which model
//   POST /api/profile          { digest } → { profile, cached, usage }
//
// Off by default: the app makes no network calls unless it is started with ATV_CLAUDE=1. Having ANTHROPIC_API_KEY in
// your shell is not enough, because many developers keep one there for other tools. Only the digest built by
// @atv/profile is sent (requests, replies, file names, error first lines, a condensed timeline), never the raw log,
// and the browser shows the developer exactly what was sent.
//
// Answers are cached on disk by a hash of the prompt version, the model and the digest, so reopening a session costs
// nothing. Settings:
// Put these in app/.env (git-ignored; copy app/.env.example) or the shell:
//   ATV_CLAUDE=1                 turn it on
//   ATV_CLAUDE_MODEL=…           default claude-haiku-5-5 (CLAUDE.md: cheap models for labeling)
//   ATV_CACHE_DIR=…              default ~/.cache/agent-trace-viz
// Credentials come from the Anthropic SDK's usual sources (ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, or an
// `ant auth login` profile).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { DIGEST_VERSION, OUTPUT_SCHEMA, PROMPT_VERSION, SYSTEM_PROMPT, parseProfile, userMessage } from '@atv/profile';
import { isLocal, json } from './guard.mjs';

export const DEFAULT_MODEL = 'claude-haiku-5-5';
const MAX_BODY = 512 * 1024; // a digest is ~25 KB; anything far bigger is not one

export function profileSettings(env = process.env) {
  const root = env.ATV_CACHE_DIR || path.join(os.homedir(), '.cache', 'agent-trace-viz');
  return { enabled: env.ATV_CLAUDE === '1', model: env.ATV_CLAUDE_MODEL || DEFAULT_MODEL, cacheDir: path.join(root, 'profiles') };
}

export class ProfileError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

let sharedClient = null;
/** The SDK client. It retries 408/409/429/5xx and connection errors itself (maxRetries), with backoff. */
export function defaultClient() {
  sharedClient ??= new Anthropic({ maxRetries: 3, timeout: 90_000 });
  return sharedClient;
}

export function cacheKey(model, digest) {
  return crypto.createHash('sha256').update(JSON.stringify({ promptVersion: PROMPT_VERSION, model, digest })).digest('hex');
}

/**
 * Classify one digest. `client` is injectable so tests run without a network or a key.
 * `refresh: true` ignores a saved answer and asks again (the "Ask Claude again" button); the new answer overwrites it.
 * Returns { profile, cached, usage }; throws ProfileError with an HTTP status the route passes on.
 */
export async function classifyDigest(digest, { model = DEFAULT_MODEL, cacheDir, client = defaultClient(), now = () => new Date(), refresh = false } = {}) {
  const key = cacheKey(model, digest);
  const file = cacheDir ? path.join(cacheDir, `${key}.json`) : null;
  // refresh: the developer asked Claude again, so skip the saved answer; the new one replaces it below
  if (file && !refresh && fs.existsSync(file)) {
    try {
      const hit = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { profile: { ...hit.profile, source: { ...hit.profile.source, cached: true } }, cached: true, usage: hit.usage ?? null };
    } catch {
      // a corrupt cache entry is a miss
    }
  }

  let response;
  try {
    response = await client.messages.create({
      model,
      max_tokens: 16000, // a label for every run of steps; long sessions need room
      // The system prompt is identical for every session, so it is cached across calls (prefix ≥ 512 tokens).
      system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: userMessage(digest) }],
      // Classification needs little thought: low effort. Structured outputs guarantee the answer parses.
      output_config: { effort: 'low', format: { type: 'json_schema', schema: OUTPUT_SCHEMA } },
    });
  } catch (e) {
    throw toProfileError(e);
  }

  if (response.stop_reason === 'refusal') throw new ProfileError(422, 'Claude declined to classify this session.');
  if (response.stop_reason === 'max_tokens') throw new ProfileError(502, 'Claude’s answer was cut off before it finished.');
  const text = response.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('');
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ProfileError(502, 'Claude’s answer was not valid JSON.');
  }
  let profile;
  try {
    profile = parseProfile(raw, digest, { kind: 'claude', model: response.model || model, promptVersion: PROMPT_VERSION, at: now().toISOString() });
  } catch (e) {
    throw new ProfileError(502, `Claude’s answer didn’t pass the checks: ${e.message}`);
  }
  const usage = response.usage
    ? { input: response.usage.input_tokens, output: response.usage.output_tokens, cacheRead: response.usage.cache_read_input_tokens ?? 0, cacheWrite: response.usage.cache_creation_input_tokens ?? 0 }
    : null;
  if (file) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ profile, usage, model, promptVersion: PROMPT_VERSION }));
    } catch {
      // caching is a convenience; a read-only home folder must not break classification
    }
  }
  return { profile, cached: false, usage };
}

/** Typed SDK errors, most specific first, mapped to what the developer can do about them. */
export function toProfileError(e) {
  if (e instanceof Anthropic.AuthenticationError) return new ProfileError(401, 'Claude rejected the credentials. Check ANTHROPIC_API_KEY (or run `ant auth login`).');
  if (e instanceof Anthropic.PermissionDeniedError) return new ProfileError(403, `This key can’t use that model: ${e.message}`);
  if (e instanceof Anthropic.NotFoundError) return new ProfileError(404, `Model not found. Check ATV_CLAUDE_MODEL: ${e.message}`);
  if (e instanceof Anthropic.RateLimitError) return new ProfileError(429, 'Claude is rate-limiting requests. Try again in a minute.');
  if (e instanceof Anthropic.BadRequestError) return new ProfileError(400, `Claude rejected the request: ${e.message}`);
  if (e instanceof Anthropic.APIConnectionError) return new ProfileError(502, 'Couldn’t reach the Claude API from this machine.');
  if (e instanceof Anthropic.APIError) return new ProfileError(e.status && e.status >= 500 ? 502 : e.status || 502, `The Claude API returned an error: ${e.message}`);
  if (/credentials|api key|apiKey|authToken/i.test(String(e?.message))) return new ProfileError(401, 'No Claude credentials found. Set ANTHROPIC_API_KEY (or run `ant auth login`) and restart.');
  return new ProfileError(500, String(e?.message || e));
}

/** A digest from our own browser, not anything else: version, the arrays and objects the prompt reads. */
function checkDigest(d) {
  if (!d || typeof d !== 'object') return 'No digest.';
  if (d.version !== DIGEST_VERSION) return `This page sent digest version ${d.version}; the server expects ${DIGEST_VERSION}. Reload the page.`;
  if (!Array.isArray(d.requests) || !Array.isArray(d.timeline) || !d.facts || typeof d.facts !== 'object' || !d.agent) return 'The digest is missing parts.';
  return null;
}

export function readBody(req) {
  if (typeof req.body === 'string') return Promise.resolve(req.body); // tests, and hosts that pre-read bodies
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new ProfileError(413, 'The digest is too large.'));
        req.destroy?.();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function profileMiddleware(req, res, next, env = process.env, deps = {}) {
  const url = new URL(req.url || '/', 'http://localhost');
  if (url.pathname !== '/api/profile' && url.pathname !== '/api/profile/status') return next();
  if (!isLocal(req)) {
    res.statusCode = 403;
    res.end('Forbidden');
    return;
  }
  const settings = profileSettings(env);
  if (url.pathname === '/api/profile/status') {
    const keyInEnv = !!(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN);
    const how = !settings.enabled
      ? 'Set ATV_CLAUDE=1 in app/.env (or the shell) and restart to ask Claude.'
      : keyInEnv
        ? null
        : 'No ANTHROPIC_API_KEY found. Add it to app/.env and restart (an `ant auth login` profile also works).';
    return json(res, { enabled: settings.enabled, model: settings.model, promptVersion: PROMPT_VERSION, digestVersion: DIGEST_VERSION, keyInEnv, how });
  }
  if (req.method !== 'POST') return json(res, { error: 'Use POST.' }, 405);
  if (!settings.enabled) return json(res, { error: 'Asking Claude is off. Start the app with ATV_CLAUDE=1 to turn it on.' }, 403);
  readBody(req)
    .then((body) => {
      let parsed;
      try {
        parsed = JSON.parse(body);
      } catch {
        throw new ProfileError(400, 'The request body is not JSON.');
      }
      const bad = checkDigest(parsed?.digest);
      if (bad) throw new ProfileError(400, bad);
      return classifyDigest(parsed.digest, { model: settings.model, cacheDir: settings.cacheDir, refresh: parsed.refresh === true, ...(deps.client ? { client: deps.client } : {}) });
    })
    .then((out) => json(res, out))
    .catch((e) => json(res, { error: e.message }, e instanceof ProfileError ? e.status : 500));
}
