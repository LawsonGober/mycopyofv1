// The styled tooltip: replaces the browser's own title tooltip, which can't be styled or shown on keyboard focus.
// Fixed to the window, so a scroll box can't clip it; it sits above its target, or below when the target is near the
// top, and is pushed in from the window's edges with its arrow still pointing at the target. Screen readers get the
// target's own label instead (the tip is aria-hidden). The timeline's marks (timeline/Chain.tsx) and the Knowledge grid
// use it.
import { useEffect, useState, type ReactNode } from 'react';
import { cx } from '../lib/format.ts';
import './float-tip.css';

export interface TipBox {
  x: number; // the tip's centre, in window pixels
  y: number; // its edge nearest the target
  below: boolean;
  arrow: number; // the arrow's shift from the centre when the tip is pushed in from the window's edge
  wide: boolean;
}

/** Where a tip for a target at `r` goes. A wide tip (a message, a session) may be up to 380px across. */
export function placeTip(r: DOMRect, wide = false): TipBox {
  const half = wide ? 200 : 160; // half the tip's max width, plus a margin
  const mid = r.left + r.width / 2;
  const x = Math.max(half, Math.min(window.innerWidth - half, mid));
  const below = r.top < 110;
  return { x, y: below ? r.bottom + 8 : r.top - 8, below, arrow: mid - x, wide };
}

export function FloatTip({ box, children }: { box: TipBox; children: ReactNode }) {
  return (
    <div className={cx('chain-tip', box.below && 'below', box.wide && 'wide')} style={{ left: box.x, top: box.y, ['--ax' as string]: `${box.arrow}px` }} aria-hidden>
      {children}
    </div>
  );
}

/**
 * Hover and focus tips for the targets inside one container. `resolve` turns the element under the pointer (or with
 * focus) into what its tip is about, or null for no tip; spread `handlers` on the container and render `tip` with
 * FloatTip. The tip drops on scroll, resize, a click, Escape and whenever `resetOn` changes (the targets moved).
 */
export function useFloatTip<T>(resolve: (el: Element) => { of: T; wide?: boolean } | null, resetOn: unknown[] = []) {
  const [tip, setTip] = useState<{ of: T; box: TipBox } | null>(null);
  const show = (target: EventTarget | null) => {
    const el = target as Element | null;
    const what = el && typeof el.closest === 'function' ? resolve(el) : null;
    const at = what && (el!.closest('[data-tip], [data-node]') ?? el);
    setTip(what && at ? { of: what.of, box: placeTip(at.getBoundingClientRect(), what.wide) } : null);
  };
  const hide = () => setTip(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(hide, resetOn);
  useEffect(() => {
    if (!tip) return;
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [tip]);
  return {
    tip,
    hide,
    handlers: {
      onPointerOver: (e: { target: EventTarget }) => show(e.target),
      onPointerLeave: hide,
      // a click acts on the target; its tip has said its piece
      onPointerDown: hide,
      // only keyboard focus opens a tip: a click also focuses its button, and that tip would stay up after the pointer left
      onFocus: (e: { target: EventTarget }) => (e.target as Element).matches?.(':focus-visible') && show(e.target),
      onBlur: hide,
    },
  };
}
