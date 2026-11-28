import { CERTAINTY, type Certainty } from '@atv/model';

/**
 * A certainty label. Always text; the border style only reinforces it.
 * Recorded and Derived are what the app shows by default, so in views they are left out: a badge on every number says
 * nothing. Inferred and Unknown, where the developer should hold the claim loosely, always show. Drill-down detail
 * (the step and file drawers) passes `always` to label every layer.
 */
export function CertaintyLabel({ c, always }: { c: Certainty; always?: boolean }) {
  if (!always && (c === 'Recorded' || c === 'Derived')) return null;
  return (
    <span className="certainty" data-c={c} title={CERTAINTY[c].help}>
      {CERTAINTY[c].label}
    </span>
  );
}
