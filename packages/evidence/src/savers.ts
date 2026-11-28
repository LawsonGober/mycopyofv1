// Money savers (#82): where a session spent money it didn't need to, and what to do differently next time.
//
// Each check is computed from the log, never by a model. A finding names the steps involved, an estimated saving, a
// certainty label and one suggestion the developer can act on. Savings are estimates of what doing it differently
// would have saved; each is capped at the session's cost, and they can overlap, so they are never added up.
import type { Certainty, Session, TraceEvent } from '@atv/model';
import type { ArtifactCost, ArtifactKind, ArtifactSpend } from './artifacts.ts';
import { indexBook, matchPrice, priceCall, tok, type PriceBook, type SessionCost } from './cost.ts';
import type { CostReview } from './costs.ts';
import type { Story } from './story.ts';

export type SaverKind = 'cache' | 'clear' | 'big-output' | 'failing-repeat' | 'reread' | 'undone' | 'pricey-reading' | 'near-window';

export const SAVER: Record<SaverKind, { label: string; help: string }> = {
  cache: { label: 'Cache expired during a pause', help: 'A pause longer than the cache lifetime made the next call send the whole conversation again at full price' },
  clear: { label: 'Old conversation carried into a new task', help: 'A request on different files still paid to re-read everything before it' },
  'big-output': { label: 'Large tool results kept in context', help: 'A big file, log or search result was read again on every later call' },
  'failing-repeat': { label: 'Same failing command repeated', help: 'A command that had just failed ran again with nothing changed in between' },
  reread: { label: 'Unchanged file read again', help: 'A file already in the conversation was read again with the same content' },
  undone: { label: 'Work later undone', help: 'Changes the agent reverted: what was spent on them bought nothing that stayed' },
  'pricey-reading': { label: 'Expensive model only reading', help: 'A run of calls that only read and searched, on a model with a cheaper sibling' },
  'near-window': { label: 'Context close to its limit', help: 'Calls that read a nearly full context window' },
};
export const SAVER_ORDER: SaverKind[] = ['cache', 'clear', 'big-output', 'failing-repeat', 'reread', 'undone', 'pricey-reading', 'near-window'];

export interface Saver {
  kind: SaverKind;
  title: string; // what happened, with its count
  suggestion: string; // what to do next time
  how: string; // how the saving was estimated
  saving: ArtifactSpend;
  occurrences: number;
  steps: string[]; // event ids, most expensive first
  certainty: Certainty;
}
export interface SaverReport {
  priced: boolean;
  measure: (x: ArtifactSpend) => number;
  savers: Saver[]; // biggest saving first
  checks: { kind: SaverKind; ran: boolean; found: number; why?: string }[];
  notes: string[];
}

export interface SaverOptions {
  story?: Story; // for "old conversation carried into a new task"
  review?: CostReview; // for "work later undone"
  book?: PriceBook; // for "expensive model only reading"
}

/** Tool results this big (in tokens) are worth trimming; the estimate assumes they could have been cut to KEEP. */
const BIG = 5_000;
const KEEP = 2_000;
const RESULT_KINDS: ArtifactKind[] = ['reads', 'output', 'search', 'tools', 'subagents'];
const READ_ONLY = new Set(['explore', 'thinking', 'message']);
const zero = (): ArtifactSpend => ({ tokens: 0, cost: 0 });
const plus = (a: ArtifactSpend, b: ArtifactSpend): ArtifactSpend => ({ tokens: a.tokens + b.tokens, cost: a.cost + b.cost });
const scale = (a: ArtifactSpend, f: number): ArtifactSpend => ({ tokens: a.tokens * f, cost: a.cost * f });
const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
/** "a pause" / "3 pauses", for the start of a title or after a verb */
const some = (n: number, one: string, many = one + 's', article = 'a') => (n === 1 ? `${article} ${one}` : `${n} ${many}`);
const cap = (t: string) => t[0].toUpperCase() + t.slice(1);
const commandOf = (e: TraceEvent): string | null => {
  const i = e.input as any;
  const c = i && typeof i === 'object' ? (i.command ?? i.cmd ?? (Array.isArray(i.argv) ? i.argv.join(' ') : undefined)) : undefined;
  const s = typeof c === 'string' ? c : Array.isArray(c) ? c.join(' ') : e.subtitle;
  return s ? s.trim().replace(/\s+/g, ' ') : null;
};
const failed = (e: TraceEvent) => e.status === 'error' || e.testResult === 'fail';
/** A step that reads more output from a command already running (Codex write_stdin, Claude BashOutput), not a new run. */
const isPoll = (e: TraceEvent) => !!e.waitsFor || /^(write_stdin|BashOutput|TaskOutput|read_output)$/i.test(e.tool || '');
/** Steps after which a rerun is reasonable: a file changed, or a command that changes state (install, build, git…). */
const changesState = (e: TraceEvent) => e.category === 'edit' || e.edits.length > 0 || (!!e.shellKind && ['install', 'build', 'vcs', 'edit'].includes(e.shellKind));
/** Output compared for "the same failure": numbers (timings, counts, ids) blanked so only the shape is compared. */
const shapeOf = (out: string | undefined) => (out || '').replace(/\d+(\.\d+)?/g, '#').trim();
/** What a read returned, images included: their text is only "[image]", so their byte and pixel sizes count too. */
const readSig = (e: TraceEvent) => (e.output || '') + '|' + (e.images || []).map((i) => `${i.bytes}:${i.width ?? '?'}x${i.height ?? '?'}`).join(',');
const SEP = '\u0000';

export function moneySavers(s: Session, cost: SessionCost, art: ArtifactCost, opts: SaverOptions = {}): SaverReport {
  const priced = art.priced;
  const measure = art.measure;
  const sessionTotal = art.total;
  const itemsOf = new Map<string, ArtifactCost['items']>();
  for (const it of art.items) itemsOf.set(it.eventId, [...(itemsOf.get(it.eventId) || []), it]);
  const spentOn = (eventId: string) => (itemsOf.get(eventId) || []).reduce((a, it) => plus(a, it.total), zero());
  const compactions = s.events.filter((e) => e.category === 'system' && /^Context compacted/.test(e.title));
  const savers: Saver[] = [];
  const checks: SaverReport['checks'] = [];
  const found = (kind: SaverKind, saver: Omit<Saver, 'kind'> | null) => {
    checks.push({ kind, ran: true, found: saver ? saver.occurrences : 0 });
    if (saver && saver.saving.tokens > 0) {
      // a saving can't be more than the session cost
      const cap = measure(sessionTotal) && measure(saver.saving) > measure(sessionTotal) ? measure(sessionTotal) / measure(saver.saving) : 1;
      savers.push({ kind, ...saver, steps: [...new Set(saver.steps)], saving: scale(saver.saving, cap) });
    }
  };
  const skipped = (kind: SaverKind, why: string) => checks.push({ kind, ran: false, found: 0, why });
  const entryOf = (model?: string) => cost.models.find((m) => m.model === (model || s.model || 'unknown'))?.entry ?? null;

  // ── the cache expired during a pause ──
  {
    // a gap with your prompt in it is your pause; one without is the agent waiting on a long-running step
    const prompts = s.events.filter((e) => e.category === 'prompt' && e.ts != null);
    const hits: { eventId: string; minutes: number; tokens: number; saving: ArtifactSpend; ttl: string; by: 'pause' | 'step' }[] = [];
    for (const [stream, idx] of art.streams) {
      let ttlMs = 5 * 60_000;
      for (let j = 0; j < idx.length; j++) {
        const cur = cost.calls[idx[j]];
        if (j > 0) {
          const prev = cost.calls[idx[j - 1]];
          const gap = prev.call.ts != null && cur.call.ts != null ? cur.call.ts - prev.call.ts : null;
          const newIn = cur.fresh + cur.cacheWrite;
          const compacted = gap != null && compactions.some((e) => e.ts != null && e.ts > prev.call.ts! && e.ts <= cur.call.ts!);
          if (gap != null && gap > ttlMs && !compacted && prev.prompt > 2_000 && cur.cacheRead < prev.prompt * 0.5 && newIn >= prev.prompt * 0.5) {
            const resent = Math.min(newIn, prev.prompt);
            const e = entryOf(cur.call.model);
            const perIn = newIn && cur.costParts ? (cur.costParts.fresh + cur.costParts.cacheWrite) / newIn : 0;
            const readRate = e ? (e.cr ?? e.i) : 0;
            const by = prompts.some((q) => q.agentId === stream && q.ts! > prev.call.ts! && q.ts! <= cur.call.ts!) ? 'pause' : 'step';
            hits.push({ eventId: cur.eventId ?? '', minutes: Math.round(gap / 60_000), tokens: resent, saving: { tokens: resent, cost: Math.max(0, resent * (perIn - readRate)) }, ttl: ttlMs >= 3_600_000 ? '1 hour' : '5 minutes', by });
          }
        }
        // the cache lifetime the agent asked for, from its latest cache write
        if (cur.call.cacheWrite1h + cur.call.cacheWrite5m > 0) ttlMs = cur.call.cacheWrite1h >= cur.call.cacheWrite5m ? 3_600_000 : 5 * 60_000;
      }
    }
    hits.sort((a, b) => measure(b.saving) - measure(a.saving));
    const pauses = hits.filter((h) => h.by === 'pause').length;
    const waits = hits.length - pauses;
    const when = [pauses && `during ${some(pauses, 'pause')}`, waits && `while ${some(waits, 'long step', 'long steps')} ran`].filter(Boolean).join(' and ');
    const ttl = hits[0]?.ttl;
    const tips = [
      pauses && `Pauses longer than the cache lifetime (${ttl} here) make the next call pay full price for the whole conversation. Resume within it, or start a fresh session after a long break.`,
      waits && (pauses ? 'Commands that run that long do the same: run long jobs in the background so the agent keeps working, or split them.' : `Commands that run longer than the cache lifetime (${ttl} here) make the next call pay full price for the whole conversation. Run long jobs in the background so the agent keeps working, or split them.`),
    ].filter(Boolean);
    const span = (m: number) => (m >= 120 ? Math.round(m / 60) + ' h' : m + ' min');
    found(
      'cache',
      hits.length
        ? {
            title: `The cache expired ${when}, and the next call sent the conversation again`,
            suggestion: tips.join(' '),
            how: `The saving is the difference between sending those tokens uncached and reading them from cache: ${hits
              .slice(0, 4)
              .map((h) => (h.by === 'pause' ? `a ${span(h.minutes)} pause` : `a ${span(h.minutes)} wait on a running step`) + ` sent ${tok(h.tokens)} tokens again`)
              .join('; ')}${hits.length > 4 ? '; …' : ''}. A gap with your prompt in it counts as your pause; one without, as the agent waiting on a step.`,
            saving: hits.reduce((a, h) => plus(a, h.saving), zero()),
            occurrences: hits.length,
            steps: hits.map((h) => h.eventId).filter(Boolean),
            certainty: 'Derived',
          }
        : null,
    );
  }

  // ── the old conversation carried into a request on other files ──
  if (!opts.story) skipped('clear', 'Needs the session’s requests.');
  else {
    const main = art.streams.get('main') ?? [];
    const seqOf = (i: number) => (cost.calls[i].eventId ? (s.byId.get(cost.calls[i].eventId!)?.seq ?? -1) : -1);
    const filesOf = (ids: string[]) => {
      const out = new Set<string>();
      for (const id of ids) for (const t of s.byId.get(id)?.touches ?? []) if (t.op !== 'search') out.add(t.path);
      return out;
    };
    const earlier = new Set<string>();
    const hits: { task: number; saving: ArtifactSpend; eventId: string }[] = [];
    for (const t of opts.story.tasks) {
      const files = filesOf(t.eventIds);
      const calls = main.filter((i) => seqOf(i) >= t.startSeq && seqOf(i) <= t.endSeq);
      if (t.index > 1 && files.size && earlier.size && calls.length && ![...files].some((f) => earlier.has(f))) {
        const from = calls[0];
        const to = calls[calls.length - 1] + 1;
        let saving = zero();
        for (const it of art.items) if (it.enterCall != null && it.enterCall < from) saving = plus(saving, art.carriedDuring(it.key, from, to));
        if (saving.tokens > 0) hits.push({ task: t.index, saving, eventId: t.prompt?.id ?? cost.calls[from].eventId ?? '' });
      }
      for (const f of files) earlier.add(f);
    }
    found(
      'clear',
      hits.length
        ? {
            title: `${hits.length === 1 ? `Request ${hits[0].task}` : `Requests ${hits.map((h) => h.task).join(', ')}`} worked on other files while the earlier conversation was still loaded`,
            suggestion: 'Use /clear, or a new session, before an unrelated request: every one of its calls paid to read everything before it.',
            how: 'The saving is what those calls paid to re-read artifacts from earlier requests. The requests shared no files with what came before; that they were unrelated is a reading of that, not a fact.',
            saving: hits.reduce((a, h) => plus(a, h.saving), zero()),
            occurrences: hits.length,
            steps: hits.map((h) => h.eventId).filter(Boolean),
            certainty: 'Inferred',
          }
        : null,
    );
  }

  // ── large tool results kept in context ──
  {
    const big = art.items.filter((it) => RESULT_KINDS.includes(it.kind) && it.size >= BIG && it.carriedCalls >= 3);
    const saving = big.reduce((a, it) => plus(a, scale(plus(it.arrived, it.carried), (it.size - KEEP) / it.size)), zero());
    const kinds = new Set(big.map((it) => it.kind));
    const tips = [kinds.has('reads') && 'ask for the lines you need, or search first', kinds.has('output') && 'pipe long output through tail or grep, or run tests quietly', kinds.has('search') && 'narrow the search to a folder or a sharper pattern', (kinds.has('tools') || kinds.has('subagents')) && 'ask tools and subagents for short answers'].filter(Boolean) as string[];
    found(
      'big-output',
      big.length
        ? {
            title: `${cap(some(big.length, 'large tool result'))} stayed in context and ${big.length === 1 ? 'was' : 'were'} read again on many calls`,
            suggestion: `Keep big results small: ${tips.join('; ')}.`,
            how: `Each was over ${tok(BIG)} tokens and was read again on at least 3 later calls. The saving assumes it had been cut to about ${tok(KEEP)} tokens.`,
            saving,
            occurrences: big.length,
            steps: big.map((it) => it.eventId),
            certainty: 'Derived',
          }
        : null,
    );
  }

  // ── the same failing command again, with nothing changed ──
  {
    // per agent and command: the shape of its last failure, until something that could change the result happens
    const lastFail = new Map<string, string>();
    const repeats: TraceEvent[] = [];
    for (const e of s.events) {
      if (changesState(e)) {
        for (const k of [...lastFail.keys()]) if (k.startsWith(e.agentId + SEP)) lastFail.delete(k);
        if (e.category === 'edit' || e.edits.length) continue;
      }
      if ((e.category !== 'run' && e.category !== 'test') || isPoll(e)) continue;
      const cmd = commandOf(e);
      if (!cmd) continue;
      const key = e.agentId + SEP + cmd;
      if (failed(e)) {
        const shape = shapeOf(e.output);
        if (lastFail.get(key) === shape) repeats.push(e);
        lastFail.set(key, shape);
      } else lastFail.delete(key);
    }
    found(
      'failing-repeat',
      repeats.length
        ? {
            title: `A failing command ran again ${repeats.length === 1 ? 'once' : repeats.length === 2 ? 'twice' : repeats.length + ' times'} with nothing changed in between`,
            suggestion: 'Nothing had changed, so it could only fail again. Stop the agent and redirect it when it repeats a failing command.',
            how: 'It failed the same way, with no edit and no install, build or git command in between; checks on a command still running don’t count. The saving is what each repeat cost: the call that sent it, its output, and that output read again later.',
            saving: repeats.reduce((a, e) => plus(a, spentOn(e.id)), zero()),
            occurrences: repeats.length,
            steps: repeats.map((e) => e.id),
            certainty: 'Derived',
          }
        : null,
    );
  }

  // ── an unchanged file read again ──
  {
    // per agent: a subagent's read isn't in the main agent's conversation, and vice versa
    const lastRead = new Map<string, { seq: number; sig: string }>(); // agent + path → its last read
    const lastChange = new Map<string, number>(); // path → the last step that changed it, by any agent
    const lastCompaction = new Map<string, number>(); // agent → its last compaction
    const again: TraceEvent[] = [];
    const paths = new Set<string>();
    for (const e of s.events) {
      if (e.category === 'system' && /^Context compacted/.test(e.title)) lastCompaction.set(e.agentId, e.seq);
      for (const t of e.touches) if (t.op !== 'read' && t.op !== 'search') lastChange.set(t.path, e.seq);
      if (e.category !== 'explore' || e.status !== 'ok' || (!e.output && !e.images?.length)) continue;
      const reads = e.touches.filter((t) => t.op === 'read');
      if (reads.length !== 1) continue;
      const path = reads[0].path;
      const key = e.agentId + SEP + path;
      const sig = readSig(e);
      const prev = lastRead.get(key);
      if (prev && prev.sig === sig && prev.seq > (lastCompaction.get(e.agentId) ?? -1) && (lastChange.get(path) ?? -1) < prev.seq) {
        again.push(e);
        paths.add(path);
      }
      lastRead.set(key, { seq: e.seq, sig });
    }
    found(
      'reread',
      again.length
        ? {
            title: `${cap(some(paths.size, 'file'))} ${paths.size === 1 ? 'was' : 'were'} read again with the same content${again.length > paths.size ? ` (${again.length} reads)` : ''}`,
            suggestion: 'It was already in the conversation, so reading it again paid for it twice. Usually small; for large files, point the agent to the lines it needs.',
            how: 'The same file returned the same content (for images, the same bytes), with no change to it and no compaction in between. The saving is what the repeated reads cost.',
            saving: again.reduce((a, e) => plus(a, spentOn(e.id)), zero()),
            occurrences: again.length,
            steps: again.map((e) => e.id),
            certainty: 'Derived',
          }
        : null,
    );
  }

  // ── work later undone ──
  if (!opts.review) skipped('undone', 'Needs the session’s ideas.');
  else {
    const rows = opts.review.rows.filter((r) => r.outcome === 'reverted' && measure(r.own) > 0);
    found(
      'undone',
      rows.length
        ? {
            title: `${rows.length === 1 ? 'An idea' : plural(rows.length, 'idea')} the agent later undid`,
            suggestion: 'Ask for small steps with a check after each, so a wrong approach is caught before it grows.',
            how: 'The saving is what the undone changes’ own steps cost. Looking around filed under them is left out.',
            saving: rows.reduce((a, r) => plus(a, { tokens: r.own.tokens, cost: r.own.cost }), zero()),
            occurrences: rows.length,
            steps: rows.flatMap((r) => r.top.slice(0, 1).map((t) => t.eventId)),
            certainty: 'Derived',
          }
        : null,
    );
  }

  // ── an expensive model that only read ──
  if (!opts.book || !opts.book.entries.length) skipped('pricey-reading', 'Needs the price list.');
  else {
    const idx = indexBook(opts.book);
    const cheaper = (model: string) => {
      const here = matchPrice(model, idx).entry;
      if (!here) return null;
      for (const cand of [model.replace(/opus/i, 'sonnet'), model.replace(/(-\d{8})?$/, '-mini')]) {
        if (cand === model) continue;
        const m = matchPrice(cand, idx);
        if (m.entry && m.firstParty && m.entry.i < here.i) return { name: m.entry.id, entry: m.entry };
      }
      return null;
    };
    const stepsOf = new Map<number, TraceEvent[]>();
    for (const [id, i] of art.producedBy) {
      const e = s.byId.get(id);
      if (e) stepsOf.set(i, [...(stepsOf.get(i) || []), e]);
    }
    const runs: { calls: number[]; model: string; alt: string; saving: ArtifactSpend }[] = [];
    for (const idxs of art.streams.values()) {
      let run: number[] = [];
      const flush = () => {
        const model = run.length ? cost.calls[run[0]].call.model : undefined;
        const alt = model ? cheaper(model) : null;
        if (run.length >= 5 && model && alt && run.every((i) => cost.calls[i].call.model === model)) {
          let saving = zero();
          for (const i of run) {
            const c = cost.calls[i];
            const p = priceCall(c.call, alt.entry);
            saving = plus(saving, { tokens: 0, cost: Math.max(0, (c.total ?? 0) - (p.fresh + p.cacheWrite + p.cacheRead + p.output)) });
          }
          if (saving.cost > 0) runs.push({ calls: run, model, alt: alt.name, saving: { tokens: run.reduce((n, i) => n + cost.calls[i].prompt + cost.calls[i].output, 0), cost: saving.cost } });
        }
        run = [];
      };
      for (const i of idxs) {
        const steps = stepsOf.get(i) || [];
        if (steps.length && steps.every((e) => READ_ONLY.has(e.category)) && steps.some((e) => e.category === 'explore')) run.push(i);
        else flush();
      }
      flush();
    }
    const n = runs.reduce((x, r) => x + r.calls.length, 0);
    found(
      'pricey-reading',
      runs.length
        ? {
            title: `${plural(n, 'call')} only read and searched on ${runs[0].model}`,
            suggestion: `Explore with a cheaper model: a ${runs[0].alt} subagent for reading and searching would have cost less.`,
            how: `The saving reprices those calls at ${runs[0].alt}’s list price. It assumes the cheaper model would have read as well, which this log can’t show.`,
            saving: priced ? runs.reduce((a, r) => plus(a, r.saving), zero()) : zero(),
            occurrences: runs.length,
            steps: runs.flatMap((r) => r.calls.slice(0, 1).map((i) => cost.calls[i].eventId ?? '')).filter(Boolean),
            certainty: 'Inferred', // the prices are list prices, but that the cheaper model would do as well is a guess
          }
        : null,
    );
  }

  // ── context close to its limit ──
  {
    const full: { i: number; window: number }[] = [];
    cost.calls.forEach((c, i) => {
      const window = c.call.contextWindow ?? entryOf(c.call.model)?.w ?? cost.window;
      if (window && c.prompt >= window * 0.8) full.push({ i, window });
    });
    const saving = full.reduce((a, { i, window }) => {
      const c = cost.calls[i];
      const f = (c.prompt - window * 0.5) / c.prompt; // if it had been compacted to half the window
      // every input token costs, whether read from cache, written to it or fresh
      const input = c.costParts ? c.costParts.fresh + c.costParts.cacheWrite + c.costParts.cacheRead : 0;
      return plus(a, { tokens: c.prompt * f, cost: input * f });
    }, zero());
    found(
      'near-window',
      full.length
        ? {
            title: `The context was over 80% full on ${some(full.length, 'call', 'calls', 'one')}`,
            suggestion: 'Run /compact (or /clear) as the context fills up: every call pays to read all of it again.',
            how: 'The saving assumes the context had been compacted to half the window before those calls.',
            saving,
            occurrences: full.length,
            steps: full.map(({ i }) => cost.calls[i].eventId ?? '').filter(Boolean).slice(0, 5),
            certainty: 'Derived',
          }
        : null,
    );
  }

  savers.sort((a, b) => measure(b.saving) - measure(a.saving));
  checks.sort((a, b) => SAVER_ORDER.indexOf(a.kind) - SAVER_ORDER.indexOf(b.kind));
  const notes = [
    'Savings are estimates of what doing it differently would have saved. Each says how it was worked out.',
    'They can overlap (a large result kept in a nearly full context counts in both), so they aren’t added up.',
  ];
  if (!priced) notes.push('Nothing is priced, so savings are counted in tokens; the cheaper-model check needs prices.');
  return { priced, measure, savers, checks, notes };
}
