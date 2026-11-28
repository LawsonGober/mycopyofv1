// The local server's API. Every call stays on this machine.
import type { JudgeItem, KnowledgeFileNow, PriceBook, SessionKnowledge, TestJudgment } from '@atv/evidence';
import type { WorkProfile } from '@atv/model';
import type { ProfileDigest } from '@atv/profile';

export interface LogRef {
  source: string;
  id: string;
  name: string;
  size: number;
  mtime: number;
  when: number;
  harness?: string;
  title?: string;
  cwd: string;
  via?: 'inside' | 'parent';
}

export interface ProjectInfo {
  key: string;
  label: string;
  kind: 'folder' | 'benchmark';
  root: string | null;
  display: string | null; // root with the home directory shown as ~
  exists: boolean;
  git: boolean;
  sessions: LogRef[];
  last: number;
}

export interface ProfileStatus {
  enabled: boolean;
  model: string;
  promptVersion: number;
  digestVersion: number;
  keyInEnv: boolean; // whether an API key is set (never the key itself)
  how: string | null;
}

async function getJSON<T>(url: string): Promise<T> {
  const r = await fetch(url);
  if (!r.ok) throw new Error((await r.text().catch(() => '')) || `Request failed (${r.status})`);
  return r.json();
}

export const api = {
  projects: () => getJSON<{ projects: ProjectInfo[] }>('api/projects'),
  project: (root: string) => getJSON<{ root: string; display: string; exists: boolean; git: boolean; sessions: LogRef[] }>(`api/project?root=${encodeURIComponent(root)}`),
  prices: () => getJSON<PriceBook & { refreshAllowed?: boolean }>('api/prices'),
  /** Which project files import each changed file (a text scan on this machine; Derived). */
  dependents: (root: string, files: string[]) => getJSON<{ scanned: number; dependents: Record<string, string[]> }>(`api/dependents?root=${encodeURIComponent(root)}&files=${encodeURIComponent(files.join(','))}`),
  /**
   * The project's CLAUDE.md, AGENTS.md and memory files on this machine, and what each of its sessions loaded, read or
   * wrote of them. `config` names the Claude config dir the open session loaded its memory from (~/.claude-…).
   */
  knowledge: (root: string, config?: string | null) =>
    getJSON<{ root: string; disk: boolean; files: KnowledgeFileNow[]; sessions: SessionKnowledge[]; claude: boolean }>(`api/knowledge?root=${encodeURIComponent(root)}${config ? `&config=${encodeURIComponent(config)}` : ''}`),
  /**
   * Ask Claude about sessions of the project it hasn't read (one classifier call each, cached on disk like opening the
   * session would). Sends only each session's digest. Returns the one-sentence summaries it wrote.
   */
  summarize: async (root: string, keys: string[]) => {
    const r = await fetch('api/knowledge/summarize', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ root, keys }), signal: AbortSignal.timeout(300_000) });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(out.error || `Request failed (${r.status})`);
    return out as { summaries: Record<string, string>; errors: Record<string, string> };
  },
  /** The project's text files (paths relative to the folder), when the folder is on this machine. */
  tree: (root: string) => getJSON<{ files: { rel: string; size: number; mtime: number }[] }>(`api/tree?root=${encodeURIComponent(root)}`),
  /** Whether the server will ask Claude (off unless it was started with ATV_CLAUDE=1). */
  profileStatus: () => getJSON<ProfileStatus>('api/profile/status'),
  /**
   * Ask Claude what kind of work the session was. Sends only the digest; the server caches answers on disk.
   * `refresh` skips the saved answer and asks again (the "Refresh insights" button); the new answer replaces it.
   */
  profile: async (digest: ProfileDigest, opts: { refresh?: boolean } = {}) => {
    // a slow answer must not hold the session hostage: after 45 s the load goes on without task tags
    const body = JSON.stringify(opts.refresh ? { digest, refresh: true } : { digest });
    const r = await fetch('api/profile', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(45_000) });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(out.error || `Request failed (${r.status})`);
    return out as { profile: WorkProfile; cached: boolean; usage: { input: number; output: number; cacheRead: number; cacheWrite: number } | null };
  },
  /**
   * Ask Claude whether each changed expected value follows a spec change or was fitted to the code. Sends only the
   * items (short facts from the log); the server caches answers on disk. `refresh` asks again.
   */
  judgeTests: async (items: JudgeItem[], opts: { refresh?: boolean } = {}) => {
    const body = JSON.stringify(opts.refresh ? { items, refresh: true } : { items });
    const r = await fetch('api/judge-tests', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(60_000) });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(out.error || `Request failed (${r.status})`);
    return out as { judgments: TestJudgment[]; model: string; cached: boolean; usage: { input: number; output: number; cacheRead: number } | null };
  },
  log: async (ref: { source: string; id: string }) => {
    const r = await fetch(`api/log?source=${encodeURIComponent(ref.source)}&id=${encodeURIComponent(ref.id)}`);
    if (!r.ok) throw new Error(`Couldn’t read the log (${r.status})`);
    return r.text();
  },
};

/** "source:id" ↔ a session ref, as it appears in the URL. */
export const sessionKey = (ref: { source: string; id: string }) => `${ref.source}:${ref.id}`;
export function splitSessionKey(k: string): { source: string; id: string } | null {
  const i = k.indexOf(':');
  return i > 0 ? { source: k.slice(0, i), id: k.slice(i + 1) } : null;
}
