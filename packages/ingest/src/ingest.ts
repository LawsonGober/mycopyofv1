// Text of a session log → normalized events. The only entry point the rest of the app uses to read a vendor
// format: detect the format, redact home directories, run the adapter, then normalize order, timestamps and
// background tasks the same way for every agent.
import { claudeCode } from './claude-code/index.ts';
import { codex } from './codex/index.ts';
import type { Adapter } from './adapter.ts';
import { newHealth, resetEventIds, type ParsedLog } from './events.ts';
import { redactHome } from './redact.ts';
import { testVerdict } from './shell.ts';
import { decodeEntities, parseJsonl } from './util.ts';
import type { TraceEvent } from '@atv/model';

export const ADAPTERS: Adapter[] = [claudeCode, codex];

export interface SourceInfo {
  name: string; // file name, shown in raw references
  size: number;
  origin?: string;
  harness?: string;
  title?: string;
}

export interface IngestOptions {
  /** Replace home-directory paths with ~ before parsing. On by default. */
  redact?: boolean;
}

export interface IngestedLog extends ParsedLog {
  adapter: { id: string; version: number };
  source: SourceInfo;
  /** The log's lines after redaction, so a raw-record panel can show exactly what was parsed. */
  rawLines: string[];
}

export function detectFormat(records: { line: number; rec: any }[]): Adapter | null {
  const head = records.slice(0, 400);
  let best: Adapter | null = null;
  let bestScore = 0;
  for (const a of ADAPTERS) {
    const s = a.score(head);
    if (s > bestScore) {
      best = a;
      bestScore = s;
    }
  }
  return best;
}

export function ingest(textIn: string, src: SourceInfo, opts: IngestOptions = {}): IngestedLog {
  const red = opts.redact === false ? { text: textIn, count: 0 } : redactHome(textIn);
  const text = red.text;
  resetEventIds(); // ids depend only on the log, so a period read again matches the whole session's ids
  const { records, bad, lines } = parseJsonl(text);
  const adapter = detectFormat(records);
  let parsed: ParsedLog;
  if (adapter) parsed = adapter.parse(records);
  else {
    parsed = { agent: 'unknown', events: [], health: newHealth(), seen: new Map() };
    parsed.health.notes.push(records.length ? 'This does not look like a Claude Code or Codex session log.' : 'No readable records.');
  }
  const health = parsed.health;
  health.lines = lines;
  health.bad = bad;
  health.redactions = red.count;
  // health.notes is shown to the developer, so it holds only what changes how to read the log. Routine facts (paths
  // redacted, reasoning blocks empty) stay as counts: health.redactions, health.encryptedReasoning.
  const events = parsed.events;

  // Order and timestamps: keep file order (it is causal); fill missing times from the previous event.
  let lastTs: number | null = null;
  events.forEach((e, i) => {
    e.seq = i;
    if (e.raw) e.raw.file = src.name;
    // your messages can arrive HTML-escaped inside a harness's markup ("There&#39;s"); show them as typed
    if (e.category === 'prompt' && e.text) e.text = decodeEntities(e.text);
    if (e.ts == null) e.ts = lastTs;
    else lastTs = e.ts;
  });
  linkBackground(events);
  const cut = events.filter((e) => e.flags.includes('approx') && (e.category === 'run' || e.category === 'test' || e.category === 'edit')).length;
  if (cut) health.notes.push(`${cut} command${cut > 1 ? 's were' : ' was'} cut short in the log (for example a heredoc with no body), so any files ${cut > 1 ? 'they' : 'it'} wrote cannot be reconstructed.`);
  if (!events.some((e) => e.category === 'prompt') && adapter) {
    const re = /(^|\/)(PROMPT|TASK|GOAL|SPEC|INSTRUCTIONS)[\w.-]*\.(txt|md)$/i;
    const taskFile = events.find((e) => e.touches.some((t) => re.test(t.path)));
    health.notes.push(taskFile ? `No prompt was recorded. The agent read ${taskFile.touches.find((t) => re.test(t.path))!.path.split('/').pop()} early on, which likely holds the task.` : 'No prompt was recorded in this log.');
  }

  return { ...parsed, adapter: adapter ? { id: adapter.id, version: adapter.version } : { id: 'none', version: 0 }, source: src, rawLines: text.split('\n') };
}

/** Background shells: the result shows up later, in a wait/TaskOutput call. Give that call the origin's meaning. */
function linkBackground(events: TraceEvent[]) {
  const origins = new Map<string, TraceEvent>();
  for (const e of events) {
    if (e.backgroundId) origins.set(e.backgroundId, e);
    if (!e.waitsFor) continue;
    const origin = origins.get(e.waitsFor);
    if (!origin) continue;
    e.title = (e.title.startsWith('Stopped') ? 'Stopped ' : 'Output of ') + origin.title.replace(/^Ran /, '');
    e.subtitle = origin.subtitle;
    if (origin.category === 'test' && origin.testResult) {
      // the origin already carries the final result (Codex records it on the command itself); don't count it twice
      if (origin.status === 'pending') origin.status = 'ok';
      continue;
    }
    if (origin.category === 'test' && e.output && !e.title.startsWith('Stopped')) {
      const verdict = testVerdict(e.output, e.exitCode, e.status === 'error');
      if (verdict && !/still running|not (yet )?(complete|finished)|<status>running/i.test(e.output.slice(0, 400))) {
        e.category = 'test';
        e.testResult = verdict;
        origin.status = 'ok';
      }
    }
  }
}
