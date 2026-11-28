// The chain of changes, in two layouts the developer switches between:
//
//   Icon chain  one mark per change, test run and git step, in order, grouped by request. File names are the only words.
//   Tracks      the same marks on lanes (Tried, Code, Tests, Git …) joined by one line in order, so it shows where the
//               agent switched from code to tests, and what each attempt came to.
//
// Picking a mark opens the step panel (ChainPanel.tsx). Hovering a "Worth checking" row lights up its marks (`hl`).
// Keys: ← → move between marks; Enter or Space opens one.
import { Fragment, useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { Bot, Eye, FileMinus2, FlaskConical, FilePen, FilePlus2, FileX2, GitBranch, GitCommitHorizontal, GitFork, GitPullRequest, ArrowUpFromLine, Lightbulb, ListChecks, MessageSquare, SquareTerminal, Undo2, User, type LucideIcon } from 'lucide-react';
import { CHAIN_LANES, type Chain, type ChainLane, type ChainNode, type CheckId } from '@atv/evidence';
import { OUTCOME } from '@atv/model';
import { openStep } from '../components/StepChip.tsx';
import { CertaintyLabel } from '../components/Certainty.tsx';
import { FloatTip, useFloatTip } from '../components/FloatTip.tsx';
import { cx } from '../lib/format.ts';
import { KindIcon, kindColor, kindLabel } from '../views/shared/work.tsx';
import type { TaskChain, TaskGroup } from './taskChain.ts';

export type ChainLayout = 'icons' | 'tracks';

const ICON: Partial<Record<ChainNode['kind'], LucideIcon>> = {
  new: FilePlus2,
  edit: FilePen,
  delete: FileMinus2,
  'failed-edit': FileX2,
  commit: GitCommitHorizontal,
  push: ArrowUpFromLine,
  pr: GitPullRequest,
  branch: GitBranch,
  git: GitFork,
  command: SquareTerminal,
  plan: ListChecks,
  agent: Bot,
  look: Eye,
  tried: Lightbulb,
};

/** The mark's icon; null for test runs and builds, which show their result instead. */
export const markIcon = (n: ChainNode): LucideIcon | null => (n.kind === 'run' || n.kind === 'build' ? null : n.undone && n.lane === 'code' ? Undo2 : (ICON[n.kind] ?? FilePen));

/** The mark's colour. Always beside an icon or a label, never the only sign. */
export function markColor(n: ChainNode): string {
  if (n.kind === 'failed-edit') return 'var(--bad-fg)';
  if (n.undone) return 'var(--neutral-fg)';
  switch (n.lane) {
    case 'code':
      return n.test ? 'var(--c-test)' : 'var(--ink)';
    case 'tests':
      return 'var(--c-test)';
    case 'git':
      return 'var(--accent)';
    case 'looked':
      return 'var(--c-explore)';
    case 'tried':
      return 'var(--info-fg)';
    default:
      return 'var(--muted)';
  }
}

const TRIED_BADGE: Record<string, { mark: string; tone: string }> = {
  verified: { mark: '✓', tone: 'good' },
  failed: { mark: '✕', tone: 'bad' },
  reverted: { mark: '↺', tone: 'neutral' },
  unverified: { mark: '?', tone: 'neutral' },
};

/** What a screen reader and the tooltip say about a mark. */
export function markText(n: ChainNode): string {
  const lines = n.lane === 'code' && n.kind !== 'failed-edit' ? ` (+${n.added} −${n.removed})` : '';
  const out = n.kind === 'tried' && n.outcome ? `. ${OUTCOME[n.outcome].label}` : '';
  return `${n.kind === 'tried' ? 'Tried: ' : ''}${n.title}${lines}${out}${n.flag ? `. ${n.flag.text}` : ''}`;
}

/** The group's SWE task, or a plain speech bubble when Claude labelled none of its steps. */
function GroupIcon({ g, size = 15 }: { g: TaskGroup; size?: number }) {
  return g.task ? <KindIcon kind={g.task} size={size} /> : <MessageSquare size={size} aria-hidden style={{ color: 'var(--muted)' }} />;
}

/** The group's colour: its task's, or grey. Always beside the task's icon and, for screen readers, its name. */
const groupColor = (g: TaskGroup) => (g.task ? kindColor(g.task) : 'var(--muted)');
const groupName = (g: TaskGroup) => (g.lane ? g.lane.title : 'Not for any request');
const oneLine = (t: string) => t.replace(/\s+/g, ' ').trim();
const groupLabel = (g: TaskGroup) =>
  `${g.task ? `${kindLabel(g.task)}: ` : ''}${g.lane ? `${g.lane.label} · ${g.lane.title}` : 'Not for any request'}`;
const clip = (t: string, n: number) => (t.length <= n ? t : `${t.slice(0, Math.max(1, n - 1))}…`);
const gapText = (g: TaskGroup) => (g.gap ? `${g.gap.n.toLocaleString()} step${g.gap.n === 1 ? '' : 's'} of ${g.gap.what ?? 'other tasks'} (steps ${g.gap.from}–${g.gap.to})` : '');

/** Move focus between marks with ← and →. */
function walk(e: KeyboardEvent<HTMLElement>, box: RefObject<HTMLElement | null>) {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  const marks = [...(box.current?.querySelectorAll<HTMLElement>('[data-node]') ?? [])];
  const i = marks.findIndex((m) => m === document.activeElement || m.contains(document.activeElement));
  if (i < 0) return;
  marks[Math.max(0, Math.min(marks.length - 1, i + (e.key === 'ArrowRight' ? 1 : -1)))]?.focus();
  e.preventDefault();
}

interface ChainProps {
  chain: TaskChain;
  selected: string | null;
  onPick: (id: string) => void;
  hl: CheckId | null;
}

/** The chain in its card, with its legend (`legend`) along the card's foot so it reads as part of the chart. */
export function ChainView({ layout, empty, legend, ...p }: ChainProps & { layout: ChainLayout; empty: string; legend?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box);
  const { tip, hide, handlers } = useFloatTip<TipOf>((el) => {
    const t = el.closest('[data-node], [data-tip]');
    const of = t ? tipFor(t, p.chain) : null;
    return of ? { of, wide: !('mark' in of) } : null;
  }, [p.chain, layout]);
  return (
    <div className="chain-frame">
      <div
        className={cx('chain-box', p.hl && 'dimming')}
        ref={box}
        onKeyDown={(e) => (e.key === 'Escape' ? hide() : walk(e, box))}
        {...handlers}
      >
        {p.chain.nodes.length === 0 ? <p className="muted">{empty}</p> : layout === 'icons' ? <IconChain {...p} /> : <Tracks {...p} width={width} />}
      </div>
      {legend && <div className="chain-legend">{legend}</div>}
      {tip && (
        <FloatTip box={tip.box}>
          <ChainTip of={tip.of} />
        </FloatTip>
      )}
    </div>
  );
}

function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth - 32));
    ro.observe(el);
    setW(el.clientWidth - 32);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

// ── layout 1: icon chain ────────────────────────────────────────────

/** Consecutive groups answering the same message, under that message: one turn of the conversation. */
interface Turn {
  prompt: { id: string; text: string } | null;
  groups: { g: TaskGroup; gi: number; marks: ChainNode[] }[];
}
function turns(groups: readonly TaskGroup[]): Turn[] {
  const out: Turn[] = [];
  groups.forEach((g, gi) => {
    const marks = g.nodes.filter((n) => n.kind !== 'tried');
    if (!marks.length) return;
    const prompt = g.lane?.prompt?.text ? g.lane.prompt : null;
    const last = out[out.length - 1];
    if (prompt && last?.prompt?.id === prompt.id) last.groups.push({ g, gi, marks });
    else out.push({ prompt, groups: [{ g, gi, marks }] });
  });
  return out;
}

const Gap = ({ g }: { g: TaskGroup }) =>
  g.gap ? (
    <span className="ic-gap" title={gapText(g)}>
      <span aria-hidden>⋯</span>
      <span className="sr-only">{gapText(g)}</span>
    </span>
  ) : null;

function IconChain({ chain, selected, onPick, hl }: ChainProps) {
  const group = ({ g, gi, marks }: Turn['groups'][number], withGap: boolean) => (
    <Fragment key={`${g.id}-${gi}`}>
      {withGap && <Gap g={g} />}
      <section className="ic-grp" style={{ ['--k' as string]: groupColor(g) }} aria-label={groupLabel(g)}>
        <h3 className="ic-gh" data-tip={`g:${gi}`}>
          <GroupIcon g={g} />
          {g.lane?.shared && <span className="ic-n">{g.lane.label}</span>}
          <span className="ic-t">{g.lane ? g.lane.did || g.lane.title : groupName(g)}</span>
          {g.task && <span className="sr-only">({kindLabel(g.task)})</span>}
        </h3>
        <ol className="ic-nodes">
          {marks.map((n) => (
            <li key={n.id}>
              <IconMark n={n} selected={selected === n.id} lit={!!hl && n.checks.includes(hl)} onPick={onPick} />
            </li>
          ))}
        </ol>
      </section>
    </Fragment>
  );
  // the agent's reply, under the message it answers: the agent icon lines up under "You"
  const agent = (groups: ReactNode) => (
    <div className="ic-agent">
      <Bot size={15} aria-label="Agent" className="ic-bot" />
      <div className="ic">{groups}</div>
    </div>
  );
  return (
    <div className="ic">
      {turns(chain.groups).map((t, ti) =>
        t.prompt ? (
          <Fragment key={`turn-${t.prompt.id}-${ti}`}>
            <Gap g={t.groups[0].g} />
            <div className="ic-turn" role="group" aria-label={`You: “${oneLine(t.prompt.text)}”`}>
              <p className="ic-user">
                <User size={15} aria-label="You" />
                <button className="ic-q" onClick={() => openStep(t.prompt!.id)} data-tip={`p:${t.prompt.id}`}>
                  <q>{oneLine(t.prompt.text)}</q>
                </button>
              </p>
              {agent(t.groups.map((x, i) => group(x, i > 0)))}
            </div>
          </Fragment>
        ) : (
          <div key={`turn-${ti}`} className="ic-turn">
            {agent(t.groups.map((x) => group(x, true)))}
          </div>
        ),
      )}
    </div>
  );
}

function IconMark({ n, selected, lit, onPick }: { n: ChainNode; selected: boolean; lit: boolean; onPick: (id: string) => void }) {
  const I = markIcon(n);
  const ok = n.run?.result === 'pass' || (n.kind === 'build' && n.label === '✓');
  const text = markText(n);
  return (
    <button
      className={cx('ic-node', (n.kind === 'run' || n.kind === 'build') && `run ${ok ? 'pass' : 'fail'}`, n.undone && 'undone', n.kind === 'failed-edit' && 'failed', selected && 'sel', lit && 'hl')}
      data-node={n.id}
      onClick={() => onPick(n.id)}
      aria-label={n.label ? `${n.label}: ${text}` : text}
      aria-pressed={selected}
      style={{ ['--c' as string]: markColor(n) }}
    >
      {n.flag && (
        <span className={`ic-flag ${n.flag.tone}`} aria-hidden>
          {n.flag.tone === 'bad' ? '✕' : '!'}
        </span>
      )}
      <span className="ic-dot" aria-hidden>
        {I ? <I size={17} /> : n.label}
      </span>
      {n.label && I && (
        <span className="ic-lb" aria-hidden>
          {n.label}
        </span>
      )}
    </button>
  );
}

// ── tooltip ─────────────────────────────────────────────────────────
// The shared FloatTip (components/FloatTip.tsx), with what a mark, a message or a request band says.

/** What a tip is about: a mark, the developer's message, or a request band (the agent's reply to it). */
type TipOf = { mark: ChainNode } | { prompt: string } | { group: TaskGroup };

/** A target carries `data-node` (a mark), `data-tip="p:<step id>"` (a message) or `data-tip="g:<group index>"`. */
function tipFor(el: Element, chain: TaskChain): TipOf | null {
  const node = el.getAttribute('data-node');
  if (node) {
    const n = chain.nodes.find((m) => m.id === node);
    return n ? { mark: n } : null;
  }
  const t = el.getAttribute('data-tip') ?? '';
  if (t.startsWith('p:')) {
    const pr = chain.groups.find((g) => g.lane?.prompt?.id === t.slice(2))?.lane?.prompt;
    return pr?.text ? { prompt: pr.text } : null;
  }
  if (t.startsWith('g:')) {
    const g = chain.groups[Number(t.slice(2))];
    return g ? { group: g } : null;
  }
  return null;
}

function ChainTip({ of }: { of: TipOf }) {
  return 'mark' in of ? <MarkTip n={of.mark} /> : 'prompt' in of ? <PromptTip text={of.prompt} /> : <GroupTip g={of.group} />;
}

function MarkTip({ n }: { n: ChainNode }) {
  const I = markIcon(n);
  const lane = CHAIN_LANES.find((l) => l.id === n.lane)?.label ?? 'Step';
  const lines = n.lane === 'code' && n.kind !== 'failed-edit' && (n.added > 0 || n.removed > 0);
  const out = n.kind === 'tried' && n.outcome ? OUTCOME[n.outcome] : null;
  return (
    <>
      <span className="ct-k">
        {I && <I size={13} color={markColor(n)} />}
        {n.kind === 'failed-edit' ? 'Edit failed' : lane}
        {n.undone && <span className="ct-tag">Undone later</span>}
      </span>
      <span className="ct-t">{n.title}</span>
      {(lines || out || n.flag) && (
        <span className="ct-m">
          {lines && (
            <span className="ct-diff">
              <span className="ct-add">+{n.added.toLocaleString()}</span> <span className="ct-rem">−{n.removed.toLocaleString()}</span>
            </span>
          )}
          {out && <span className={`ct-tag ${out.tone}`}>{out.label}</span>}
          {n.flag && <span className={`ct-flag ${n.flag.tone}`}>{n.flag.text}</span>}
        </span>
      )}
    </>
  );
}

function PromptTip({ text }: { text: string }) {
  return (
    <>
      <span className="ct-k">
        <User size={13} color="var(--muted)" />
        You
      </span>
      <q className="ct-quote">{text.trim()}</q>
    </>
  );
}

function GroupTip({ g }: { g: TaskGroup }) {
  return (
    <>
      <span className="ct-k">
        <GroupIcon g={g} size={13} />
        {g.task ? kindLabel(g.task) : 'Agent'}
        {g.task && <CertaintyLabel c="Inferred" />}
      </span>
      <span className="ct-t">
        {g.lane?.label && <span className="ct-n">{g.lane.label}</span>}
        {groupName(g)}
      </span>
      {g.lane?.did && <span className="ct-did">{g.lane.did}</span>}
      {g.gap && <span className="ct-m muted">After {gapText(g)}</span>}
    </>
  );
}

// ── layout 2: tracks ────────────────────────────────────────────────

const TOP = 36;
const LANE_H = 44;

function Tracks({ chain, selected, onPick, hl, width }: ChainProps & { width: number }) {
  const narrow = width < 560;
  const has = (id: ChainLane) => chain.nodes.some((n) => n.lane === id);
  const lanes = CHAIN_LANES.filter((l) => l.id === 'code' || l.id === 'tests' || has(l.id));
  const L = narrow ? 34 : 74;
  const cols = chain.nodes.length;
  const cw = Math.max(30, (Math.max(width, 320) - L - 12) / Math.max(cols, 1));
  const W = L + cols * cw + 12;
  // your messages get a row of their own above the bands, when any group has one
  const P = chain.groups.some((g) => g.lane?.prompt?.text) ? 28 : 0;
  const H = P + TOP + lanes.length * LANE_H + 6;
  const x = (i: number) => L + i * cw + cw / 2;
  const y = (lane: ChainLane) => P + TOP + lanes.findIndex((l) => l.id === lane) * LANE_H + LANE_H / 2;
  const LANE_ICON: Record<ChainLane, LucideIcon> = { tried: Lightbulb, code: FilePen, tests: FlaskConical, git: GitPullRequest, other: SquareTerminal, looked: Eye };
  const LANE_COLOR: Record<ChainLane, string> = { tried: 'var(--info-fg)', code: 'var(--ink)', tests: 'var(--c-test)', git: 'var(--accent)', other: 'var(--muted)', looked: 'var(--c-explore)' };

  // request bands: the groups are runs of consecutive marks
  let start = 0;
  const bands = chain.groups.map((g) => {
    const b = { g, from: start, n: g.nodes.length };
    start += g.nodes.length;
    return b;
  });

  // one span per message: consecutive bands answering the same prompt
  const spans: { prompt: { id: string; text: string }; from: number; n: number }[] = [];
  for (const b of bands) {
    const pr = b.g.lane?.prompt?.text ? b.g.lane.prompt : null;
    const last = spans[spans.length - 1];
    if (!pr) continue;
    if (last?.prompt.id === pr.id && last.from + last.n === b.from) last.n += b.n;
    else spans.push({ prompt: pr, from: b.from, n: b.n });
  }

  return (
    <svg className="tr" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="group" aria-label="What it tried, changed, tested and committed, in order">
      {bands.map(({ g, from, n }, i) => {
        const xa = L + from * cw;
        const col = groupColor(g);
        return (
          <g key={`${g.id}-${i}`} data-tip={`g:${i}`}>
            <rect x={xa + 2} y={P} width={Math.max(0, n * cw - 4)} height={H - P} rx={10} fill={`color-mix(in srgb, ${col} 10%, transparent)`} />
            <rect x={xa + 2} y={P} width={Math.max(0, n * cw - 4)} height={4} rx={2} fill={col} />
            {g.gap && (
              <line x1={xa} x2={xa} y1={P + 6} y2={H - 4} className="tr-gap" />
            )}
            <g transform={`translate(${xa + 9} ${P + 8})`}>
              <GroupIcon g={g} size={15} />
            </g>
            {n * cw > 70 && (
              <text x={xa + 29} y={P + 20} className="tr-band">
                {clip(`${g.lane?.shared ? `${g.lane.label} ` : ''}${g.lane ? g.lane.did || g.lane.title : groupName(g)}`, Math.floor((n * cw - 37) / 6.5))}
              </text>
            )}
          </g>
        );
      })}
      {/* the agent's row label, under "You": the bands are its replies */}
      <g transform={`translate(4 ${P + 8})`} style={{ color: 'var(--muted)' }}>
        <Bot size={16} aria-hidden />
        {!narrow && (
          <text x={20} y={12} className="tr-lane">
            Agent
          </text>
        )}
      </g>
      {P > 0 && (
        <g transform="translate(4 6)" style={{ color: 'var(--muted)' }}>
          <User size={16} aria-hidden />
          {!narrow && (
            <text x={20} y={12} className="tr-lane">
              You
            </text>
          )}
        </g>
      )}
      {spans.map(({ prompt, from, n }) => {
        const xa = L + from * cw + 4;
        const w = n * cw - 8;
        return (
          <g key={`${prompt.id}-${from}`} className="tr-you" data-tip={`p:${prompt.id}`} aria-label={w > 40 ? undefined : `You: ${oneLine(prompt.text)}`} role="button" tabIndex={0} onClick={() => openStep(prompt.id)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), openStep(prompt.id))}>
            <rect x={xa} y={2} width={Math.max(0, w)} height={P - 6} rx={6} />
            {w > 40 && (
              <text x={xa + 8} y={P - 9}>
                {clip(`“${oneLine(prompt.text)}”`, Math.floor((w - 14) / 6.6))}
              </text>
            )}
            {/* the full message for screen readers; the styled tip shows it on hover */}
            <desc>{`You: ${prompt.text}`}</desc>
          </g>
        );
      })}
      {lanes.map((l) => {
        const I = LANE_ICON[l.id];
        const yy = y(l.id);
        return (
          <g key={l.id}>
            <line x1={L} x2={W - 8} y1={yy} y2={yy} className="tr-rail" />
            <g transform={`translate(4 ${yy - 8})`}>
              <I size={16} color={LANE_COLOR[l.id]} aria-hidden />
            </g>
            {!narrow && (
              <text x={24} y={yy + 4} className="tr-lane">
                {l.label}
              </text>
            )}
          </g>
        );
      })}
      <path d={chain.nodes.map((n, i) => `${i ? 'L' : 'M'}${x(i)} ${y(n.lane)}`).join(' ')} className="tr-path" />
      {chain.nodes.map((n, i) => (
        <TrackMark key={n.id} n={n} cx={x(i)} cy={y(n.lane)} cw={cw} selected={selected === n.id} lit={!!hl && n.checks.includes(hl)} onPick={onPick} />
      ))}
    </svg>
  );
}

function TrackMark({ n, cx: x, cy: y, cw, selected, lit, onPick }: { n: ChainNode; cx: number; cy: number; cw: number; selected: boolean; lit: boolean; onPick: (id: string) => void }) {
  const I = markIcon(n);
  const col = markColor(n);
  const text = markText(n);
  const run = n.kind === 'run' || n.kind === 'build';
  const ok = n.run?.result === 'pass' || (n.kind === 'build' && n.label === '✓');
  const badge = n.kind === 'tried' && n.outcome ? TRIED_BADGE[n.outcome] : n.flag ? { mark: n.flag.tone === 'bad' ? '✕' : '!', tone: n.flag.tone } : null;
  const solid = n.flag && n.kind !== 'tried';
  return (
    <g
      className={cx('tr-mark', selected && 'sel', lit && 'hl')}
      data-node={n.id}
      role="button"
      tabIndex={0}
      aria-label={text}
      aria-pressed={selected}
      onClick={() => onPick(n.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onPick(n.id);
        }
      }}
    >
      <rect x={x - cw / 2} y={y - 17} width={cw} height={34} fill="transparent" />
      {run ? (
        <>
          <circle className="ring" cx={x} cy={y} r={10.5} fill={`var(--${ok ? 'good' : 'bad'}-bg)`} stroke={`var(--${ok ? 'good' : 'bad'}-fg)`} strokeWidth={1.5} />
          <text x={x} y={y + 4} textAnchor="middle" className="tr-run" style={{ fill: `var(--${ok ? 'good' : 'bad'}-fg)` }}>
            {n.label}
          </text>
        </>
      ) : (
        <>
          <circle className="ring" cx={x} cy={y} r={12} fill="var(--surface)" stroke={col} strokeWidth={1.5} strokeDasharray={n.undone || n.kind === 'failed-edit' ? '3 2' : undefined} />
          {I && (
            <g transform={`translate(${x - 7.5} ${y - 7.5})`}>
              <I size={15} color={col} aria-hidden />
            </g>
          )}
        </>
      )}
      {badge && (
        <>
          <circle cx={x + 9} cy={y - 9} r={6.5} fill={solid ? `var(--${badge.tone}-fg)` : `var(--${badge.tone}-bg)`} stroke={solid ? 'var(--surface)' : `var(--${badge.tone}-fg)`} />
          <text x={x + 9} y={y - 6} textAnchor="middle" className="tr-badge" style={{ fill: solid ? 'var(--surface)' : `var(--${badge.tone}-fg)` }}>
            {badge.mark}
          </text>
        </>
      )}
    </g>
  );
}

// ── keys ────────────────────────────────────────────────────────────

export function ChainKey({ layout, chain }: { layout: ChainLayout; chain: Chain }) {
  const has = (k: ChainNode['kind']) => chain.nodes.some((n) => n.kind === k);
  const code = chain.nodes.filter((n) => n.lane === 'code');
  const I = 13;
  return (
    <ul className="chain-key" aria-label="Key">
      {has('new') && (
        <li>
          <FilePlus2 size={I} aria-hidden /> new file
        </li>
      )}
      {code.some((n) => !n.test) && (
        <li>
          <FilePen size={I} aria-hidden /> edit
        </li>
      )}
      {code.some((n) => n.test) && (
        <li>
          <FilePen size={I} aria-hidden style={{ color: 'var(--c-test)' }} /> test edit
        </li>
      )}
      {chain.nodes.some((n) => n.undone && n.lane === 'code') && (
        <li>
          <Undo2 size={I} aria-hidden /> undone
        </li>
      )}
      {has('failed-edit') && (
        <li>
          <FileX2 size={I} aria-hidden style={{ color: 'var(--bad-fg)' }} /> didn’t apply
        </li>
      )}
      {(has('run') || has('build')) && (
        <li>
          <b style={{ color: 'var(--good-fg)' }}>✓</b> passed · <b style={{ color: 'var(--bad-fg)' }}>3</b> failing
        </li>
      )}
      {chain.nodes.some((n) => n.lane === 'git') && (
        <li>
          <GitPullRequest size={I} aria-hidden style={{ color: 'var(--accent)' }} /> git
        </li>
      )}
      {chain.nodes.some((n) => n.flag) && (
        <li>
          <span className="key-flag warn" aria-hidden>
            !
          </span>
          worth checking
        </li>
      )}
      {layout === 'tracks' && chain.counts.tried > 0 && (
        <li>
          <Lightbulb size={I} aria-hidden style={{ color: 'var(--info-fg)' }} /> attempt ✓ held ✕ failed ↺ undone ? unchecked
        </li>
      )}
    </ul>
  );
}
