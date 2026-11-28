// Load one session: read the log, ingest it (the only place a vendor format is read), analyze it, and compute what
// every view shares. Views receive this object through SessionContext and never parse anything themselves.
import { createContext, useContext } from 'react';
import { boxScore, buildStory, sessionCost, sessionSignals, sessionTitle, analyzeSession, scopeLog, type BoxScore, type Period, type PriceBook, type SessionCost, type SessionSignals, type Story } from '@atv/evidence';
import { ingest } from '@atv/ingest';
import type { InferredAnnotation, Session, WorkProfile } from '@atv/model';
import { profileAnnotations, profileInputs, stepEvents, type ProfileDigest } from '@atv/profile';
import { api } from './api.ts';

export interface ProjectRef {
  key: string; // the URL's project segment: a folder path, or "file" for an opened file
  label: string;
}

export interface Loaded {
  /** The session's numbers, shown folded under Story's "About this log". */
  box: BoxScore;
  project: ProjectRef;
  sessionKey: string; // the URL's session segment
  session: Session;
  story: Story;
  title: string; // the session's title, or its first request when the log has none
  cost: SessionCost | null;
  /** The price list cost was computed from (the bundled snapshot unless prices were updated on this machine). */
  prices: PriceBook;
  /** The log's lines after redaction, for the drawer's raw-record panel. */
  rawLines: string[];
  /** The LLM pass's annotations for this session (task tags, hypotheses, claims …). Empty until LLM-HOOK 1 is filled. */
  annotations: InferredAnnotation[];
  /** What the shell reads to decide which views this session gets (views/define.ts). */
  signals: SessionSignals;
  /** Claude's reading of the session behind the task tags, and exactly what was sent (null digest when Claude is off). */
  claude: ClaudeRead;
}

export type ClaudeRead =
  | { state: 'off'; how: string | null }
  | {
      state: 'done';
      digest: ProfileDigest;
      profile: WorkProfile;
      /** The canonical event ids behind each ATIF step, for opening the steps a finding rests on. */
      stepEvents: Map<number, string[]>;
      cached: boolean;
      usage: { input: number; output: number; cacheRead: number; cacheWrite: number } | null;
    }
  | { state: 'error'; digest: ProfileDigest; error: string };

/** The loading message while Claude is asked; the loading screen animates it. */
export const ASKING = 'Asking Claude what kind of work this was…';

export const EMPTY_BOOK: PriceBook = { fetchedAt: null, sources: [], entries: [], bundled: true };

export async function loadSession(text: string, name: string, project: ProjectRef, sessionKey: string, onStep: (m: string) => void): Promise<Loaded> {
  onStep('Reading what the agent did…');
  await tick();
  const log = ingest(text, { name, size: text.length });
  const session = analyzeSession(log, sessionKey);
  onStep('Working out the story…');
  await tick();
  const story = buildStory(session);
  const book = await api.prices().catch(() => EMPTY_BOOK);
  const cost = book.entries.length ? sessionCost(session, story, book) : null;
  const { annotations, claude } = await loadAnnotations(session, story, { onAsk: () => onStep(ASKING) }).catch((e) => ({ annotations: [], claude: { state: 'off', how: String(e?.message ?? e) } as ClaudeRead }));
  const signals = sessionSignals(session, annotations, story);
  return { project, sessionKey, session, story, title: sessionTitle(session, story), cost, prices: book, box: boxScore(session, cost, signals.projectErrors ?? undefined), rawLines: log.rawLines, annotations, signals, claude };
}

/**
 * LLM-HOOK 1: where the LLM pass's output enters the app (docs/LLM_INTEGRATION.md).
 *
 * When the server has Claude turned on (ATV_CLAUDE=1), send it a digest of the session (@atv/profile buildDigest:
 * messages, replies, plan, changed files, error first lines, the step timeline; never the raw log). Claude splits your
 * messages into requests and labels every agent step with its kind of work and the request it serves; each labelled
 * step becomes a `task` annotation (the views' task tags) and a `request` annotation. The
 * server checks the answer and caches it on disk, so reopening a session makes no call. Off, or failing, it returns no
 * annotations and the app behaves as if there were no LLM pass; the sidebar shows why in place of the task list.
 */
async function loadAnnotations(session: Session, story: Story, opts: { refresh?: boolean; onAsk?: () => void } = {}): Promise<{ annotations: InferredAnnotation[]; claude: ClaudeRead }> {
  const status = await api.profileStatus().catch(() => null);
  if (!status?.enabled) return { annotations: [], claude: { state: 'off', how: status?.how ?? null } };
  const { digest, trajectory } = profileInputs(session, story);
  opts.onAsk?.();
  try {
    const r = await api.profile(digest, { refresh: opts.refresh });
    return { annotations: profileAnnotations(r.profile, trajectory), claude: { state: 'done', digest, profile: r.profile, stepEvents: stepEvents(trajectory), cached: r.cached, usage: r.usage } };
  } catch (e) {
    const error = (e as Error).name === 'TimeoutError' ? 'Claude took too long to answer.' : (e as Error).message;
    return { annotations: [], claude: { state: 'error', digest, error } };
  }
}

/**
 * The same session limited to a period (steps `p.from`–`p.to` of the whole). The log is read again and only the period's
 * steps are analyzed, so every page that reads this sees just that stretch. Claude's answer is the whole session's: its
 * step labels carry over to the steps inside the period, and nothing new is sent.
 */
export async function loadPeriod(full: Loaded, text: string, name: string, p: Period): Promise<Loaded> {
  await tick();
  const log = scopeLog(ingest(text, { name, size: text.length }), p);
  const session = analyzeSession(log, full.sessionKey);
  session.scope = { from: p.from, to: Math.min(p.to, full.session.events.length - 1), total: full.session.events.length };
  await tick();
  const story = buildStory(session);
  const cost = full.prices.entries.length ? sessionCost(session, story, full.prices) : null;
  const signals = sessionSignals(session, full.annotations, story);
  return { ...full, session, story, cost, box: boxScore(session, cost, signals.projectErrors ?? undefined), rawLines: full.rawLines, signals };
}

/** The period the other pages are limited to, and how to change it (provided by App). */
export interface PeriodControl {
  period: Period | null;
  /** The whole session, which the period was cut from. */
  full: Loaded | null;
  busy: boolean;
  setPeriod: (p: Period | null) => void;
}

export const PeriodContext = createContext<PeriodControl>({ period: null, full: null, busy: false, setPeriod: () => {} });
export const usePeriod = () => useContext(PeriodContext);

/**
 * "Refresh insights": the same digest, but the server skips its saved answer and replaces it. Returns the loaded
 * session with the new tags and the signals rebuilt from them, so every view and the sidebar follow the new answer.
 */
export async function askClaudeAgain(l: Loaded): Promise<Loaded> {
  const { annotations, claude } = await loadAnnotations(l.session, l.story, { refresh: true }).catch((e) =>
    l.claude.state === 'off' ? { annotations: [], claude: l.claude } : { annotations: [], claude: { state: 'error', digest: l.claude.digest, error: String(e?.message ?? e) } as ClaudeRead },
  );
  return { ...l, annotations, claude, signals: sessionSignals(l.session, annotations, l.story) };
}

/** What the shell can do with Claude while a session is open (provided by App). */
export interface ClaudeControl {
  /** Claude is being asked again; the session stays on screen with its previous answer meanwhile. */
  asking: boolean;
  askAgain: () => void;
}

export const ClaudeControlContext = createContext<ClaudeControl>({ asking: false, askAgain: () => {} });
export const useClaudeControl = () => useContext(ClaudeControlContext);

const tick = () => new Promise((r) => setTimeout(r, 0));

export const SessionContext = createContext<Loaded | null>(null);

export function useSession(): Loaded {
  const c = useContext(SessionContext);
  if (!c) throw new Error('useSession outside a loaded session');
  return c;
}
