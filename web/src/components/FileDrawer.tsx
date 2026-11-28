// The file drawer (from Retrace's Code view and WhyPanel): one file, every version the agent produced, and why each
// one happened. Opened from the Merge view's codebase map (`?file=` in the URL); a step chip inside it opens the step
// drawer on top, and closing that returns here. ←/→ (or j/k) walk the versions; Esc closes.
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { basename } from '@atv/ingest';
import { CHANGE, checkTools, eventChanges, lineDiff, splitLines } from '@atv/evidence';
import { certaintyOf, OUTCOME, type FileVersion } from '@atv/model';
import { offset, typingIn } from '../lib/format.ts';
import { useSession } from '../lib/load.ts';
import { navigate, parseHash } from '../lib/router.ts';
import { useReview } from '../views/shared/review.ts';
import { CertaintyLabel } from './Certainty.tsx';
import { Diff } from './Diff.tsx';
import { StepChip } from './StepChip.tsx';
import '../views/shared/panels.css';
import './file-drawer.css';

const KIND: Record<FileVersion['kind'], string> = { baseline: 'Before the agent', create: 'Created', write: 'Rewrote', edit: 'Edited', delete: 'Deleted', shell: 'Changed by a command', between: 'Changed between sessions', disk: 'On disk now' };

/** The version each file was last left on, so closing a step drawer on top returns to the same place. */
const lastVersion = new Map<string, number>();

function close() {
  const r = parseHash(location.hash);
  if (r.page === 'session') navigate({ ...r, file: null });
}

export function FileDrawer({ path }: { path: string }) {
  const { session: s } = useSession();
  const { review, deps } = useReview();
  const f = s.files.find((x) => x.path === path);
  const mf = review.files.find((x) => x.path === path);
  const panel = useRef<HTMLElement>(null);
  const last = f ? f.versions.length - 1 : 0;
  const [v, setV] = useState(() => Math.min(last, lastVersion.get(path) ?? last));
  useEffect(() => void lastVersion.set(path, v), [path, v]);

  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    return () => back?.focus?.();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typingIn(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowRight' || e.key === 'j') setV((x) => Math.min(last, x + 1));
      else if (e.key === 'ArrowLeft' || e.key === 'k') setV((x) => Math.max(0, x - 1));
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [last]);

  const display = mf?.display ?? f?.display ?? path;
  const ver = f?.versions[v];
  const prev = f && v > 0 ? f.versions[v - 1] : undefined;
  const e = ver?.eventId ? s.byId.get(ver.eventId) : undefined;
  const ch = e ? eventChanges(s, e).find((c) => c.path === path) : undefined;
  const lines = ch?.lines.length ? ch.lines : ver && ver.kind !== 'baseline' && prev?.content != null && ver.content != null ? lineDiff(prev.content, ver.content) : [];
  const reason = e?.reasonIds.map((id) => s.byId.get(id)).find((r) => r?.category === 'message');
  const said = e?.purpose || reason?.text;
  const chapter = ver?.chapterId ? s.chapters.find((c) => c.id === ver.chapterId) : undefined;
  const idea = ver?.ideaId ? s.ideas.find((i) => i.id === ver.ideaId) : undefined;
  const ct = checkTools(s);
  const nextCheck = ver && ver.kind !== 'baseline' ? s.events.find((x) => x.seq > ver.seq && ct.isCheck(x)) : undefined;
  const changedAgain = ver && nextCheck ? f!.versions.find((x) => x.v > ver.v && x.seq < nextCheck.seq) : undefined;
  const reads = (f?.readIds ?? []).map((id) => s.byId.get(id)).filter((x) => !!x);
  const firstEdit = f?.versions.find((x) => x.kind !== 'baseline');
  const readBefore = reads.filter((r) => firstEdit && r!.seq < firstEdit.seq).length;
  const importers = deps.state === 'ready' ? (deps.deps.byFile[display] ?? null) : null;
  const queue = review.queue.filter((q) => mf?.queueIds.includes(q.id));

  return (
    <>
      <div className="drawer-scrim" onClick={close} aria-hidden />
      <aside className="drawer" role="dialog" aria-modal="true" aria-labelledby="fd-title" ref={panel} tabIndex={-1}>
        <header className="drawer-head">
          <div className="grow">
            <h2 id="fd-title" className="mono">
              {basename(display)}
            </h2>
            <div className="sub">
              {display}
              {mf && ` · ${CHANGE[mf.change].label}${mf.change !== 'read' ? ` +${mf.added} −${mf.removed}` : ''}`}
              {f && ` · ${f.versions.filter((x) => x.kind !== 'baseline').length} version${f.versions.length === 2 ? '' : 's'}`}
            </div>
          </div>
          {f && f.versions.length > 1 && (
            <>
              <button className="icon-btn" disabled={v === 0} onClick={() => setV(v - 1)} aria-label="Previous version">
                <ChevronLeft size={18} aria-hidden />
              </button>
              <button className="icon-btn" disabled={v === last} onClick={() => setV(v + 1)} aria-label="Next version">
                <ChevronRight size={18} aria-hidden />
              </button>
            </>
          )}
          <button className="icon-btn" onClick={close} aria-label="Close file">
            <X size={18} aria-hidden />
          </button>
        </header>
        <div className="drawer-body">
          {!f || !ver ? (
            <p className="muted">This session has no history for that file.</p>
          ) : (
            <>
              <section aria-labelledby="fd-v">
                <h3 id="fd-v">
                  Versions <CertaintyLabel always c="Derived" />
                </h3>
                <ol className="fd-versions">
                  {f.versions.map((x) => (
                    <li key={x.v}>
                      <button aria-pressed={x.v === v} onClick={() => setV(x.v)} className={x.deadEnd ? 'dead' : undefined}>
                        <span className="fd-vn">v{x.v}</span> {KIND[x.kind]}
                        {x.kind !== 'baseline' && <span className="muted"> · step {x.seq + 1}</span>}
                        {x.deadEnd && <span className="badge tone-warn">Undone later</span>}
                        {x.revertOf != null && <span className="badge tone-warn">Back to v{x.revertOf}</span>}
                      </button>
                    </li>
                  ))}
                </ol>
              </section>

              <section aria-labelledby="fd-change">
                <h3 id="fd-change">
                  {ver.kind === 'baseline' ? 'Before the agent changed it' : `v${v}: ${KIND[ver.kind]}`} <CertaintyLabel always c={ver.approx || ch?.fragment || ch?.approx ? 'Derived' : 'Recorded'} />
                </h3>
                {e && (
                  <p className="small">
                    <StepChip e={e} /> {e.ts != null && <span className="muted">{offset(e.ts, s.startedAt)}</span>}
                  </p>
                )}
                {ver.kind === 'baseline' ? (
                  ver.content != null ? (
                    <p className="muted">The log has the whole file as it was: {splitLines(ver.content).length} lines.</p>
                  ) : (
                    <p className="muted">The log doesn’t have the file as it was before the agent changed it.</p>
                  )
                ) : lines.length ? (
                  <div className="diff">
                    <Diff lines={lines} maxRows={200} />
                  </div>
                ) : (
                  <p className="muted">The log doesn’t record what this version changed{ver.sideEffect || ver.kind === 'shell' ? ': a command changed it' : ''}.</p>
                )}
                {(ch?.fragment || ver.fragment) && <p className="muted small">Only the changed snippet is known; line numbers are relative to it.</p>}
                {ver.approx && <p className="muted small">Rebuilt from a shell command, so it may not be exact.</p>}
              </section>

              {ver.kind !== 'baseline' && (
                <section aria-labelledby="fd-why">
                  <h3 id="fd-why">Why it changed</h3>
                  <dl className="fd-why">
                    <dt>
                      Agent said <CertaintyLabel always c={said ? 'Recorded' : 'Unknown'} />
                    </dt>
                    <dd>
                      {said ? (
                        <>
                          <blockquote className="said">{clip(said, 500)}</blockquote>
                          {reason && <StepChip e={reason} label={`step ${reason.seq + 1}`} />}
                        </>
                      ) : (
                        <span className="muted">Nothing visible before this edit.</span>
                      )}
                    </dd>
                    {(idea || chapter) && (
                      <>
                        <dt>
                          Serving <CertaintyLabel always c="Inferred" />
                        </dt>
                        <dd>
                          {idea && (
                            <p>
                              Idea {idea.index}: {idea.title} <span className={`badge tone-${OUTCOME[idea.outcome].tone}`}>{OUTCOME[idea.outcome].label}</span> <CertaintyLabel always c={certaintyOf(idea.titleSource)} />
                            </p>
                          )}
                          {chapter && chapter.title !== idea?.title && <p className="muted">Chapter: {chapter.title}</p>}
                        </dd>
                      </>
                    )}
                    <dt>
                      Proof <CertaintyLabel always c="Recorded" />
                    </dt>
                    <dd>
                      {nextCheck ? (
                        <>
                          Next check: <span className={`badge ${ct.ok(nextCheck) ? 'tone-good' : 'tone-bad'}`}>{ct.ok(nextCheck) ? 'Passed' : 'Failed'}</span> <StepChip e={nextCheck} />
                          {changedAgain && <p className="muted small">The file changed again (v{changedAgain.v}) before that check, so it checked a later version.</p>}
                        </>
                      ) : (
                        <>
                          <span className="badge tone-neutral">No check</span> No test or build ran after this version.
                        </>
                      )}
                      <p className="muted small">
                        Which tests cover this file: <CertaintyLabel always c="Unknown" />
                      </p>
                    </dd>
                  </dl>
                </section>
              )}

              <section aria-labelledby="fd-looked">
                <h3 id="fd-looked">
                  Looked at <CertaintyLabel always c="Recorded" />
                </h3>
                <p>
                  {f.created
                    ? `The agent created it in this session${reads.length ? `, then read it ${reads.length} time${reads.length > 1 ? 's' : ''}` : ''}.`
                    : `${reads.length ? `Read ${reads.length} time${reads.length > 1 ? 's' : ''}` : 'Never read'}${firstEdit && reads.length ? `, ${readBefore} before the first change` : ''}${firstEdit && !readBefore ? '. Changed without being read first' : ''}.`}
                </p>
                {reads.length > 0 && (
                  <div className="chip-row">
                    {reads.slice(0, 8).map((r) => (
                      <StepChip key={r!.id} e={r!} />
                    ))}
                    {reads.length > 8 && <span className="muted small">+{reads.length - 8} more</span>}
                  </div>
                )}
                {mf && mf.change !== 'read' && !mf.isTest && (
                  <p className="small">
                    Files that import it:{' '}
                    {importers ? (
                      importers.length ? (
                        <>
                          {importers.length} <CertaintyLabel always c="Derived" />: {importers.slice(0, 8).map((d, i) => (
                            <span key={d}>
                              {i ? ', ' : ''}
                              <span className="mono">{d}</span>
                            </span>
                          ))}
                          {importers.length > 8 ? ` and ${importers.length - 8} more` : ''}
                        </>
                      ) : (
                        <>
                          none found <CertaintyLabel always c="Derived" />
                        </>
                      )
                    ) : (
                      <CertaintyLabel always c="Unknown" />
                    )}
                  </p>
                )}
              </section>

              {queue.length > 0 && (
                <section aria-labelledby="fd-q">
                  <h3 id="fd-q">In the review queue</h3>
                  <ul className="fd-queue">
                    {queue.map((q) => (
                      <li key={q.id}>
                        <span className="badge">Weight {q.weight}</span> {q.label} <span className="muted small">(request {q.taskIndex})</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}
        </div>
        <footer className="drawer-foot">
          <span>
            <span className="kbd">←</span> <span className="kbd">→</span> or <span className="kbd">j</span> <span className="kbd">k</span> move between versions
          </span>
          <span>
            <span className="kbd">Esc</span> closes
          </span>
        </footer>
      </aside>
    </>
  );
}

const clip = (t: string, n: number) => {
  const x = t.replace(/\s+/g, ' ').trim();
  return x.length > n ? x.slice(0, n - 1) + '…' : x;
};
