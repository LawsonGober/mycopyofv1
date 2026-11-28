// Debugging (#121): bug lifelines for the problems the code may still have at the end of the session: a check still
// failing, one that passes only after a test edit, a bug you reported that nothing confirms is fixed. Failures the
// agent fixed with a code change while it worked are left out (one button brings them back).
//
//   ┌ the request it came up in ──────┐ ┌ bands: the requests ────────────────────────────────────────┐
//   │ “what the agent said it was     │ │ ‒ ‒ ✎ ‒ ‒ ⚠━━━━━━━⚒━━━━━━⚗ • • • • • • • •                   │
//   │  doing” · how it ends           │ │ (state over time; a mark for every action that touched it)  │
//   └─────────────────────────────────┘ └─────────────────────────────────────────────────────────────┘
//
// The labels are the developer's request and the agent's own words; the command or message that failed is one layer
// down. Layers: bug → one action → its steps → the step record. The model is bugLines (@atv/evidence taskpages.ts).
import { useMemo, useRef, useState } from 'react';
import { FlaskConical, MessageSquare, Pencil, TriangleAlert, Undo2, Wrench, type LucideIcon } from 'lucide-react';
import { BUG_END, bugLines, dominantKind, EFFECT, requestLanes, type BugLine, type BugModel, type BugState, type EffectKind } from '@atv/evidence';
import { CertaintyLabel } from '../components/Certainty.tsx';
import { useSession } from '../lib/load.ts';
import { sessionErrors, useReview } from '../views/shared/review.ts';
import { kindColor, useWork } from '../views/shared/work.tsx';
import { Glyph, Go, Section, StepRows, type PanelNode } from './Panel.tsx';
import { useWidth } from './util.ts';

const ICON: Record<EffectKind, LucideIcon> = { intro: Pencil, missed: FlaskConical, surfaced: TriangleAlert, tried: Wrench, undone: Undo2, masked: FlaskConical, fixed: Pencil, claim: MessageSquare };
const DASHED = new Set<EffectKind>(['missed', 'undone', 'tried']);
const TONE = { yes: 'good', weak: 'warn', no: 'bad', unknown: 'neutral', na: 'neutral' } as const;

const models = new WeakMap<object, BugModel>();

export function useBugModel(): BugModel {
  const { session: s, story, claude } = useSession();
  const { ev } = useReview();
  const work = useWork();
  return useMemo(() => {
    let m = models.get(ev);
    if (!m) {
      const lanes = requestLanes(s, story, work, claude.state === 'done' ? claude.profile.asks : []);
      models.set(ev, (m = bugLines(s, story, sessionErrors(s, story), ev, lanes)));
    }
    return m;
  }, [s, story, ev, work, claude]);
}

/** A mark: the action's icon in a circle toned by what it did; dashed when it left the bug as it was. */
export function EffectMark({ k, size = 22 }: { k: EffectKind; size?: number }) {
  const I = ICON[k];
  return (
    <span className={`pp-fx tone-${EFFECT[k].tone}${DASHED.has(k) ? ' dashed' : ''}`} style={{ width: size, height: size }} aria-hidden>
      <I size={Math.round(size * 0.58)} />
    </span>
  );
}

const STROKE: Record<BugState, { color: string; width: number; dash?: string }> = {
  latent: { color: 'var(--neutral-fg)', width: 2, dash: '2 5' },
  failing: { color: 'var(--bad-fg)', width: 5 },
  masked: { color: 'var(--warn-fg)', width: 5, dash: '1 7' },
  fixed: { color: 'var(--good-fg)', width: 2.5 },
};
const STATE_WORD: Record<BugState, string> = { latent: 'there, not yet seen', failing: 'failing', masked: 'passing after a test edit', fixed: 'fixed' };

const ROW_H = 76;

export function DebugPage({ selected, open }: { selected: string[]; open: (stack: string[]) => void }) {
  const { session: s, story } = useSession();
  const work = useWork();
  const m = useBugModel();
  const [showFixed, setShowFixed] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box);
  const lines = showFixed ? [...m.lines, ...m.fixedAlong] : m.lines;
  if (!m.lines.length && !m.fixedAlong.length) return <p className="muted">No check is failing, nothing crashed and no bug you reported is open in this session.</p>;

  const inner = width - 32; // the card's padding
  const narrow = inner < 700;
  const labelW = narrow ? 0 : Math.min(320, Math.max(220, inner * 0.32));
  const W = Math.max(narrow ? 520 : 360, inner - labelW - (narrow ? 0 : 16) - 4);
  const inferred = lines.some((b) => b.request.certainty === 'Inferred');
  const N = Math.max(1, s.events.length - 1);
  const x = (seq: number) => 14 + (seq / N) * (W - 28);
  const req = story.tasks.filter((t) => !t.answerOnly);
  const bands = (h: number, labels: boolean) =>
    req.map((t, i) => {
      const k = work.labelled ? dominantKind(work, t.eventIds) : null;
      const xa = x(t.startSeq);
      const xb = x(t.endSeq);
      return (
        <g key={t.id}>
          <rect x={xa} y={0} width={Math.max(1, xb - xa - 2)} height={h} fill={k ? `color-mix(in srgb, ${kindColor(k)} 8%, transparent)` : i % 2 ? 'var(--surface-3)' : 'transparent'} />
          {labels && xb - xa > 22 && (
            <text x={xa + 4} y={14} className="pp-band">
              {t.index}
            </text>
          )}
          <title>{`Request ${t.index}: ${t.title}`}</title>
        </g>
      );
    });
  const states = new Set(lines.flatMap((b) => b.segs.map((g) => g.state)));
  const kinds = [...new Set(lines.flatMap((b) => b.effects.map((e) => e.kind)))];

  return (
    <>
      {m.lines.length === 0 && !showFixed ? (
        <p className="muted">Nothing is still failing at the end of the session.</p>
      ) : (
        <div className={`card pp-viz${narrow ? ' pp-scroll' : ''}`} ref={box} tabIndex={narrow ? 0 : undefined} role={narrow ? 'region' : undefined} aria-label={narrow ? 'Bug lifelines, scroll sideways' : undefined}>
          <div className={`pp-bl${narrow ? ' narrow' : ''}`} style={{ ['--lw' as string]: `${labelW}px`, width: narrow ? W : undefined }}>
            {!narrow && <span className="pp-bl-head">Request{inferred && <CertaintyLabel c="Inferred" />}</span>}
            <div className="pp-bl-scroll">
              <svg width={W} height={20} aria-hidden>
                {bands(20, true)}
              </svg>
            </div>
            {lines.map((b) => (
              <BugRow key={b.id} b={b} x={x} W={W} bands={bands} selected={selected} open={open} narrow={narrow} />
            ))}
            {!narrow && <span />}
            <div className="pp-bl-scroll">
              <svg width={W} height={18} aria-hidden>
                {[0, Math.round(N / 2), N].map((st) => (
                  <text key={st} x={x(st)} y={13} textAnchor={st === 0 ? 'start' : st === N ? 'end' : 'middle'} className="pp-tick">
                    step {st + 1}
                  </text>
                ))}
              </svg>
            </div>
          </div>
        </div>
      )}
      <ul className="pp-key">
        {(['latent', 'failing', 'masked', 'fixed'] as BugState[])
          .filter((st) => states.has(st))
          .map((st) => (
            <li key={st}>
              <svg width={30} height={10} aria-hidden>
                <line x1={3} x2={27} y1={5} y2={5} stroke={STROKE[st].color} strokeWidth={STROKE[st].width} strokeDasharray={STROKE[st].dash} strokeLinecap="round" />
              </svg>
              {STATE_WORD[st]}
            </li>
          ))}
      </ul>
      {kinds.length > 0 && (
        <ul className="pp-key">
          {kinds.map((k) => (
            <li key={k}>
              <EffectMark k={k} size={20} /> {EFFECT[k].label.toLowerCase()}
            </li>
          ))}
        </ul>
      )}
      {m.fixedAlong.length > 0 && (
        <button className="btn pp-more" aria-pressed={showFixed} onClick={() => setShowFixed(!showFixed)}>
          {showFixed ? 'Hide' : 'Show'} {m.fixedAlong.length === 1 ? 'the problem' : `the ${m.fixedAlong.length} problems`} fixed while it worked
        </button>
      )}
    </>
  );
}

function BugRow({ b, x, W, bands, selected, open, narrow }: { b: BugLine; x: (seq: number) => number; W: number; bands: (h: number, labels: boolean) => React.ReactNode; selected: string[]; open: (stack: string[]) => void; narrow: boolean }) {
  const end = BUG_END[b.end];
  const id = `bug:${b.id}`;
  const y = ROW_H / 2;
  return (
    <>
      <button className={`pp-bl-label${selected.includes(id) ? ' sel' : ''}`} onClick={() => open([id])}>
        <span className="pp-bl-req">
          {b.request.index > 0 && <span className="pp-n">{b.request.index}</span>} {b.request.title}
        </span>
        <span className="pp-bl-aim">“{b.aim.text}”</span>
        <span className={`pp-bl-end tone-${TONE[end.mark]}`}>
          <Glyph m={end.mark} /> {end.label}
          {b.certainty === 'Unknown' && <CertaintyLabel c="Unknown" />}
        </span>
      </button>
      <div className="pp-bl-scroll">
        <svg width={W} height={narrow ? ROW_H - 16 : ROW_H} role="group" aria-label={`What happened to it over the session: ${end.label}`}>
          {bands(narrow ? ROW_H - 16 : ROW_H, false)}
          {b.segs.map((g, j) => {
            const st = STROKE[g.state];
            return <line key={j} x1={x(g.from)} x2={x(g.to)} y1={narrow ? y - 8 : y} y2={narrow ? y - 8 : y} stroke={st.color} strokeWidth={st.width} strokeDasharray={st.dash} strokeLinecap="round" />;
          })}
          {b.effects.map((e, j) => {
            const fid = `fx:${b.id}:${j}`;
            const I = ICON[e.kind];
            const cy = narrow ? y - 8 : y;
            const label = `Step ${e.seq + 1}: ${EFFECT[e.kind].label}. ${e.detail}`;
            const tone = EFFECT[e.kind].tone;
            return (
              <g key={j} className={`pp-mk${selected.includes(fid) ? ' sel' : ''}`} role="button" tabIndex={0} aria-label={label} onClick={() => open([id, fid])} onKeyDown={(ev) => (ev.key === 'Enter' || ev.key === ' ') && (ev.preventDefault(), open([id, fid]))}>
                <title>{label}</title>
                <rect x={x(e.seq) - 14} y={cy - 15} width={28} height={30} fill="transparent" />
                <circle className="ring" cx={x(e.seq)} cy={cy} r={11} fill={DASHED.has(e.kind) ? 'var(--surface)' : `var(--${tone}-bg)`} stroke={`var(--${tone}-fg)`} strokeWidth={1.5} strokeDasharray={DASHED.has(e.kind) ? '3 2' : undefined} />
                <g transform={`translate(${x(e.seq) - 6.5} ${cy - 6.5})`}>
                  <I size={13} color={`var(--${tone}-fg)`} aria-hidden />
                </g>
              </g>
            );
          })}
        </svg>
      </div>
    </>
  );
}

export function debugNode(id: string, push: (id: string) => void, m: BugModel): PanelNode {
  const [k, ...rest] = id.split(':');
  const j = k === 'fx' ? Number(rest.pop()) : -1;
  const b = [...m.lines, ...m.fixedAlong].find((x) => x.id === rest.join(':'));
  if (!b) return { title: 'Not in this session', body: null };
  const end = BUG_END[b.end];
  if (k === 'bug')
    return {
      title: `“${b.aim.text}”`,
      sub: (
        <>
          {b.request.index > 0 ? `Request ${b.request.index}: ` : ''}
          {b.request.title} {b.request.certainty === 'Inferred' && <CertaintyLabel c="Inferred" />}
        </>
      ),
      body: (
        <>
          <p className="pp-endline">
            <Glyph m={end.mark} /> <b>{end.label}</b> <CertaintyLabel c={b.certainty} always />
          </p>
          <p>{b.summary}</p>
          <Section title={b.error.kind === 'reported' ? 'What you reported' : b.error.kind === 'check' ? 'The failing check' : 'The error'} c="Recorded">
            <ul className="pp-list">
              <Go to={`step:${b.error.eventId}`} push={push} title={b.error.text} />
            </ul>
          </Section>
          <Section title="What the agent did to it">
            <ul className="pp-list">
              {b.effects.map((e, i) => (
                <Go key={i} to={`fx:${b.id}:${i}`} push={push} lead={<EffectMark k={e.kind} />} title={EFFECT[e.kind].label} detail={`Step ${e.seq + 1} · ${e.detail}`} />
              ))}
            </ul>
          </Section>
          {b.aim.eventId && (
            <Section title="Where the agent said it" c={b.aim.certainty}>
              <StepRows ids={[b.aim.eventId]} push={push} />
            </Section>
          )}
        </>
      ),
    };
  const e = b.effects[j];
  if (!e) return { title: 'Not in this session', body: null };
  return {
    title: EFFECT[e.kind].label,
    sub: (
      <>
        Step {e.seq + 1} <CertaintyLabel c={e.certainty} always />
      </>
    ),
    body: (
      <>
        <p>{e.why}</p>
        <Section title={e.eventIds.length === 1 ? 'The step' : 'The steps'}>
          <StepRows ids={e.eventIds} push={push} />
        </Section>
      </>
    ),
  };
}
