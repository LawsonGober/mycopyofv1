// One issue's progress on one axis: when it passed last, every time it failed or you reported it, each attempt at a
// fix and whether it worked, your reply, and how long each of the agent's hypotheses lasted. The axis is the session's
// steps, zoomed to the stretch this issue covers. Every marker opens its step.
import { useLayoutEffect, useRef, useState } from 'react';
import type { CauseProblem } from '@atv/evidence';
import type { Session } from '@atv/model';
import { openStep } from '../../components/StepChip.tsx';
import { cx } from '../../lib/format.ts';
import { HYPOTHESIS } from './terms.ts';

interface Mark {
  key: string;
  at: number;
  glyph: string;
  tone: 'good' | 'warn' | 'bad' | 'neutral' | 'info';
  label: string;
  onClick: () => void;
  count?: number;
}
interface Bar {
  key: string;
  from: number;
  to: number;
  tone: 'good' | 'warn' | 'bad' | 'neutral' | 'info';
  text: string;
  label: string;
  hatched?: boolean;
  onClick: () => void;
}

const SEVERITY = { bad: 0, warn: 1, info: 2, neutral: 3, good: 4 } as const;

/** Marks closer than `gap` (in % of the axis) merge into one, so markers never sit on top of each other. The merged
 *  marker keeps the most severe tone and its glyph. */
function cluster(marks: Mark[], pos: (s: number) => number, gap = 2.6): Mark[] {
  const out: Mark[] = [];
  for (const m of [...marks].sort((a, b) => a.at - b.at)) {
    const last = out.at(-1);
    if (last && pos(m.at) - pos(last.at) < gap) {
      last.count = (last.count ?? 1) + 1;
      last.label = `${last.label}; ${m.label}`;
      if (SEVERITY[m.tone] < SEVERITY[last.tone]) (last.tone = m.tone), (last.glyph = m.glyph), (last.key = m.key), (last.onClick = m.onClick);
    } else out.push({ ...m });
  }
  return out;
}

export function FailureTimeline({ p, s }: { p: CauseProblem; s: Session }) {
  // Merge markers closer than one marker's width, measured on the real track so narrow screens never stack them.
  const plotRef = useRef<HTMLDivElement>(null);
  const [trackPx, setTrackPx] = useState(600);
  useLayoutEffect(() => {
    const el = plotRef.current?.querySelector('.cv-tl-track');
    if (!el) return;
    setTrackPx(el.clientWidth || 600);
    const ro = new ResizeObserver(([entry]) => setTrackPx(entry.contentRect.width || 600));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const gap = (30 / Math.max(200, trackPx)) * 100;
  const t = p.thread;
  const step = (seq: number) => `step ${seq + 1}`;
  const nextSeq = p.next ? s.byId.get(p.next.eventId)?.seq : undefined;
  // The stretch worth showing: the last pass (or first failure) to your reply after the fix.
  const points = [
    t.lastGood?.seq,
    ...t.occurrences.map((o) => o.seq),
    t.fixedAt?.seq,
    ...p.attempts.flatMap((a) => [a.seqFrom, a.seqTo]),
    ...(p.fix ? p.fix.eventIds.map((id) => s.byId.get(id)?.seq) : []),
    ...(t.kind === 'reported' ? (p.chain.find((c) => c.step === 'after')?.eventIds ?? []).map((id) => s.byId.get(id)?.seq) : []),
    nextSeq,
    ...p.theories.flatMap((th) => [th.first, th.last]),
  ].filter((x): x is number => typeof x === 'number' && x >= 0);
  const last = s.events.length - 1;
  const lo0 = Math.min(...points);
  const hi0 = Math.max(...points);
  const pad = Math.max(2, Math.round((hi0 - lo0) * 0.06));
  const lo = Math.max(0, lo0 - pad);
  const hi = Math.min(last, Math.max(hi0 + pad, lo + 10));
  const pos = (seq: number) => ((Math.min(hi, Math.max(lo, seq)) - lo) / Math.max(1, hi - lo)) * 100;
  const open = (id: string | undefined) => id && openStep(id);
  const what = t.kind === 'reported' ? 'Reported' : t.kind === 'runtime' ? 'Crashed' : 'Failed';

  // ── lane 1: runs (or reports) ──
  const runs: Mark[] = t.occurrences.map((o, i) => ({ key: `f${o.seq}`, at: o.seq, glyph: '✕', tone: 'bad', label: `${what} at ${step(o.seq)}${i === 0 ? ' (first time)' : ''}`, onClick: () => open(o.eventId) }));
  if (t.lastGood && t.lastGood.seq >= lo) runs.push({ key: 'good', at: t.lastGood.seq, glyph: '✓', tone: 'good', label: `Last passing run, ${step(t.lastGood.seq)}${t.lastGood.how === 'other' ? ' (a different check)' : ''}`, onClick: () => open(t.lastGood!.eventId) });
  if (t.fixedAt) runs.push({ key: 'pass', at: t.fixedAt.seq, glyph: '✓', tone: 'good', label: `Passes again at ${step(t.fixedAt.seq)}`, onClick: () => open(t.fixedAt!.eventId) });
  // For a reported bug, the checks the agent ran after its fix are how it was re-checked: mark them too.
  const afterLink = t.kind === 'reported' ? p.chain.find((c) => c.step === 'after' && c.state !== 'none') : undefined;
  for (const id of afterLink?.eventIds ?? []) {
    const ev = s.byId.get(id);
    if (!ev) continue;
    const ok = afterLink!.state === 'pass';
    runs.push({ key: `chk${ev.seq}`, at: ev.seq, glyph: ok ? '✓' : '✕', tone: ok ? 'good' : 'bad', label: `The agent’s check ${ok ? 'passed' : 'failed'} after its fix, ${step(ev.seq)}`, onClick: () => open(id) });
  }
  if (p.next && nextSeq !== undefined)
    runs.push({
      key: 'next',
      at: nextSeq,
      glyph: '“',
      tone: p.next.kind === 'pushback' ? 'bad' : p.next.kind === 'confirm' ? 'good' : 'neutral',
      label: `Your next message, ${step(nextSeq)}${p.next.kind === 'pushback' ? ': still not right' : p.next.kind === 'confirm' ? ': it works' : ''}`,
      onClick: () => open(p.next!.eventId),
    });

  // ── lane 2: code changes between failures ──
  const changes: Bar[] = p.attempts.map((a, i) => {
    const isFix = a.worked;
    const testOnly = isFix && !!p.fix?.testOnly;
    const weakened = isFix && (p.fix?.weakened.length ?? 0) > 0;
    const files = a.files.map((f) => f.display.split('/').pop()).join(', ');
    return {
      key: `a${i}`,
      from: a.seqFrom,
      to: Math.max(a.seqTo, a.seqFrom + 1),
      tone: !isFix ? 'warn' : weakened ? 'bad' : testOnly ? 'warn' : 'good',
      hatched: testOnly || weakened,
      text: isFix ? 'Fix' : `Try ${i + 1}`, // hatching (see the legend) and the checklist below say what kind of fix
      label: `${isFix ? 'The fix' : `Attempt ${i + 1}, didn’t fix it`}: ${files || 'no files'} (${step(a.seqFrom)}–${step(a.seqTo)})`,
      onClick: () => open(a.eventIds[0]),
    };
  });

  // The fix for a reported bug (code changed after your last report) isn't one of the attempts between reports: draw
  // it too, so the lane agrees with the tracker's "Fix attempted".
  const fixSeqs = p.fix ? p.fix.eventIds.map((id) => s.byId.get(id)?.seq).filter((x): x is number => x !== undefined) : [];
  if (p.fix && fixSeqs.length && !p.attempts.some((a) => a.worked || a.eventIds.some((id) => p.fix!.eventIds.includes(id)))) {
    const weakened = p.fix.weakened.length > 0;
    const files = p.fix.files.map((f) => f.display.split('/').pop()).join(', ');
    const from = Math.min(...fixSeqs);
    const to = Math.max(...fixSeqs);
    changes.push({
      key: 'fix',
      from,
      to: Math.max(to, from + 1),
      tone: weakened ? 'bad' : p.fix.testOnly ? 'warn' : 'good',
      hatched: weakened || p.fix.testOnly,
      text: 'Fix',
      label: `The fix: ${files || 'no files'} (${step(from)}–${step(to)})`,
      onClick: () => open(p.fix!.eventIds[0]),
    });
  }

  // ── lane 3: the agent's hypotheses ──
  const ideas: Bar[] = p.theories.map((th) => {
    const h = HYPOTHESIS[th.status];
    return {
      key: th.id,
      from: th.first,
      to: Math.max(th.last, th.first + 1),
      tone: h.tone,
      text: h.glyph,
      label: `${th.id}: “${th.name}” (${h.label})`,
      onClick: () => open(th.quotes[0]?.eventId),
    };
  });

  const lanes: { name: string; marks?: Mark[]; bars?: Bar[] }[] = [
    { name: t.kind === 'reported' ? (afterLink ? 'Reports & checks' : 'Your reports') : t.kind === 'runtime' ? 'Crashes' : 'Test runs', marks: cluster(runs, pos, gap) },
    { name: 'Code changes', bars: changes },
    ...(ideas.length ? [{ name: 'Agent’s hypotheses', bars: ideas }] : []),
  ];
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(lo + f * (hi - lo)));

  return (
    <>
      <div className="cv-tl-scroll">
        <div className="cv-tl-plot" ref={plotRef}>
          <div className="cv-tl-axis" aria-hidden="true">
            <span />
            <div>
              {ticks.map((x, i) => (
                <span key={i} style={{ left: `${pos(x)}%` }}>
                  step {x + 1}
                </span>
              ))}
            </div>
          </div>
          {lanes.map((l) => (
            <div className="cv-tl-lane" role="group" aria-label={l.name} key={l.name}>
              <span className="cv-tl-name">{l.name}</span>
              <div className="cv-tl-track">
                <i className="cv-tl-rail" aria-hidden="true" />
                {ticks.map((x, i) => (
                  <i key={i} className="cv-tl-grid" style={{ left: `${pos(x)}%` }} aria-hidden="true" />
                ))}
                {l.bars?.map((b) => (
                  <button
                    key={b.key}
                    className={cx('cv-tl-bar', `tone-${b.tone}`, b.hatched && 'hatched')}
                    style={{ left: `${pos(b.from)}%`, width: `${Math.max(0, pos(b.to) - pos(b.from))}%` }}
                    title={b.label}
                    onClick={b.onClick}
                  >
                    <span aria-hidden="true">{b.text}</span>
                    <span className="sr-only">{b.label}</span>
                  </button>
                ))}
                {l.marks?.map((m) => (
                  <button
                    key={m.key}
                    className={cx('cv-tl-mark', `tone-${m.tone}`)}
                    style={{ left: `${pos(m.at)}%` }}
                    title={m.label}
                    onClick={m.onClick}
                  >
                    <span aria-hidden="true">{m.glyph}</span>
                    <span className="sr-only">{(m.count ?? 1) > 1 ? `${m.count} events: ${m.label}` : m.label}</span>
                    {(m.count ?? 1) > 1 && (
                      <b className="cv-tl-count" aria-hidden="true">
                        {m.count}
                      </b>
                    )}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="cv-tl-legend" aria-hidden="true">
        <span><i className="cv-tl-mark static tone-bad">✕</i>{t.kind === 'reported' ? 'Reported' : 'Failed'}</span>
        <span><i className="cv-tl-mark static tone-good">✓</i>Passed</span>
        {changes.some((c) => c.tone === 'warn' && !c.hatched) && <span><i className="cv-tl-bar static tone-warn" />Change that didn’t fix it</span>}
        {changes.some((c) => c.tone === 'good') && <span><i className="cv-tl-bar static tone-good" />Fix (code)</span>}
        {changes.some((c) => c.hatched) && <span><i className="cv-tl-bar static tone-bad hatched" />Fix that changed a test</span>}
        {p.next && <span><i className="cv-tl-mark static tone-neutral">“</i>Your reply</span>}
        {ideas.length > 0 && <span><i className="cv-tl-mark static tone-warn">?</i>Agent’s guess (✓ led to the fix, ✕ didn’t, ? untested)</span>}
      </div>
    </>
  );
}
