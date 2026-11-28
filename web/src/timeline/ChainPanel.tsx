// The step panel: picking a mark on the chain pulls this out from the right. It says what the mark was (the diff, the
// test result or the git command), what the agent said just before it, and where it sits: the request it served, the
// attempt it was part of, the test run that checked it, the marks on either side. The chain stays usable beside it, so
// picking another mark just changes what the panel shows. "Open the full step" opens the step drawer on top.
// Keys: ← → the previous or next mark; Esc closes.
import { useEffect, useRef } from 'react';
import { ChevronLeft, ChevronRight, ExternalLink, X } from 'lucide-react';
import { eventChanges, type Chain, type ChainNode, type Lane } from '@atv/evidence';
import { certaintyOf, OUTCOME, type Session, type TraceEvent } from '@atv/model';
import { CertaintyLabel } from '../components/Certainty.tsx';
import { Diff } from '../components/Diff.tsx';
import { openStep, StepChip } from '../components/StepChip.tsx';
import { offset } from '../lib/format.ts';
import { useSession } from '../lib/load.ts';
import { markColor, markIcon, markText } from './Chain.tsx';

const STEPS_SHOWN = 10;
const OUTPUT_LINES = 40;
const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const base = (p: string) => p.split('/').pop() || p;

export function ChainPanel({ chain, node: n, lanes, onPick, onClose }: { chain: Chain; node: ChainNode; lanes: readonly Lane[]; onPick: (id: string) => void; onClose: () => void }) {
  const { session: s } = useSession();
  const head = useRef<HTMLHeadingElement>(null);
  const i = chain.nodes.findIndex((x) => x.id === n.id);
  const prev = chain.nodes[i - 1];
  const next = chain.nodes[i + 1];
  const evs = n.eventIds.map((id) => s.byId.get(id)).filter((e): e is TraceEvent => !!e);
  const first = evs[0];
  const lane = lanes.find((l) => l.id === n.request) ?? null;
  const I = markIcon(n);

  // focus the panel when it opens, not each time another mark is picked
  useEffect(() => {
    head.current?.focus();
  }, []);

  const where = n.kind === 'tried' ? triedWhere(s, n) : evs.length > 1 ? `Steps ${evs[0].seq + 1}–${evs[evs.length - 1].seq + 1} · ${plural(evs.length, 'step')}` : first ? `Step ${first.seq + 1}${first.ts != null ? ` · ${offset(first.ts, s.startedAt)}` : ''}` : '';

  return (
    <aside className="chain-panel" aria-labelledby="cp-title">
      <header className="drawer-head">
        <span className="cp-icon" style={{ color: markColor(n) }} aria-hidden>
          {I ? <I size={20} /> : <b>{n.label}</b>}
        </span>
        <div className="grow">
          <h2 id="cp-title" ref={head} tabIndex={-1}>
            {n.kind === 'tried' ? 'Tried: ' : ''}
            {n.title}
          </h2>
          <div className="sub">
            {where} <CertaintyLabel c={n.certainty} />
          </div>
        </div>
        <button className="icon-btn" disabled={!prev} onClick={() => prev && onPick(prev.id)} aria-label="Previous mark" title="Previous mark (←)">
          <ChevronLeft size={18} aria-hidden />
        </button>
        <button className="icon-btn" disabled={!next} onClick={() => next && onPick(next.id)} aria-label="Next mark" title="Next mark (→)">
          <ChevronRight size={18} aria-hidden />
        </button>
        <button className="icon-btn" onClick={onClose} aria-label="Close the panel" title="Close (Esc)">
          <X size={18} aria-hidden />
        </button>
      </header>
      <div className="drawer-body">
        <Checks chain={chain} n={n} />
        {n.kind === 'tried' && <Tried s={s} chain={chain} n={n} onPick={onPick} />}
        {first && n.kind !== 'tried' && <Said s={s} e={first} />}
        <Context s={s} chain={chain} n={n} lane={lane} prev={prev} next={next} onPick={onPick} />
        {n.kind !== 'tried' && <What s={s} n={n} evs={evs} />}
        {evs.length > 0 && (
          <section aria-labelledby="cp-steps">
            <h3 id="cp-steps">{evs.length === 1 ? 'The step' : `The ${plural(evs.length, 'step')}`}</h3>
            <div className="around">
              {evs.slice(0, STEPS_SHOWN).map((e) => (
                <div key={e.id}>
                  <StepChip e={e} />
                </div>
              ))}
            </div>
            {evs.length > STEPS_SHOWN && <p className="muted small">And {plural(evs.length - STEPS_SHOWN, 'more step')}.</p>}
            <button className="btn cp-full" onClick={() => openStep(first.id)}>
              <ExternalLink size={14} aria-hidden /> Open the full step
            </button>
          </section>
        )}
      </div>
      <footer className="drawer-foot">
        <span>
          <span className="kbd">←</span> <span className="kbd">→</span> move between marks
        </span>
        <span>
          <span className="kbd">Esc</span> closes
        </span>
      </footer>
    </aside>
  );
}

function triedWhere(s: Session, n: ChainNode): string {
  const c = s.chapters.find((x) => x.id === n.chapterId);
  return c ? `Steps ${c.startSeq + 1}–${c.endSeq + 1} · ${plural(c.files.length, 'file')} · +${n.added} −${n.removed}` : '';
}

/** The checks this mark is part of, with the badge's reason. */
function Checks({ chain, n }: { chain: Chain; n: ChainNode }) {
  const checks = chain.checks.filter((c) => n.checks.includes(c.id));
  if (!checks.length && !n.flag) return null;
  return (
    <section aria-labelledby="cp-checks">
      <h3 id="cp-checks">Worth checking</h3>
      <ul className="cp-checks">
        {n.flag && (
          <li>
            <span className={`badge tone-${n.flag.tone}`}>{n.flag.tone === 'bad' ? '✕' : '!'}</span> {n.flag.text}
          </li>
        )}
        {checks
          .filter((c) => c.title !== n.flag?.text)
          .map((c) => (
            <li key={c.id}>
              {c.title}. <span className="muted">{c.detail}</span> <CertaintyLabel c={c.certainty} />
            </li>
          ))}
      </ul>
    </section>
  );
}

/** What the mark was: its diffs, its test result and output, or its command. */
function What({ s, n, evs }: { s: Session; n: ChainNode; evs: TraceEvent[] }) {
  if (n.kind === 'run' || n.kind === 'build') {
    const e = evs[evs.length - 1];
    const out = (e?.output || '').replace(/\s+$/, '');
    const lines = out.split('\n');
    return (
      <section aria-labelledby="cp-what">
        <h3 id="cp-what">
          {n.kind === 'run' ? 'Test run' : 'Build'} <CertaintyLabel c="Recorded" />
        </h3>
        <p>
          <span className={`badge tone-${n.label === '✓' ? 'good' : 'bad'}`}>{n.label === '✓' ? 'Passed' : 'Failed'}</span> {n.run?.total != null ? `${n.run.passed} passed, ${n.run.failed} failing, ${n.run.total} in all.` : 'The output doesn’t print how many tests ran.'}
        </p>
        {(n.run?.cmd || e?.subtitle) && <pre className="block">{n.run?.cmd || e?.subtitle}</pre>}
        {out && (
          <details>
            <summary>Output{lines.length > OUTPUT_LINES ? ` (last ${OUTPUT_LINES} of ${lines.length} lines)` : ''}</summary>
            <pre className={`block ${n.label === '✓' ? '' : 'err'}`} tabIndex={0}>{lines.slice(-OUTPUT_LINES).join('\n')}</pre>
          </details>
        )}
      </section>
    );
  }
  if (n.lane === 'code') {
    const parts = evs.flatMap((e) => eventChanges(s, e).map((c) => ({ e, c })));
    return (
      <section aria-labelledby="cp-what">
        <h3 id="cp-what">
          {n.kind === 'failed-edit' ? 'The edit that didn’t apply' : `What changed · +${n.added} −${n.removed}`} <CertaintyLabel c={parts.some((p) => p.c.fragment || p.c.approx) ? 'Derived' : 'Recorded'} />
        </h3>
        {n.kind === 'failed-edit' && <pre className="block err">{(evs[0]?.output || 'The log records the edit as failed.').slice(0, 1200)}</pre>}
        {n.undone && <p className="muted small">A later step put this back the way it was, so it isn’t in the final code.</p>}
        {parts.map(({ e, c }, k) => (
          <details key={`${e.id}-${c.path}`} open={k === 0} className="cp-diff">
            <summary>
              <span className="mono">{c.display}</span>
              {c.created && <span className="badge tone-good">New file</span>}
              {c.deleted && <span className="badge tone-bad">Deleted</span>}
              {evs.length > 1 && <span className="muted small">step {e.seq + 1}</span>}
              <span className="cp-delta">
                <span className="delta-add">+{c.added}</span> <span className="delta-del">−{c.removed}</span>
              </span>
            </summary>
            <div className="diff" tabIndex={0} role="group" aria-label={`Changes to ${c.display}`}>{c.lines.length ? <Diff lines={c.lines} maxRows={120} /> : <div className="diff-gap">The log doesn’t record what changed.</div>}</div>
          </details>
        ))}
      </section>
    );
  }
  const e = evs[0];
  const cmd = e?.subtitle;
  return (
    <section aria-labelledby="cp-what">
      <h3 id="cp-what">
        {n.kind === 'look' ? 'What it looked at' : 'What it ran'} <CertaintyLabel c="Recorded" />
      </h3>
      {n.kind === 'look' ? (
        <ul className="cp-files">
          {n.files.slice(0, 20).map((f) => (
            <li key={f} className="mono">
              {f}
            </li>
          ))}
          {n.files.length > 20 && <li className="muted">and {plural(n.files.length - 20, 'more file')}</li>}
        </ul>
      ) : (
        cmd && <pre className="block">{cmd}</pre>
      )}
      {n.files.length > 0 && n.kind !== 'look' && <p className="muted small">It changed {n.files.map(base).join(', ')}.</p>}
    </section>
  );
}

/** What the agent said just before the step (its visible text, or its own note on the call). */
function Said({ s, e }: { s: Session; e: TraceEvent }) {
  const reason = e.reasonIds.map((id) => s.byId.get(id)).find((r) => r?.category === 'message');
  const said = e.purpose || reason?.text;
  return (
    <section aria-labelledby="cp-said">
      <h3 id="cp-said">
        Agent said <CertaintyLabel c={said ? 'Recorded' : 'Unknown'} />
      </h3>
      {said ? <blockquote className="said">{said.replace(/\s+/g, ' ').trim().slice(0, 500)}</blockquote> : <p className="muted">It wrote nothing visible before this step.</p>}
    </section>
  );
}

/** Where the mark sits: its request, the attempt it was part of, the run that checked it, its neighbours. */
function Context({ s, chain, n, lane, prev, next, onPick }: { s: Session; chain: Chain; n: ChainNode; lane: Lane | null; prev?: ChainNode; next?: ChainNode; onPick: (id: string) => void }) {
  const runs = chain.nodes.filter((x) => x.kind === 'run');
  const checkedBy = n.lane === 'code' && n.kind !== 'failed-edit' ? runs.find((r) => r.seq > n.toSeq) : undefined;
  const prevRun = n.kind === 'run' ? [...runs].reverse().find((r) => r.seq < n.seq) : undefined;
  const since = n.kind === 'run' ? chain.nodes.filter((x) => x.lane === 'code' && x.kind !== 'failed-edit' && x.seq > (prevRun?.seq ?? -1) && x.seq < n.seq) : [];
  const chapterId = n.kind === 'tried' ? null : s.byId.get(n.eventIds[0])?.chapterId;
  const attempt = chapterId ? chain.nodes.find((x) => x.chapterId === chapterId) : undefined;
  const file = n.lane === 'code' && n.files.length === 1 ? s.files.find((f) => f.display === n.files[0]) : undefined;
  return (
    <section aria-labelledby="cp-ctx">
      <h3 id="cp-ctx">Around it</h3>
      <dl className="cp-ctx">
        <dt>Request</dt>
        <dd>
          {lane ? (
            <>
              <b>{lane.label}</b> {lane.title} <CertaintyLabel c={lane.certainty} />
            </>
          ) : (
            <span className="muted">Not for any request</span>
          )}
        </dd>
        {attempt && (
          <>
            <dt>Part of</dt>
            <dd>
              <MarkLink n={attempt} onPick={onPick} /> {attempt.outcome && <span className="muted">· {OUTCOME[attempt.outcome].label}</span>} <CertaintyLabel c="Derived" />
            </dd>
          </>
        )}
        {n.lane === 'code' && n.kind !== 'failed-edit' && (
          <>
            <dt>Checked by</dt>
            <dd>
              {checkedBy ? (
                <>
                  <MarkLink n={checkedBy} onPick={onPick} /> <CertaintyLabel c="Derived" />
                </>
              ) : (
                <>
                  <span className="muted">No test ran after it.</span> <CertaintyLabel c="Derived" />
                </>
              )}
            </dd>
          </>
        )}
        {n.kind === 'run' && (
          <>
            <dt>Since the last run</dt>
            <dd>
              {since.length ? (
                <ul className="cp-marks">
                  {since.slice(0, 8).map((x) => (
                    <li key={x.id}>
                      <MarkLink n={x} onPick={onPick} />
                    </li>
                  ))}
                  {since.length > 8 && <li className="muted">and {plural(since.length - 8, 'more change')}</li>}
                </ul>
              ) : (
                <span className="muted">{prevRun ? 'No file changed: the same code ran again.' : 'The first test run.'}</span>
              )}{' '}
              <CertaintyLabel c="Derived" />
            </dd>
          </>
        )}
        {file && file.editCount > 1 && (
          <>
            <dt>This file</dt>
            <dd>
              Changed {plural(file.editCount, 'time')} in the session{file.readIds.length ? `, read ${plural(file.readIds.length, 'time')}` : ''}. <CertaintyLabel c="Recorded" />
            </dd>
          </>
        )}
        <dt>Before</dt>
        <dd>{prev ? <MarkLink n={prev} onPick={onPick} /> : <span className="muted">The first mark</span>}</dd>
        <dt>After</dt>
        <dd>{next ? <MarkLink n={next} onPick={onPick} /> : <span className="muted">The last mark</span>}</dd>
      </dl>
    </section>
  );
}

/** A Tried mark: the agent's stated intention, how it ended, and the marks it made. */
function Tried({ s, chain, n, onPick }: { s: Session; chain: Chain; n: ChainNode; onPick: (id: string) => void }) {
  const c = s.chapters.find((x) => x.id === n.chapterId);
  if (!c) return null;
  const ids = new Set(c.eventIds);
  const marks = chain.nodes.filter((x) => x.kind !== 'tried' && x.eventIds.some((id) => ids.has(id)));
  return (
    <section aria-labelledby="cp-what">
      <h3 id="cp-what">
        What it tried <CertaintyLabel c={certaintyOf(c.titleSource)} />
      </h3>
      {c.trigger && (
        <p className="muted small">
          After: “{c.trigger.slice(0, 240)}” <CertaintyLabel c="Recorded" />
        </p>
      )}
      <p>
        {n.outcome && <span className={`badge tone-${OUTCOME[n.outcome].tone}`}>{OUTCOME[n.outcome].label}</span>} {n.outcome && OUTCOME[n.outcome].long}. <CertaintyLabel c="Derived" />
      </p>
      {marks.length > 0 && (
        <ul className="cp-marks">
          {marks.map((x) => (
            <li key={x.id}>
              <MarkLink n={x} onPick={onPick} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function MarkLink({ n, onPick }: { n: ChainNode; onPick: (id: string) => void }) {
  const I = markIcon(n);
  const at = n.eventIds.length ? n.seq + 1 : Math.ceil(n.seq) + 1;
  return (
    <button className="linkish cp-mark" onClick={() => onPick(n.id)} title={markText(n)}>
      <span className="cp-mark-i" style={{ color: markColor(n) }} aria-hidden>
        {I ? <I size={14} /> : n.label}
      </span>
      {n.kind === 'tried' ? `Tried: ${n.title}` : n.title}
      <span className="muted small"> · step {at}</span>
    </button>
  );
}
