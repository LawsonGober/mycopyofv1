// The Story view's time axis. Real sessions sit idle for hours between requests (one example log spans 50 hours of
// wall clock and 90 minutes of work), so any gap longer than 90 seconds is squeezed to 90 seconds, as in Tally.
// The axis keeps both clocks: `at` is the squeezed position a view draws, `real` the elapsed time it labels.
import type { Session } from '@atv/model';

export const IDLE_SQUEEZE_MS = 90_000;
/** Spacing between steps when the log has no timestamps at all. */
const UNTIMED_STEP_MS = 10_000;
/** Width given to the last step when the log doesn't say when it ended. */
const END_PAD_MS = 5_000;

export interface IdleGap {
  /** Squeezed start and end on the axis. */
  from: number;
  to: number;
  /** How long the gap really was. */
  realMs: number;
  /** The gap sits between this step and the next. */
  afterSeq: number;
}

export interface TimeAxis {
  /** False when the log has no timestamps: steps are then spaced evenly, and the axis says so (Unknown). */
  timed: boolean;
  /** Length of the squeezed axis, ms. */
  span: number;
  /** Real time from the first step to the end, ms. */
  realSpan: number;
  /** Squeezed position of each step's start, by seq. One extra entry at the end marks where the session ended. */
  at: number[];
  /** Real ms since the start of each step, by seq, never decreasing. Same extra entry. */
  real: number[];
  gaps: IdleGap[];
  /** Real ms since start → position on the axis. */
  squeeze(realMs: number): number;
  /** Position on the axis → real ms since start. */
  unsqueeze(x: number): number;
  /** The first step at or after this real time (events.length when none). */
  seqAt(realMs: number): number;
}

export function timeAxis(s: Pick<Session, 'events' | 'endedAt'>, maxGap = IDLE_SQUEEZE_MS): TimeAxis {
  const n = s.events.length;
  const stamps = s.events.map((e) => e.ts).filter((t): t is number => t != null && Number.isFinite(t));
  const timed = stamps.length > 0;
  const start = timed ? Math.min(...stamps) : 0;

  const real: number[] = [];
  let last = 0;
  for (let i = 0; i < n; i++) {
    const ts = s.events[i].ts;
    // Unknown times sit with the step before; out-of-order times (a sidechain logged late) never run backwards.
    const r = timed ? (ts != null && Number.isFinite(ts) ? Math.max(ts - start, last) : last) : i * UNTIMED_STEP_MS;
    real.push(r);
    last = r;
  }
  const ended = timed && s.endedAt != null ? s.endedAt - start : -Infinity;
  real.push(Math.max(ended, last + (n ? END_PAD_MS : 0)));

  const at: number[] = [0];
  const gaps: IdleGap[] = [];
  for (let i = 1; i < real.length; i++) {
    const d = real[i] - real[i - 1];
    if (d > maxGap) gaps.push({ from: at[i - 1], to: at[i - 1] + maxGap, realMs: d, afterSeq: i - 1 });
    at.push(at[i - 1] + Math.min(d, maxGap));
  }

  // Both arrays are non-decreasing, so one interpolation serves both directions.
  const lerp = (xs: number[], ys: number[], v: number) => {
    if (v <= xs[0]) return ys[0];
    if (v >= xs[xs.length - 1]) return ys[ys.length - 1];
    let lo = 0;
    let hi = xs.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (xs[mid] <= v) lo = mid;
      else hi = mid;
    }
    const dx = xs[hi] - xs[lo];
    return dx ? ys[lo] + ((v - xs[lo]) / dx) * (ys[hi] - ys[lo]) : ys[lo];
  };

  return {
    timed,
    span: at[at.length - 1],
    realSpan: real[real.length - 1],
    at,
    real,
    gaps,
    squeeze: (r) => lerp(real, at, r),
    unsqueeze: (x) => lerp(at, real, x),
    seqAt(r) {
      for (let i = 0; i < n; i++) if (real[i] >= r) return i;
      return n;
    },
  };
}
