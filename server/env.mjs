// Local settings and secrets from app/.env, so an API key lives in one git-ignored file instead of your shell.
// Uses Node's own parser (util.parseEnv): no dependency. A variable already set in the environment wins over the
// file, so `ATV_CLAUDE=0 npm run dev` still turns Claude off for one run. Only names are ever logged, never values.
import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';

export const ENV_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '.env');

/** Load `file` into `env` without overwriting what is already set. Returns the names it set. */
export function loadDotEnv(file = ENV_FILE, env = process.env) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return []; // no .env: nothing to do
  }
  const set = [];
  for (const [k, v] of Object.entries(parseEnv(text))) {
    if (env[k] !== undefined && env[k] !== '') continue;
    env[k] = v;
    set.push(k);
  }
  return set;
}
