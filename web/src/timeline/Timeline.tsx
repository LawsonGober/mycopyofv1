// The timeline: the chain of changes (Chain.tsx) coloured by SWE task (taskChain.ts), with its layout and detail
// controls, a caption, the keys and the step panel. The Overview shows the whole session; a task page passes `task` and
// shows only that task's marks, with a ⋯ where other work came in between. It replaced the step ribbon and the Story
// view.
//
// Keys: + and − change the detail; ← → move between marks; Esc closes the panel.
import { useEffect, useMemo, useState } from 'react';
import { CHAIN_LEVELS, CHAIN_MAX, changeChain, type CheckId } from '@atv/evidence';
import type { SweTask } from '@atv/model';
import { CertaintyLabel } from '../components/Certainty.tsx';
import { cx, typingIn } from '../lib/format.ts';
import { useSession } from '../lib/load.ts';
import { useRoute } from '../lib/router.ts';
import { KindKey, kindLabel, useWork } from '../views/shared/work.tsx';
import { ChainKey, ChainView, type ChainLayout } from './Chain.tsx';
import { ChainPanel } from './ChainPanel.tsx';
import { useLanes } from './lanes.ts';
import { cutToSteps, taskChain } from './taskChain.ts';
import './base.css';
import './chain.css';

const LAYOUT_KEY = 'atv.story.layout';
const readLayout = (): ChainLayout => {
  try {
    return localStorage.getItem(LAYOUT_KEY) === 'tracks' ? 'tracks' : 'icons';
  } catch {
    return 'icons';
  }
};

interface Props {
  /** Show only this task's marks; null for the whole session. */
  task?: SweTask | null;
  /** The picked mark, when the page wants to pick one too (the Overview's "Worth checking"); otherwise kept here. */
  selected?: string | null;
  onSelect?: (id: string | null) => void;
  /** Marks to light up (a "Worth checking" row under the pointer). */
  hl?: CheckId | null;
  title?: string;
  /**
   * Show only the marks holding these steps (a view's own subject), with a ⋯ for the other work between. `key` names
   * the cut for the cache; `empty` is the line shown when none of them shows at the current detail.
   */
  steps?: { ids: ReadonlySet<string>; key: string; empty: string };
}

export function Timeline({ task = null, selected, onSelect, hl = null, title = 'Timeline', steps }: Props) {
  const { session: s } = useSession();
  const work = useWork();
  const route = useRoute();
  const drawerOpen = route.page === 'session' && !!route.step;
  const lanes = useLanes();
  const [layout, setLayoutRaw] = useState<ChainLayout>(readLayout);
  // scoped to a task or cut to some steps, start at Everything: the marks are few enough to show every step
  const [level, setLevelRaw] = useState(() => (task || steps ? CHAIN_MAX : 1));
  const [own, setOwn] = useState<string | null>(null);
  const sel = selected !== undefined ? selected : own;
  const setSel = (id: string | null) => (onSelect ? onSelect(id) : setOwn(id));
  const full = useMemo(() => changeChain(s, lanes, level), [s, lanes, level]);
  const byTask = useMemo(() => taskChain(s, work, full, task), [s, work, full, task]);
  const chain = useMemo(() => (steps ? cutToSteps(s, byTask, steps.ids, steps.key) : byTask), [s, byTask, steps]);
  const node = sel ? chain.nodes.find((n) => n.id === sel) : undefined;

  const setLayout = (l: ChainLayout) => {
    setLayoutRaw(l);
    try {
      localStorage.setItem(LAYOUT_KEY, l);
    } catch {
      /* the choice just isn't remembered */
    }
  };
  const setLevel = (n: number) => setLevelRaw(Math.max(1, Math.min(CHAIN_MAX, n)));
  const onPick = (id: string) => setSel(sel === id ? null : id);
  const close = () => {
    const id = sel;
    setSel(null);
    // back to the mark the panel was about
    if (id) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-node="${CSS.escape(id)}"]`)?.focus());
  };

  // a mark picked at one level may not exist at another: keep the panel on the mark that holds its first step
  useEffect(() => {
    if (!sel || chain.nodes.some((n) => n.id === sel)) return;
    const step = sel.startsWith('n:') ? sel.slice(2) : null;
    const holder = step ? chain.nodes.find((n) => n.eventIds.includes(step)) : undefined;
    setSel(holder?.id ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chain, sel]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (drawerOpen || typingIn(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '+' || e.key === '=') setLevel(level + 1);
      else if (e.key === '-' || e.key === '_') setLevel(level - 1);
      else if (node && e.key === 'Escape') close();
      else if (node && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !(e.target as Element | null)?.closest?.('.chain-box')) {
        const i = chain.nodes.indexOf(node);
        const to = chain.nodes[i + (e.key === 'ArrowRight' ? 1 : -1)];
        if (to) setSel(to.id);
      } else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const empty = steps ? steps.empty : task ? `No ${kindLabel(task).toLowerCase()} step at this detail.` : 'Nothing changed in this session: no file edits, test runs or git steps.';

  return (
    <section className={cx('wh-sec timeline', node && 'panel-open')} aria-labelledby="tl-title">
      <div className="wh-bar">
        <h2 id="tl-title" className="wh-h">
          {title}
        </h2>
        <div className="seg" role="group" aria-label="Layout">
          <button aria-pressed={layout === 'icons'} onClick={() => setLayout('icons')}>
            Icon chain
          </button>
          <button aria-pressed={layout === 'tracks'} onClick={() => setLayout('tracks')}>
            Tracks
          </button>
        </div>
        <div className="wh-detail">
          <span className="muted small" id="tl-detail">
            Detail
          </span>
          <div className="seg" role="group" aria-labelledby="tl-detail">
            {CHAIN_LEVELS.map((l) => (
              <button key={l.level} aria-pressed={level === l.level} onClick={() => setLevel(l.level)} title={`${l.help} (+ and −)`}>
                <span className="ol-n" aria-hidden>
                  {l.level}
                </span>{' '}
                {l.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <ChainView
        layout={layout}
        chain={chain}
        selected={sel}
        onPick={onPick}
        hl={hl}
        empty={empty}
        legend={
          chain.nodes.length > 0 && (
            <>
              {/* a task page names its task in the heading */}
              {work.labelled && !task && chain.tasks.length > 0 && (
                <p className="tl-tasks">
                  {chain.tasks.map((k) => (
                    <KindKey key={k} kind={k} />
                  ))}
                  <CertaintyLabel c="Inferred" />
                </p>
              )}
              <ChainKey layout={layout} chain={chain} />
            </>
          )
        }
      />
      {node && <ChainPanel key="panel" chain={chain} node={node} lanes={lanes} onPick={setSel} onClose={close} />}
    </section>
  );
}
