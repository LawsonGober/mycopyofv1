// Changes. Review first: the risks, by severity, are the main element (the list is the verdict: no summary strip); the
// codebase and the work by SWE task are the context beside them (docs/MVP_PLAN.md §5.2, reworked after the Nov 9 review).
//
//   ┌ What the agent worked on ────────────────────────┐ ┌ Where the risk is ──────── (sticky, scrolls alone) ┐
//   │ ▸ Request 3: “…”         CRITICAL 1  HIGH 2  LOW 1│ │ treemap of changed files, tinted by severity      │
//   │ ▾ Request 5: “…”         HIGH 1                   │ │ (or by kind of change); click a file for its      │
//   │     its risks, most severe first                  │ │ versions                                          │
//   │     claims the log backs (folded), cards          │ ├ What to review ───────────────────────────────────┤
//   │                                                   │ │ HIGH ▸ Nothing tested these changes  6 files in 2 │
//   │                                                   │ │   ▸ Request 3: “…”  ▸ Request 5: “…”              │
//   └───────────────────────────────────────────────────┘ └───────────────────────────────────────────────────┘
// Keys: j / k move through the risks, Esc clears the selection, arrows move around the map, Enter opens a file.
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { CHANGE, RECEIPT, SEVERITIES, SEVERITY, type ChangeKind, type MergeClaim, type MergeFile, type MergeIdea, type QueueItem } from '@atv/evidence';
import { certaintyOf, OUTCOME, SWE_TASKS, type Outcome } from '@atv/model';
import { CertaintyLabel } from '../../components/Certainty.tsx';
import { StepChip } from '../../components/StepChip.tsx';
import { typingIn } from '../../lib/format.ts';
import { useSession } from '../../lib/load.ts';
import { navigate, parseHash, useRoute } from '../../lib/router.ts';
import { Queue, riskTitle, SeverityBadge, useReviewed } from './Queue.tsx';
import { useReview } from '../shared/review.ts';
import { Treemap, type ColorBy } from './Treemap.tsx';
import { OUTCOME_GLYPH } from '../shared/glyphs.ts';
import { ViewFrame } from '../ViewFrame.tsx';
import { KindIcon, kindLabel, useChangeKinds, useWork } from '../shared/work.tsx';
import '../shared/panels.css';
import './merge.css';

type Pick = { kind: 'idea'; id: string } | { kind: 'item'; id: string; idea?: string } | null;

export function openFile(path: string | null) {
  const r = parseHash(location.hash);
  if (r.page === 'session') navigate({ ...r, step: null, file: path });
}

export function MergeView() {
  const { sessionKey } = useSession();
  const route = useRoute();
  const drawerOpen = route.page === 'session' && (!!route.step || !!route.file);
  const { review, deps } = useReview();
  const [pick, setPick] = useState<Pick>(null);
  const [mode, setMode] = useState<'map' | 'list'>('map');
  const [colorBy, setColorBy] = useState<ColorBy>('risk');
  const [showRead, setShowRead] = useState(false);
  const [hover, setHover] = useState<MergeFile | null>(null);
  const [reviewed, toggleReviewed] = useReviewed(sessionKey);

  // Each change is named by its kind of work: Claude's label on the steps that made it, else a guess (shared/work.tsx).
  const kinds = useChangeKinds();
  const ideas = useMemo(
    () =>
      review.ideas.map((mi) => {
        const k = kinds.get(mi.idea.id);
        return k ? { ...mi, swe: { task: k.kind, why: k.why } } : mi;
      }),
    [review.ideas, kinds],
  );

  // a change is named by its kind of work ("Debugging"), not as a numbered idea
  const ideaIndex = useMemo(() => (id: string) => (kinds.get(id) ? kindLabel(kinds.get(id)!.kind).toLowerCase() : undefined), [kinds]);
  const ideaId = pick?.kind === 'idea' ? pick.id : pick?.kind === 'item' ? pick.idea : undefined;
  const idea = ideaId ? ideas.find((i) => i.idea.id === ideaId) : undefined;
  const item = pick?.kind === 'item' ? review.queue.find((q) => q.id === pick.id) : undefined;
  // the request opened in "What the agent worked on": What to review shows only its risks, and the map lights its files
  const [req, setReq] = useState<SelectedRequest | null>(null);
  const items = review.queue.filter((q) => (!idea || idea.itemIds.includes(q.id)) && (!req || req.ids.has(q.id)));
  const lit = useMemo(() => (item && !item.broad ? new Set(item.files) : idea ? new Set(idea.files) : req ? req.files : null), [item, idea, req]);
  const files = useMemo(() => review.files.filter((f) => showRead || f.change !== 'read' || lit?.has(f.path)), [review.files, showRead, lit]);
  const counts = useMemo(() => {
    const c: Record<ChangeKind, number> = { added: 0, modified: 0, deleted: 0, read: 0 };
    for (const f of review.files) c[f.change]++;
    return c;
  }, [review.files]);

  const openItem = (id: string | null) => setPick(id ? { kind: 'item', id, idea: ideaId } : ideaId ? { kind: 'idea', id: ideaId } : null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (drawerOpen || typingIn(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'j' || e.key === 'k') {
        // move in the order the list shows: by severity, then rank
        const order = SEVERITIES.flatMap((k) => items.filter((q) => q.severity === k));
        if (!order.length) return;
        const i = item ? order.findIndex((q) => q.id === item.id) : -1;
        const next = order[Math.max(0, Math.min(order.length - 1, i + (e.key === 'j' ? 1 : -1)))] ?? order[0];
        openItem(next.id);
        requestAnimationFrame(() => document.getElementById(`mq-${next.id}`)?.focus());
      } else if (e.key === 'Escape' && (pick || req)) {
        setPick(null);
        setReq(null);
      }
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const filterNote = idea ? `Risks in idea ${idea.idea.index}.` : req ? (req.index ? `Risks in request ${req.index}.` : 'Risks in work outside any request.') : null;

  return (
    <ViewFrame id="merge" placeholder={false}>
      <div className="mg-cols">
        <div className="mg-main">
          <TaskPanel ideas={ideas} claims={review.claims} queue={review.queue} selected={req?.key ?? null} onSelect={setReq} onOpenRisk={(id) => (openItem(id), requestAnimationFrame(() => document.getElementById(`mq-${id}`)?.focus()))} picked={ideaId ?? null} onPick={(id) => setPick(id && id !== ideaId ? { kind: 'idea', id } : null)} />
        </div>

        {/* the map and, under it, the risks it colours: sticky, and scrolled on their own while the work scrolls past */}
        <aside className="mg-side" aria-label="Where the risk is, and what to review">
          <section className="card mg-code" aria-labelledby="mcode-h">
            <div className="mg-head">
              <h2 id="mcode-h">Where the risk is</h2>
              <div className="seg" role="group" aria-label="Show the codebase as">
                <button aria-pressed={mode === 'map'} onClick={() => setMode('map')}>
                  Map
                </button>
                <button aria-pressed={mode === 'list'} onClick={() => setMode('list')}>
                  List
                </button>
              </div>
            </div>
            <div className="mg-controls small">
              {mode === 'map' && (
                <div className="seg" role="group" aria-label="Colour the map by">
                  <button aria-pressed={colorBy === 'risk'} onClick={() => setColorBy('risk')}>
                    Risk
                  </button>
                  <button aria-pressed={colorBy === 'change'} onClick={() => setColorBy('change')}>
                    Change
                  </button>
                </div>
              )}
              <label className="mg-check">
                <input type="checkbox" checked={showRead} onChange={(e) => setShowRead(e.target.checked)} /> Files only read ({counts.read})
              </label>
            </div>
            <p className="muted small mg-sub">
              {counts.added} added · {counts.modified} modified · {counts.deleted} deleted
              {item && !item.broad ? ` · lit: ${item.files.length} file${item.files.length === 1 ? '' : 's'} for “${item.label}”` : idea ? ` · lit: idea ${idea.idea.index}’s ${idea.files.length} file${idea.files.length === 1 ? '' : 's'}` : ''}. Bigger box, longer file. Click one for its versions.
            </p>
            {!files.length ? (
              <p className="muted">The log records no files changed{showRead ? ' or read' : ''}.</p>
            ) : mode === 'map' ? (
              <>
                <Treemap files={files} lit={lit} colorBy={colorBy} current={route.page === 'session' ? (route.file ?? null) : null} onOpen={openFile} onHover={setHover} ideaIndex={ideaIndex} />
                <FileHover f={hover} ideaIndex={ideaIndex} />
                <Legend colorBy={colorBy} />
              </>
            ) : (
              <FileTable files={files} lit={lit} ideaIndex={ideaIndex} />
            )}
          </section>
          <Queue review={review} items={items} open={item?.id ?? null} onOpen={openItem} filterNote={filterNote} onClearFilter={() => (setPick(null), setReq(null))} depsKnown={deps.state === 'ready'} reviewed={reviewed} toggleReviewed={toggleReviewed} onOpenFile={openFile} />
        </aside>
      </div>
    </ViewFrame>
  );
}

/** Each kind of work as a plain verb phrase, for the card's first line. */
const DID: Record<string, string> = {
  feature: 'Built a feature',
  debug: 'Fixed a bug',
  test: 'Worked on tests',
  refactor: 'Restructured code',
  migration: 'Migrated code',
  review: 'Reviewed code',
  explore: 'Explored the code',
  setup: 'Changed setup or config',
  docs: 'Wrote docs',
  performance: 'Made it faster',
  security: 'Hardened security',
  ui: 'Changed the interface',
};
/** How the work ended, in a sentence. */
const ENDED: Record<Outcome, string> = {
  verified: 'A test or build passed after it.',
  failed: 'The test or build after it failed.',
  reverted: 'It was later undone.',
  unverified: 'Nothing tested it.',
  exploration: 'It looked around and changed no code.',
};

/**
 * The agent's ideas as cards in plain words (what kind of work, how it ended, the worst risk), grouped under the
 * request they answered: your words once per request, not once per card. Under each request, folded, the claims from
 * its summary that the log backs; the claims it can't confirm or disproves are risks in the review list.
 */
/** The request opened in "What the agent worked on": its risks (by id) and the files its work changed. */
type SelectedRequest = { key: string; index: number | null; ids: Set<string>; files: Set<string> };

function TaskPanel({ ideas, claims, queue, selected, onSelect, onOpenRisk, picked, onPick }: { ideas: MergeIdea[]; claims: MergeClaim[]; queue: QueueItem[]; selected: string | null; onSelect: (r: SelectedRequest | null) => void; onOpenRisk: (id: string) => void; picked: string | null; onPick: (id: string | null) => void }) {
  const labelled = useWork().labelled;
  // requests are folded to their words and a count of their risks by severity; one is open at a time, and opening it
  // narrows What to review to its risks
  // requests in the order of their riskiest card, cards riskiest first within each
  // A request's risks: those it raised, and any its cards carry (a card can carry one raised under another request).
  // Sorted most severe first, then heaviest. Requests are sorted by their single most severe risk, then by how many
  // risks they have at that severity, then by their riskiest card; requests with no risk come last.
  const groups = useMemo(() => {
    const sev = (q: QueueItem) => SEVERITIES.indexOf(q.severity);
    const sorted = [...ideas].sort((a, b) => b.risk - a.risk || a.idea.index - b.idea.index);
    const m = new Map<string, MergeIdea[]>();
    for (const i of sorted) m.set(i.taskId ?? '', [...(m.get(i.taskId ?? '') ?? []), i]);
    const out = [...m.entries()].map(([taskId, cards], order) => {
      const ids = new Set(cards.flatMap((c) => c.itemIds));
      const risks = queue.filter((q) => (taskId && q.taskId === taskId) || ids.has(q.id)).sort((a, b) => sev(a) - sev(b) || b.weight - a.weight);
      const top = risks.length ? sev(risks[0]) : SEVERITIES.length;
      return { taskId, request: cards[0].request, cards, risks, top, atTop: risks.filter((q) => sev(q) === top).length, order };
    });
    return out.sort((a, b) => a.top - b.top || b.atTop - a.atTop || a.order - b.order);
  }, [ideas, queue]);
  const maxChurn = Math.max(1, ...ideas.map((i) => i.idea.files.reduce((n, f) => n + f.added + f.removed, 0)));
  return (
    <section className="card mg-ideas" aria-labelledby="mi-h">
      <div className="mg-head">
        <h2 id="mi-h">What the agent worked on</h2>
        <span title={labelled ? 'The kind of work is what Claude labelled the steps that made each change.' : 'The kind of work is a best guess from the files and your request’s wording.'}>
          <CertaintyLabel c="Inferred" />
        </span>
        {/* the key for the coloured counts on each request: status is never colour alone */}
        <ul className="sev-key small" aria-label="Risk counts by severity">
          {SEVERITIES.map((k) => (
            <li key={k}>
              <span className={`sev-count sev-${k}`} aria-hidden /> {SEVERITY[k].label}
            </li>
          ))}
        </ul>
      </div>
      {!ideas.length ? (
        <p className="mc-lead">The agent changed no code, so there is no work to group.</p>
      ) : (
        <>
          <ol className="mi-requests">
            {groups.map(({ taskId, request, cards, risks }) => (
              <li key={taskId || 'none'} className="mi-request">
                {(() => {
                  const key = taskId || 'none';
                  // a card picked from elsewhere (the map, j / k) opens its request
                  const isOpen = selected === key || cards.some((c) => c.idea.id === picked);
                  return (
                    <>
                      <button className="mi-ask" aria-expanded={isOpen} aria-controls={`mi-req-${key}`} onClick={() => onSelect(selected === key ? null : { key, index: request?.index ?? null, ids: new Set(risks.map((q) => q.id)), files: new Set(cards.flatMap((c) => c.files)) })}>
                        {isOpen ? <ChevronDown size={16} aria-hidden /> : <ChevronRight size={16} aria-hidden />}
                        <span className="mi-ask-t">
                          {request ? (
                            <>
                              <span className="mq-todo-k">Request {request.index}:</span> {request.asked ? `“${clip(request.asked, 160)}”` : ''}
                            </>
                          ) : (
                            <span className="mq-todo-k">Work outside any request</span>
                          )}
                        </span>
                        <span className="mi-sev" aria-label={risks.length ? `Risks: ${SEVERITIES.filter((k) => risks.some((q) => q.severity === k)).map((k) => `${risks.filter((q) => q.severity === k).length} ${SEVERITY[k].label}`).join(', ')}` : 'No risks named'}>
                          {SEVERITIES.filter((k) => risks.some((q) => q.severity === k)).map((k) => (
                            <span key={k} className={`sev-count sev-${k}`} aria-hidden title={`${risks.filter((q) => q.severity === k).length} ${SEVERITY[k].label}`}>
                              {risks.filter((q) => q.severity === k).length}
                            </span>
                          ))}
                          {!risks.length && (
                            <span className="muted small" aria-hidden>
                              No risks
                            </span>
                          )}
                        </span>
                      </button>
                      {isOpen && (
                        <div id={`mi-req-${key}`}>
                {risks.length > 0 && (
                  <ol className="mi-risks" aria-label="Its risks, most severe first">
                    {risks.map((q) => (
                      <li key={q.id}>
                        <button className="mi-risk-row" onClick={() => onOpenRisk(q.id)} title="Open it in What to review">
                          <SeverityBadge s={q.severity} />
                          <span>{riskTitle(q)}</span>
                          {q.where.length > 0 && <span className="mq-reach">{`${q.where.length} ${q.where[0].kind}${q.where.length > 1 ? 's' : ''}`}</span>}
                        </button>
                      </li>
                    ))}
                  </ol>
                )}
                <BackedClaims claims={claims.filter((c) => c.taskId === taskId && (c.claim.status === 'verified' || c.claim.status === 'stale'))} />
                <ol className="mi-grid">
                  {cards.map(({ idea, top, files, swe }) => {
                    const o = OUTCOME[idea.outcome];
                    return (
                      <li key={idea.id}>
                        <button className="mi-item" aria-pressed={picked === idea.id} onClick={() => onPick(idea.id)}>
                          <span className="mi-top">
                            <span className="swe-chip" title={`Why we call it this: ${swe.why}`} style={{ ['--kind' as string]: `var(--w-${swe.task})` }}>
                              <KindIcon kind={swe.task} size={12} /> {DID[swe.task] ?? SWE_TASKS[swe.task]?.label ?? swe.task}
                            </span>
                            {top && (
                              <span className="mi-risk" title={`Worst risk: ${riskTitle(top)}`}>
                                <span className="sr-only">Worst risk: </span>
                                <SeverityBadge s={top.severity} />
                              </span>
                            )}
                          </span>
                          <span className="mi-title">
                            {idea.title} <CertaintyLabel c={certaintyOf(idea.titleSource)} />
                          </span>
                          <span className="mi-line">
                            <span className="mq-todo-k">How it ended:</span>{' '}
                            <span className={`mi-ended tone-text-${o.tone}`}>
                              <span aria-hidden>{OUTCOME_GLYPH[idea.outcome]}</span> {ENDED[idea.outcome]}
                            </span>{' '}
                            Changed {files.length} file{files.length === 1 ? '' : 's'}.
                          </span>
                          <Churn added={idea.files.reduce((n, f) => n + f.added, 0)} removed={idea.files.reduce((n, f) => n + f.removed, 0)} max={maxChurn} />
                        </button>
                      </li>
                    );
                  })}
                </ol>
                        </div>
                      )}
                    </>
                  );
                })()}
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}

/** The claims from a request's summary that the log backs, or backed before a later change: folded, since they need nothing from you. */
function BackedClaims({ claims }: { claims: MergeClaim[] }) {
  const { session: s } = useSession();
  if (!claims.length) return null;
  const stale = claims.filter((c) => c.claim.status === 'stale').length;
  return (
    <details className="mi-claims small">
      <summary>
        Its summary: {claims.length - stale} claim{claims.length - stale === 1 ? '' : 's'} the log backs
        {stale ? `, ${stale} true before a later change` : ''}
      </summary>
      <ul>
        {claims.map((c, i) => {
          const ev = c.claim.eventIds.map((id) => s.byId.get(id)).filter((e) => !!e);
          const last = ev[ev.length - 1];
          return (
            <li key={i}>
              <span className={`badge tone-${RECEIPT[c.claim.status].tone}`}>{RECEIPT[c.claim.status].label}</span> <q>{c.claim.text}</q> {last && <StepChip e={last} />}
            </li>
          );
        })}
      </ul>
    </details>
  );
}

/**
 * The file under the pointer: its name and folder, its worst risk as a word, and what the box can't show (how it
 * changed, the work that last touched it and how that ended, how many risks name it). The box already shows its
 * colour, and its line counts when there is room; the line counts repeat here for boxes too small to hold them.
 */
function FileHover({ f, ideaIndex }: { f: MergeFile | null; ideaIndex: (id: string) => string | undefined }) {
  if (!f) {
    return (
      <div className="mg-hover small" aria-live="polite">
        <span className="muted">Point at or focus a file to see what happened to it.</span>
      </div>
    );
  }
  const parts = f.display.split(/([\\/])/);
  const name = parts.pop() ?? f.display;
  const dir = parts.join('');
  const work = f.ideaId ? ideaIndex(f.ideaId) : undefined;
  const facts = [
    CHANGE[f.change].label,
    f.temporary ? 'created and deleted again' : null,
    f.scripted ? 'changed by a command' : null,
    f.undone ? 'partly undone' : null,
    f.ideaId ? `last changed while ${work ?? 'working'}, ${OUTCOME[f.outcome!].label.toLowerCase()}` : null,
    f.queueIds.length ? `${f.queueIds.length} risk${f.queueIds.length > 1 ? 's' : ''} name it` : null,
  ].filter(Boolean);
  return (
    <div className="mg-hover small" aria-live="polite">
      <div className="mh-top">
        {f.severity && <SeverityBadge s={f.severity} />}
        <span className="mono mh-name">{name}</span>
        {f.change !== 'read' && (
          <span className="mono small">
            <span className="delta-add">+{f.added}</span> <span className="delta-del">−{f.removed}</span>
          </span>
        )}
      </div>
      {dir && <div className="mono muted mh-dir">{dir}</div>}
      <div className="mh-facts">{facts.join(' · ')}</div>
    </div>
  );
}

/** Lines added and removed as two bars on one scale across the cards, so the biggest change stands out at a glance. */
function Churn({ added, removed, max }: { added: number; removed: number; max: number }) {
  const w = (n: number) => `${(n / max) * 100}%`;
  return (
    <span className="mi-churn" role="img" aria-label={`${added} lines added, ${removed} removed`}>
      <span className="mi-churn-bar">
        <i className="a" style={{ width: w(added) }} />
        <i className="r" style={{ width: w(removed) }} />
      </span>
      <span className="mi-churn-n" aria-hidden>
        +{added} −{removed}
      </span>
    </span>
  );
}

const clip = (t: string, n: number) => {
  const x = t.replace(/\s+/g, ' ').trim();
  return x.length > n ? x.slice(0, n - 1) + '…' : x;
};

function Legend({ colorBy }: { colorBy: ColorBy }) {
  const outcomes: Outcome[] = ['verified', 'failed', 'reverted', 'unverified'];
  return (
    <div className="mg-legend small" title="Area: the file’s length at the end, or lines changed when the log doesn’t have the whole file.">
      {colorBy === 'risk' ? (
        <ul aria-label="Fill: the worst risk that names the file">
          {SEVERITIES.map((k) => (
            <li key={k} title={SEVERITY[k].help}>
              <span className={`sw tm-sev-${k}`} aria-hidden /> {SEVERITY[k].label}
            </li>
          ))}
          <li>
            <span className="sw tm-sev-none" aria-hidden /> No risk named
          </li>
        </ul>
      ) : (
        <>
          <ul aria-label="Fill: kind of change">
            {(Object.keys(CHANGE) as ChangeKind[]).map((k) => (
              <li key={k} title={CHANGE[k].help}>
                <span className={`sw chg-${k}`} aria-hidden /> {CHANGE[k].label}
              </li>
            ))}
          </ul>
          <ul aria-label="Outline: outcome of the change that last touched the file">
            {outcomes.map((o) => (
              <li key={o} title={OUTCOME[o].long}>
                <span className={`sw-o out-${o}`} aria-hidden /> <span aria-hidden>{OUTCOME_GLYPH[o]}</span> {OUTCOME[o].label}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function FileTable({ files, lit, ideaIndex }: { files: MergeFile[]; lit: Set<string> | null; ideaIndex: (id: string) => string | undefined }) {
  const sevRank = (f: MergeFile) => (f.severity ? SEVERITIES.indexOf(f.severity) : 9);
  const rows = [...files].sort((a, b) => Number(!!lit && !lit.has(a.path)) - Number(!!lit && !lit.has(b.path)) || sevRank(a) - sevRank(b) || order(a.change) - order(b.change) || b.added + b.removed - (a.added + a.removed));
  return (
    <div className="table-scroll">
      <table className="mg-table">
        <caption className="sr-only">Files the session changed, worst risk first</caption>
        <thead>
          <tr>
            <th scope="col">File</th>
            <th scope="col">Risk</th>
            <th scope="col">Change</th>
            <th scope="col">Lines</th>
            <th scope="col">Last change</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, 80).map((f) => (
            <tr key={f.path} className={lit && !lit.has(f.path) ? 'dim' : undefined}>
              <td>
                <button className="linkish mono" onClick={() => openFile(f.path)}>
                  {f.display}
                </button>
              </td>
              <td>{f.severity ? <SeverityBadge s={f.severity} /> : <span className="muted">none</span>}</td>
              <td>
                {CHANGE[f.change].label}
                {f.temporary ? ' (temporary)' : ''}
                {f.scripted ? ' by a command' : ''}
              </td>
              <td>
                {f.change === 'read' ? (
                  ''
                ) : (
                  <>
                    <span className="delta-add">+{f.added}</span>
                    <span className="delta-del">−{f.removed}</span>
                  </>
                )}
              </td>
              <td>{f.ideaId ? `${ideaIndex(f.ideaId) ?? 'change'}: ${OUTCOME[f.outcome!].label}` : <span className="muted">none</span>}</td>
            </tr>
          ))}
          {rows.length > 80 && (
            <tr>
              <td colSpan={5} className="muted">
                {rows.length - 80} more not shown
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

const order = (c: ChangeKind) => ['deleted', 'added', 'modified', 'read'].indexOf(c);
