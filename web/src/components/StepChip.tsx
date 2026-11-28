// A step link. Every step reference in every view is one of these, and it always opens the step drawer.
import type { TraceEvent } from '@atv/model';
import { navigate, parseHash, useRoute } from '../lib/router.ts';
import { CATEGORY, catColor, headline } from '../lib/format.ts';

/** Open (or, with null, close) the step drawer by putting the step in the URL. */
export function openStep(id: string | null, opts: { replace?: boolean } = {}) {
  const r = parseHash(location.hash);
  if (r.page === 'session') navigate({ ...r, step: id }, opts);
}

export function StepChip({ e, label }: { e: TraceEvent; label?: string }) {
  const route = useRoute();
  const current = route.page === 'session' && route.step === e.id;
  // the chip already shows the step number, so a bare "step N" label becomes the kind of step instead of repeating it
  const text = label && !/^step \d+$/i.test(label) ? label : label ? CATEGORY[e.category].label : headline(e, 70);
  return (
    <button className="step-chip" onClick={() => openStep(e.id)} aria-current={current ? 'true' : undefined} title={`Step ${e.seq + 1} · ${CATEGORY[e.category].label}`} style={{ ['--cat' as string]: catColor(e.category) }}>
      <span className="dot" aria-hidden />
      <span className="n">
        <span className="sr-only">Step </span>
        {e.seq + 1}
      </span>
      <span className="t">{text}</span>
      <span className="sr-only"> ({CATEGORY[e.category].label})</span>
    </button>
  );
}
