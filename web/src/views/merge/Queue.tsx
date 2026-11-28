// The main element of the Merge view: every risk, grouped by severity (Critical → Low), written for a person to read
// in a glance. Each risk is a plain headline ("Nothing tested these changes") and how far it reaches ("31 files").
// Opening it zooms in:
//   1. why: the reason, said once when every file shares it;
//   2. where: each file (name first, folder after), claim or step, with the step that did it;
//   3. the Evidence Card for the request it came from, folded until asked for.
// The same kind of risk raised by several requests is one dropdown: its headline once, and under it
// each request's instance ("Request 3: “fix the login…”") opening as above. Claims the log disproves or can't confirm
// are risks like any other, so the agent's summary is checked here, not in a section of its own.
// "Reviewed" is a note to yourself, never a resolution: a reviewed item keeps its place and still counts in the verdict.
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { SEVERITY, SEVERITIES, type MergeReview, type QueueItem, type Severity, type Where } from '@atv/evidence';
import { CertaintyLabel } from '../../components/Certainty.tsx';
import { EvidenceCard } from '../../components/EvidenceCard.tsx';
import { StepChip } from '../../components/StepChip.tsx';
import { useSession } from '../../lib/load.ts';
import { useStoredSet } from '../../lib/storedSet.ts';

export function useReviewed(sessionKey: string): [Set<string>, (id: string) => void] {
  return useStoredSet('reviewed', sessionKey);
}

export function SeverityBadge({ s, big }: { s: Severity; big?: boolean }) {
  return <span className={`sev-badge sev-${s}${big ? ' big' : ''}`}>{SEVERITY[s].label}</span>;
}

/** Each kind of risk in everyday words: its headline. */
const PLAIN: Record<string, { title: string }> = {
  contradicted: { title: 'The agent’s summary says something the log disproves' },
  'check-failed': { title: 'The last test or build failed' },
  'tests-weakened': { title: 'Tests were made easier to pass' },
  'never-passed': { title: 'A test kept failing and never passed' },
  'no-check': { title: 'Nothing tested these changes' },
  'edits-after-check': { title: 'Changes made after the last passing test' },
  'unopened-dependents': { title: 'Code that uses these files was never looked at' },
  'abandoned-leftovers': { title: 'Leftovers from an approach the agent gave up on' },
  'hidden-edits': { title: 'Changes the log can’t show' },
  'unread-edit': { title: 'Files changed without being read first' },
  'unverified-claims': { title: 'Claims in the summary that nothing checked' },
  'no-report': { title: 'The agent never summarized its work' },
  errors: { title: 'Steps that failed along the way' },
  'dead-end': { title: 'Work that was later undone' },
  'sensitive-files': { title: 'Changes to dependencies, config or security code' },
  'large-change': { title: 'Files too big to skim' },
  'claim-vs-tests': { title: 'The summary says tests pass, but some were weakened' },
  'green-by-test': { title: 'Tests passed only after their own test changed' },
  'fewer-tests': { title: 'A later test run had fewer tests or more skips' },
  'mock-subject': { title: 'A mock stands in for the code under test' },
  'untested-change': { title: 'Changed code no test checks' },
};
const plain = (q: QueueItem) => PLAIN[q.kind] ?? { title: q.label };
/** A risk's plain headline, for other panels that name it. */
export const riskTitle = (q: QueueItem) => plain(q).title;

/** "31 files", "9 claims", "7 steps": how far the risk reaches. */
function reach(q: QueueItem): string | null {
  if (!q.where.length) return null;
  const k = q.where[0].kind;
  return `${q.where.length} ${k}${q.where.length > 1 ? 's' : ''}`;
}

/** When every row gives the same reason (step numbers aside), say it once, in the risk's own words, not on every row. */
const EACH: Record<string, string> = {
  'check-failed': 'Each file below changed before the test or build that failed.',
  'never-passed': 'Each file below changed while the test kept failing.',
  'no-check': 'No test or build ran after any of these files last changed.',
  'edits-after-check': 'Each file below changed after the last test that passed.',
  'unread-edit': 'The agent edited each file below without opening it first.',
  'dead-end': 'Each change below was later undone.',
  'abandoned-leftovers': 'Each file below still holds changes from the abandoned attempt.',
};
function sharedReason(q: QueueItem): string | null {
  const rows = q.where;
  const each = EACH[q.kind];
  if (!each || rows.length < 2) return null;
  const shape = (w: string) => w.replace(/\d+/g, '#');
  const first = shape(rows[0].why);
  return rows.every((r) => shape(r.why) === first) ? each : null;
}

const split = (p: string) => {
  const i = p.lastIndexOf('/');
  return i < 0 ? { name: p, dir: '' } : { name: p.slice(i + 1), dir: p.slice(0, i + 1) };
};

export function Queue({ review, items, open, onOpen, filterNote, onClearFilter, depsKnown, reviewed, toggleReviewed, onOpenFile }: { review: MergeReview; items: QueueItem[]; open: string | null; onOpen: (id: string | null) => void; filterNote: string | null; onClearFilter: () => void; depsKnown: boolean; reviewed: Set<string>; toggleReviewed: (id: string) => void; onOpenFile: (path: string) => void }) {
  const done = review.queue.filter((q) => reviewed.has(q.id)).length;
  // low risks fold away while there is something heavier to look at; they still count, and opening one unfolds them
  const low = items.filter((q) => q.severity === 'low');
  const [showLow, setShowLow] = useState(false);
  const foldable = low.length > 2 && low.length < items.length;
  const fold = foldable && !showLow && !low.some((q) => q.id === open);
  return (
    <section className="card mg-queue" aria-labelledby="mq-h">
      <div className="mg-head">
        <h2 id="mq-h">What to review</h2>
        <span className="muted small">{!review.queue.length ? 'nothing flagged' : done ? `${done} of ${review.queue.length} reviewed` : ''}</span>
      </div>
      {filterNote && (
        <p className="mg-filter small">
          {filterNote}{' '}
          <button className="linkish" onClick={onClearFilter}>
            Show all
          </button>
        </p>
      )}
      {!items.length ? (
        <p className="muted">{review.queue.length ? 'No risks match this filter.' : 'The log raised no risks.'}</p>
      ) : (
        SEVERITIES.map((sev) => {
          const group = items.filter((q) => q.severity === sev);
          if (!group.length) return null;
          const hidden = sev === 'low' && fold;
          return (
            <section key={sev} className={`mq-group sev-${sev}`} aria-labelledby={`mqg-${sev}`}>
              <h3 id={`mqg-${sev}`} className="mq-group-h">
                <SeverityBadge s={sev} />
                <span className="mq-group-help">{SEVERITY[sev].help}</span>
              </h3>
              {hidden ? (
                <button className="btn small mq-fold" aria-expanded={false} onClick={() => setShowLow(true)}>
                  Show {group.length} low risks
                </button>
              ) : (
                <ol className="mq-list">
                  {byKind(group).map((qs) =>
                    qs.length === 1 ? (
                      <Item key={qs[0].id} q={qs[0]} isOpen={qs[0].id === open} onOpen={onOpen} review={review} depsKnown={depsKnown} reviewed={reviewed.has(qs[0].id)} toggleReviewed={toggleReviewed} onOpenFile={onOpenFile} />
                    ) : (
                      <KindGroup key={qs[0].kind} qs={qs} open={open} onOpen={onOpen} review={review} depsKnown={depsKnown} reviewed={reviewed} toggleReviewed={toggleReviewed} onOpenFile={onOpenFile} />
                    ),
                  )}
                </ol>
              )}
              {sev === 'low' && foldable && showLow && (
                <button className="btn small mq-fold" aria-expanded onClick={() => setShowLow(false)}>
                  Hide low risks
                </button>
              )}
            </section>
          );
        })
      )}
    </section>
  );
}

/** A severity group's risks, the same kind together, in the order the kinds first appear (the list's rank order). */
function byKind(group: QueueItem[]): QueueItem[][] {
  const m = new Map<string, QueueItem[]>();
  for (const q of group) m.set(q.kind, [...(m.get(q.kind) ?? []), q]);
  return [...m.values()];
}

/** "6 files in 2 requests": how far a kind of risk reaches across the requests that raised it. */
function groupReach(qs: QueueItem[]): string {
  const kinds = new Set(qs.flatMap((q) => q.where.map((w) => w.kind)));
  const rows = new Set(qs.flatMap((q) => q.where.map((w) => w.path ?? w.display)));
  const k = kinds.size === 1 ? [...kinds][0] : null;
  return `${k && rows.size ? `${rows.size} ${k}${rows.size > 1 ? 's' : ''} in ` : ''}${qs.length} requests`;
}

/** One kind of risk raised by several requests: a dropdown of its instances, one per request. */
function KindGroup({ qs, open, onOpen, review, depsKnown, reviewed, toggleReviewed, onOpenFile }: { qs: QueueItem[]; open: string | null; onOpen: (id: string | null) => void; review: MergeReview; depsKnown: boolean; reviewed: Set<string>; toggleReviewed: (id: string) => void; onOpenFile: (path: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  // j / k and the cards open an instance directly: the dropdown opens with it
  const holdsOpen = qs.some((q) => q.id === open);
  const shown = expanded || holdsOpen;
  const p = plain(qs[0]);
  const done = qs.filter((q) => reviewed.has(q.id)).length;
  const id = `mqk-${qs[0].severity}-${qs[0].kind}`;
  const toggle = () => {
    if (holdsOpen) onOpen(null);
    setExpanded(!shown);
  };
  return (
    <li className={`mq-item mq-kind sev-${qs[0].severity}${shown ? ' open' : ''}`}>
      <button className="mq-head" aria-expanded={shown} aria-controls={id} onClick={toggle}>
        <span className="mq-body">
          <span className="mq-title">
            {p.title}
            <span className="mq-reach">{groupReach(qs)}</span>
            {done > 0 && <span className="badge tone-info">{done === qs.length ? 'Reviewed' : `${done} of ${qs.length} reviewed`}</span>}
          </span>
        </span>
        {shown ? <ChevronDown size={18} aria-hidden /> : <ChevronRight size={18} aria-hidden />}
      </button>
      {shown && (
        <ol className="mq-list mq-instances" id={id}>
          {qs.map((q) => (
            <Item key={q.id} q={q} instance isOpen={q.id === open} onOpen={onOpen} review={review} depsKnown={depsKnown} reviewed={reviewed.has(q.id)} toggleReviewed={toggleReviewed} onOpenFile={onOpenFile} />
          ))}
        </ol>
      )}
    </li>
  );
}

/** One risk. As an `instance` inside a kind's dropdown it is headed by its request, since the dropdown names the risk. */
function Item({ q, instance, isOpen, onOpen, review, depsKnown, reviewed, toggleReviewed, onOpenFile }: { q: QueueItem; instance?: boolean; isOpen: boolean; onOpen: (id: string | null) => void; review: MergeReview; depsKnown: boolean; reviewed: boolean; toggleReviewed: (id: string) => void; onOpenFile: (path: string) => void }) {
  const te = review.cards.get(q.taskId);
  const p = plain(q);
  const n = reach(q);
  const shared = sharedReason(q);
  const asked = te?.asked.replace(/\s+/g, ' ').trim();
  return (
    <li className={`mq-item sev-${q.severity}${isOpen ? ' open' : ''}${reviewed ? ' reviewed' : ''}`}>
      <button className="mq-head" aria-expanded={isOpen} onClick={() => onOpen(isOpen ? null : q.id)} id={`mq-${q.id}`} title={q.label}>
        <span className="mq-body">
          <span className="mq-title">
            {instance ? (
              <span className="mq-req">
                Request {q.taskIndex}
                {asked && <span className="mq-asked">: “{asked.length > 70 ? asked.slice(0, 69) + '…' : asked}”</span>}
              </span>
            ) : (
              p.title
            )}
            {n && <span className="mq-reach">{n}</span>}
            {reviewed && <span className="badge tone-info">Reviewed</span>}
          </span>
        </span>
        {isOpen ? <ChevronDown size={18} aria-hidden /> : <ChevronRight size={18} aria-hidden />}
      </button>
      {isOpen && (
        <div className="mq-more">
          <p className="mq-why">
            <span className="mq-todo-k">Why:</span> {shared ?? q.text}
          </p>
          {q.where.length > 0 ? <WhereList rows={q.where} shared={!!shared} onOpenFile={onOpenFile} /> : <p className="muted small">{q.broad ? 'This is about the request as a whole, not one file.' : 'The log doesn’t say which files this touches.'}</p>}
          <p className="mq-meta small muted">
            {!instance && <>Request {q.taskIndex} · </>}
            <SeverityBadge s={q.severity} /> weight {q.weight} · how we know: <CertaintyLabel c={q.certainty} />
          </p>
          {te && (
            <details className="mq-card">
              <summary>Show the full Evidence Card</summary>
              <EvidenceCard te={te} focus={{ eventIds: q.eventIds, files: q.broad ? [] : q.files }} depsKnown={depsKnown} />
            </details>
          )}
          <label className="mq-reviewed">
            <input type="checkbox" checked={reviewed} onChange={() => toggleReviewed(q.id)} /> I reviewed this (it stays on the list)
          </label>
        </div>
      )}
    </li>
  );
}

function WhereList({ rows, shared, onOpenFile }: { rows: Where[]; shared: boolean; onOpenFile: (path: string) => void }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, 6);
  return (
    <div className="mq-where">
      <ul>
        {shown.map((w, i) => {
          const f = w.kind === 'file' ? split(w.display) : null;
          return (
            <li key={(w.path ?? w.display) + i} className={`mw-row mw-${w.kind}`}>
              <div className="mw-top">
                {f && w.path ? (
                  <button className="linkish mw-name" onClick={() => onOpenFile(w.path!)} title={`Open ${w.display}: its versions and diffs`}>
                    <span className="mw-file">{f.name}</span>
                    {f.dir && <span className="mw-dir">{f.dir}</span>}
                  </button>
                ) : w.kind === 'claim' ? (
                  <q className="mw-name mw-quote">{w.display.replace(/^“|”$/g, '')}</q>
                ) : (
                  <span className="mw-name">{w.display}</span>
                )}
                {w.added != null && (w.added || w.removed) ? (
                  <span className="mw-delta small">
                    <span className="delta-add">+{w.added}</span>
                    <span className="delta-del">−{w.removed}</span>
                  </span>
                ) : null}
              </div>
              {!shared && <p className="mw-why small">{w.why}</p>}
              {w.eventIds.length > 0 && <Steps ids={w.eventIds} max={shared ? 1 : 2} />}
            </li>
          );
        })}
      </ul>
      {rows.length > 6 && (
        <button className="btn small" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${rows.length}`}
        </button>
      )}
    </div>
  );
}

function Steps({ ids, max = 6 }: { ids: string[]; max?: number }) {
  const { session: s } = useSession();
  // the latest step first: it is the one the reason is about
  const es = [...new Set(ids)].map((id) => s.byId.get(id)).filter((e) => !!e).sort((a, b) => b!.seq - a!.seq);
  return (
    <div className="chip-row">
      {es.slice(0, max).map((e) => (
        <StepChip key={e!.id} e={e!} />
      ))}
      {es.length > max && <span className="muted small">+{es.length - max} earlier</span>}
    </div>
  );
}
