// While you were away: everything the agent did after a point in the session, sorted into what needs the developer,
// what it decided on its own, and what it finished (port of tracescope-lenses-v2/src/analyze/away.js to the canonical
// model). Every rule reads recorded facts or derived outcomes, except the hand-back sentences picked out of the agent's
// closing message by a pattern, which are labelled Inferred.
import type { Certainty, Session } from '@atv/model';
import { commandOf, firstSentence } from '@atv/ingest';
import { isAction } from './chapters.ts';
import { displayPath, type Story } from './story.ts';

export type AwayBucket = 'needs-you' | 'decided' | 'finished';

export const AWAY_BUCKETS: Record<AwayBucket, { label: string; help: string }> = {
  'needs-you': { label: 'Needs you', help: 'A failed or missing check, a call with no result, or the agent handing something back' },
  decided: { label: 'Decided on its own', help: 'Approaches it dropped, and commits, installs and deletions it made without asking' },
  finished: { label: 'Finished', help: 'Work a later check passed on, and questions it answered' },
};

export interface AwayItem {
  bucket: AwayBucket;
  title: string;
  detail?: string;
  /** The agent's own words, when the item is a quote. */
  quote?: string;
  certainty: Certainty;
  eventIds: string[];
  ideaId?: string;
  seq: number;
}

export interface AwayReport {
  fromSeq: number;
  /** Actions (not narration) since the marker. */
  actions: number;
  requests: number;
  filesChanged: string[];
  items: AwayItem[];
}

// The agent handing work back: "you'll need to…", "please run…", "I couldn't… because…", or a question.
// Only requests that changed or ran something are checked: the answer to a question is not a hand-back.
const HANDBACK =
  /\b(couldn'?t|could not|can'?t|cannot|unable to|wasn'?t able to)\b[^.]*\b(because|since|without|until|here)\b|\byou('ll| will)? need to\b|\bplease (open|run|approve|check|review|sign|log in|merge|restart|deploy|confirm)\b|\bwaiting (for|on) you\b|\bonce you\b|\?$/i;
const GIT_CMD = /\bgit\s+(commit|push|merge|rebase|reset|revert|checkout\s+-[bB]|switch\s+-c|stash|tag)\b/;
const PR_CMD = /\bgh\s+pr\s+(create|merge)\b/;

export function whileAway(s: Session, story: Story, fromSeq: number): AwayReport {
  const after = s.events.filter((e) => e.seq >= fromSeq);
  const items: AwayItem[] = [];
  const add = (x: AwayItem) => items.push(x);

  // ── Needs you ──
  for (const e of after)
    if (isAction(e) && e.status === 'pending')
      add({ bucket: 'needs-you', title: `No result for: ${e.title}`, detail: 'The log has the call but no result. It may be waiting for approval, or the log ends here.', certainty: 'Recorded', eventIds: [e.id], seq: e.seq });

  const lastCheck = [...after].reverse().find((e) => e.testResult);
  if (lastCheck?.testResult === 'fail') add({ bucket: 'needs-you', title: 'The last check failed', detail: lastCheck.subtitle || lastCheck.title, certainty: 'Recorded', eventIds: [lastCheck.id], seq: lastCheck.seq });
  else if (lastCheck) add({ bucket: 'finished', title: 'The last check passed', detail: lastCheck.subtitle || lastCheck.title, certainty: 'Recorded', eventIds: [lastCheck.id], seq: lastCheck.seq });

  for (const t of story.tasks) {
    const r = t.report;
    if (!r || r.seq < fromSeq || t.outcome === 'no-change') continue;
    const sentences = (r.text || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .split(/(?<=[.!?])\s+|\n+/)
      .map((x) => x.replace(/^[\s*#>-]+/, '').trim())
      .filter((x) => x.length > 8);
    const hit = sentences.find((x) => HANDBACK.test(x));
    if (hit) add({ bucket: 'needs-you', title: /\?$/.test(hit) ? 'It asked you something' : 'It handed something back', quote: hit.length > 220 ? hit.slice(0, 219) + '…' : hit, certainty: 'Inferred', eventIds: [r.id], seq: r.seq });
  }

  // ── Ideas, by outcome ──
  for (const i of s.ideas) {
    if (i.endSeq < fromSeq) continue;
    const before = i.startSeq < fromSeq ? 'Started before the marker. ' : '';
    const ids = i.outcomeEventId ? [i.outcomeEventId] : [s.events[i.startSeq]?.id].filter((x): x is string => !!x);
    const files = i.files.length ? `${i.files.length} file${i.files.length === 1 ? '' : 's'} changed.` : '';
    if (i.outcome === 'failed') add({ bucket: 'needs-you', title: `Failed check: ${i.title}`, detail: before + 'The next check after these changes failed. ' + files, certainty: 'Derived', eventIds: ids, ideaId: i.id, seq: i.endSeq });
    else if (i.outcome === 'unverified') add({ bucket: 'needs-you', title: `Not verified: ${i.title}`, detail: before + 'No check ran after these changes. ' + files, certainty: 'Derived', eventIds: ids, ideaId: i.id, seq: i.endSeq });
    else if (i.outcome === 'reverted') add({ bucket: 'decided', title: `Dropped an approach: ${i.title}`, detail: before + 'These changes were later undone.', certainty: 'Derived', eventIds: ids, ideaId: i.id, seq: i.endSeq });
    else if (i.outcome === 'verified') add({ bucket: 'finished', title: i.title, detail: before + 'A check passed after these changes. ' + files, certainty: 'Derived', eventIds: ids, ideaId: i.id, seq: i.endSeq });
  }

  // ── Decided on its own ──
  for (const e of after) {
    if (!isAction(e)) continue;
    const cmd = commandOf(e.input) || '';
    const git = cmd.match(GIT_CMD);
    const pr = cmd.match(PR_CMD);
    const deleted = [...new Set([...e.touches.filter((t) => t.op === 'delete').map((t) => t.path), ...e.edits.filter((x) => x.kind === 'delete').map((x) => x.path)])];
    const short = cmd.length > 120 ? cmd.slice(0, 119) + '…' : cmd;
    if (pr) add({ bucket: 'decided', title: pr[1] === 'create' ? 'Opened a pull request' : 'Merged a pull request', detail: short, certainty: 'Recorded', eventIds: [e.id], seq: e.seq });
    else if (git) add({ bucket: 'decided', title: `Ran git ${git[1].split(/\s/)[0]}`, detail: short, certainty: 'Recorded', eventIds: [e.id], seq: e.seq });
    else if (e.shellKind === 'install' && !/^\s*p?kill\b/.test(cmd)) add({ bucket: 'decided', title: 'Installed packages', detail: cmd || e.title, certainty: 'Recorded', eventIds: [e.id], seq: e.seq });
    else if (deleted.length) add({ bucket: 'decided', title: `Deleted ${deleted.map((p) => displayPath(s, p)).join(', ')}`, certainty: 'Recorded', eventIds: [e.id], seq: e.seq });
  }

  // ── Finished: questions answered without touching code ──
  for (const t of story.tasks)
    if (t.prompt && t.prompt.seq >= fromSeq && t.outcome === 'no-change' && t.report)
      add({ bucket: 'finished', title: `Answered: ${t.title}`, detail: firstSentence(t.report.text || '', 140), certainty: 'Recorded', eventIds: [t.report.id], seq: t.report.seq });

  // The same install or deletion run twice reads as one decision, linked to every step that made it.
  const seen = new Map<string, AwayItem>();
  const unique = items.filter((x) => {
    const k = `${x.bucket}|${x.title}|${x.detail ?? ''}|${x.quote ?? ''}`;
    const prev = seen.get(k);
    if (prev && !x.ideaId) {
      prev.eventIds.push(...x.eventIds);
      return false;
    }
    seen.set(k, x);
    return true;
  });
  unique.sort((a, b) => a.seq - b.seq);
  const changed = new Set<string>();
  for (const f of s.files) for (const v of f.versions) if (v.kind !== 'baseline' && v.seq >= fromSeq && !v.sideEffect) changed.add(f.display);
  return {
    fromSeq,
    actions: after.filter(isAction).length,
    requests: story.tasks.filter((t) => t.prompt && t.prompt.seq >= fromSeq).length,
    filesChanged: [...changed].sort(),
    items: unique,
  };
}
