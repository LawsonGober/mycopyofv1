// Code review (#122): the changed files as a treemap, sized by lines changed and tinted by their worst risk (written as
// a word too), with the files that import a change but were never opened beside it. Layers: file → risk → where it
// lands → the step record. Risks are the merge review's queue, with the same severities as the Changes view.
import { useRef } from 'react';
import { SEVERITY, squarify, type MergeFile, type QueueItem, type Severity } from '@atv/evidence';
import { useReview, type Review } from '../views/shared/review.ts';
import { Go, Row, Section, StepRows, type PanelNode } from './Panel.tsx';
import { useWidth } from './util.ts';

const WORD = (sev: Severity | null) => (sev ? SEVERITY[sev].label : 'Nothing flagged');
const TONE = (sev: Severity | null) => (sev ? SEVERITY[sev].tone : 'good');
const base = (p: string) => p.split('/').pop() || p;

export const changedFiles = (r: Review) => r.review.files.filter((f) => f.change !== 'read' && !f.temporary);

/** Files that import a changed file and were never opened (only when the project folder could be scanned). */
export function unopened(r: Review): { dep: string; file: string }[] {
  const out = new Map<string, string>();
  for (const t of r.ev.tasks) for (const u of t.unopened) for (const d of u.dependents) if (!out.has(d)) out.set(d, u.file);
  return [...out].map(([dep, file]) => ({ dep, file }));
}

export function ReviewPage({ selected, open }: { selected: string[]; open: (stack: string[]) => void }) {
  const r = useReview();
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box);
  const files = changedFiles(r);
  const ghosts = unopened(r);
  const W = Math.max(width, 260);
  const H = W < 520 ? 300 : 360;
  const tiles = squarify(
    files.map((f) => ({ f, value: Math.max(f.added + f.removed, 8) })).sort((a, b) => b.value - a.value),
    0,
    0,
    W,
    H,
  );
  const sevs = [...new Set(files.map((f) => f.severity))];
  return (
    <>
      {files.length ? (
        <div className="card pp-viz">
          <div className="pp-tm" ref={box} style={{ height: H }} role="group" aria-label="Changed files, sized by lines changed">
            {width > 0 &&
              tiles.map(({ f, x, y, w, h }) => {
                const small = w < 110 || h < 60;
                return (
                  <button
                    key={f.path}
                    className={`pp-tile tone-${TONE(f.severity)}${small ? ' small' : ''}${selected.includes(`file:${f.path}`) ? ' sel' : ''}`}
                    style={{ left: x, top: y, width: w, height: h }}
                    onClick={() => open([`file:${f.path}`])}
                    title={`${f.display} · ${WORD(f.severity)} · +${f.added} −${f.removed}`}
                  >
                    {w > 64 && h > 34 && <span className="pp-fn">{base(f.display)}</span>}
                    {!small && <span className="pp-sev">{WORD(f.severity)}</span>}
                    <span className="sr-only">
                      {w > 64 && h > 34 ? '' : `${base(f.display)} `}
                      {small ? `${WORD(f.severity)}, ` : ', '}
                      {f.display}, +{f.added} −{f.removed}
                    </span>
                  </button>
                );
              })}
          </div>
          {ghosts.length > 0 && (
            <div className="pp-ghosts">
              <span className="muted small">Import a change, never opened</span>
              {ghosts.map((g) => (
                <button key={g.dep} className={`pp-ghost${selected.includes(`dep:${g.dep}`) ? ' sel' : ''}`} onClick={() => open([`dep:${g.dep}`])} aria-label={`${base(g.dep)}: imports ${g.file}, never opened`}>
                  <span className="mono">{base(g.dep)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <p className="muted">No file changed in this session.</p>
      )}
      <ul className="pp-key">
        {(['critical', 'high', 'medium', 'low', null] as (Severity | null)[])
          .filter((x) => sevs.includes(x))
          .map((x) => (
            <li key={x ?? 'none'}>
              <i className={`sw tone-${TONE(x)}`} /> {WORD(x).toLowerCase()}
            </li>
          ))}
        {ghosts.length > 0 && (
          <li>
            <i className="sw ghost" /> imports a change, never opened
          </li>
        )}
        <li>size: lines changed</li>
      </ul>
      {r.deps.state === 'loading' && <p className="muted small">Scanning the project for files that import the changes…</p>}
    </>
  );
}

export function reviewNode(id: string, push: (id: string) => void, r: Review): PanelNode {
  const [k, ...rest] = id.split(':');
  const key = rest.join(':');
  const files = changedFiles(r);
  if (k === 'file') {
    const f = files.find((x) => x.path === key) as MergeFile | undefined;
    if (!f) return { title: 'Not in this session', body: null };
    const items = f.queueIds.map((q) => r.review.queue.find((x) => x.id === q)).filter((x): x is QueueItem => !!x);
    return {
      title: base(f.display),
      sub: (
        <>
          <span className="mono">{f.display}</span> · {f.change === 'added' ? 'new file' : f.change === 'deleted' ? 'deleted' : 'changed'} · +{f.added} −{f.removed}
        </>
      ),
      body: (
        <>
          <Section title="Risks">
            {items.length ? (
              <ul className="pp-list">
                {items.map((q) => (
                  <Go key={q.id} to={`risk:${q.id}`} push={push} lead={<span className={`pp-sevdot tone-${SEVERITY[q.severity].tone}`}>{SEVERITY[q.severity].label}</span>} title={q.label} detail={q.text} />
                ))}
              </ul>
            ) : (
              <p className="muted">Nothing flagged for this file.</p>
            )}
          </Section>
          <Section title="Changes">
            <StepRows ids={f.editIds} push={push} />
          </Section>
        </>
      ),
    };
  }
  if (k === 'risk') {
    const q = r.review.queue.find((x) => x.id === key);
    if (!q) return { title: 'Not in this session', body: null };
    return {
      title: q.label,
      sub: (
        <>
          {SEVERITY[q.severity].label} · request {q.taskIndex}
        </>
      ),
      body: (
        <>
          <p>{q.text}</p>
          {q.where.length > 0 && (
            <Section title="Where it lands" c={q.certainty}>
              <ul className="pp-list">
                {q.where.map((w, i) =>
                  w.eventIds.length === 1 ? (
                    <Go key={i} to={`step:${w.eventIds[0]}`} push={push} title={w.display} detail={w.why} />
                  ) : w.eventIds.length > 1 ? (
                    <Go key={i} to={`where:${q.id}:${i}`} push={push} title={w.display} detail={w.why} />
                  ) : (
                    <Row key={i} title={w.display} detail={w.why} />
                  ),
                )}
              </ul>
            </Section>
          )}
          {!q.where.length && q.eventIds.length > 0 && (
            <Section title="Steps">
              <StepRows ids={q.eventIds} push={push} />
            </Section>
          )}
        </>
      ),
    };
  }
  if (k === 'where') {
    const [qid, i] = [rest.slice(0, -1).join(':'), Number(rest[rest.length - 1])];
    const q = r.review.queue.find((x) => x.id === qid);
    const w = q?.where[i];
    if (!q || !w) return { title: 'Not in this session', body: null };
    return { title: w.display, sub: w.why, body: <StepRows ids={w.eventIds} push={push} /> };
  }
  if (k === 'dep') {
    const g = unopened(r).find((x) => x.dep === key);
    const f = g && files.find((x) => x.display === g.file);
    const q = r.review.queue.find((x) => x.kind === 'unopened-dependents' && f && x.files.includes(f.path));
    return {
      title: base(key),
      sub: <span className="mono">{key}</span>,
      body: (
        <>
          <p>It imports {g ? base(g.file) : 'a changed file'}, which changed in this session. The agent never opened it, so nothing in the log shows whether it still works.</p>
          <ul className="pp-list">
            {f && <Go to={`file:${f.path}`} push={push} title={base(f.display)} detail="The change it depends on" />}
            {q && <Go to={`risk:${q.id}`} push={push} title={q.label} detail={q.text} />}
          </ul>
        </>
      ),
    };
  }
  return { title: 'Not in this session', body: null };
}
