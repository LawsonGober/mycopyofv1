// Claude's kinds of work, for any view: the hook every view reads them through, their names and colours, and the gate
// that shows a panel only when it fits the work in this session.
//
// The gate's rule, the same for every panel:
//   1. Nothing to draw (the log has no data for it): the panel is not rendered. Derived.
//   2. Claude labelled no step (off, failed, or still asking): the panel is shown. The log alone decides.
//   3. Claude labelled steps with one of the panel's kinds: shown.
//   4. Otherwise it folds into one line that says why ("Claude labelled no step as testing or debugging") with a
//      button to show it anyway. Inferred, so it never hides evidence for good.
import { useMemo, useState, type ReactNode } from 'react';
import { ArrowRightLeft, Blocks, Bug, Circle, Compass, Eye, FileText, FlaskConical, Gauge, Palette, ShieldCheck, Sparkles, Wrench, type LucideIcon } from 'lucide-react';
import { dominantKind, sweTaskOf, workMap, type WorkMap } from '@atv/evidence';
import type { InferredAnnotation, Session, SweTask } from '@atv/model';
import { fitsWork, kindLabel } from './tasks.ts';
import { CertaintyLabel } from '../../components/Certainty.tsx';
import { useSession } from '../../lib/load.ts';

const cache = new WeakMap<readonly InferredAnnotation[], { s: Session; w: WorkMap }>();

/** The session's kinds of work, built once per answer from Claude (a new answer, a new map). */
export function useWork(): WorkMap {
  const { session, annotations } = useSession();
  return useMemo(() => {
    const hit = cache.get(annotations);
    if (hit && hit.s === session) return hit.w;
    const w = workMap(session, annotations);
    cache.set(annotations, { s: session, w });
    return w;
  }, [session, annotations]);
}

export { fitsWork, kindLabel, kindList, type Fit } from './tasks.ts';

export interface ChangeKind {
  kind: SweTask;
  /** 'claude': what Claude labelled the steps that made the change; 'guess': from its files and your request's words. */
  by: 'claude' | 'guess';
  why: string;
}

const changeKinds = new WeakMap<WorkMap, Map<string, ChangeKind>>();

/**
 * The kind of work behind each group of code changes (Session.ideas), so a change is named by what it was for
 * ("Debugging", "Building a feature") rather than as an "idea". Claude's label on the steps that changed files wins;
 * the steps around them count only when none of those was labelled; with Claude off, a guess from the files and the
 * request's wording (sweTaskOf). Inferred either way.
 */
export function useChangeKinds(): Map<string, ChangeKind> {
  const { session: s, story } = useSession();
  const work = useWork();
  return useMemo(() => {
    const hit = changeKinds.get(work);
    if (hit) return hit;
    const chapterById = new Map(s.chapters.map((c) => [c.id, c]));
    const m = new Map<string, ChangeKind>();
    for (const i of s.ideas) {
      const ids = i.chapterIds.flatMap((c) => chapterById.get(c)?.eventIds || []);
      const changed = (id: string) => (s.byId.get(id)?.edits.length || s.byId.get(id)?.category === 'edit' ? 1 : 0);
      const k = work.labelled ? (dominantKind(work, ids, changed) ?? dominantKind(work, ids)) : null;
      if (k) {
        m.set(i.id, { kind: k, by: 'claude', why: 'Claude labelled the steps that made these changes.' });
        continue;
      }
      const task = story.tasks.find((t) => t.id === story.taskOfEvent.get(s.events[i.startSeq]?.id ?? ''));
      const g = sweTaskOf(
        i.files.map((f) => f.path),
        task?.prompt?.text ?? '',
      );
      m.set(i.id, { kind: g.task, by: 'guess', why: g.why });
    }
    changeKinds.set(work, m);
    return m;
  }, [s, story, work]);
}

/** The CSS colour of a kind of work (tokens.css --w-*). Always shown beside its name. */
export const kindColor = (k: SweTask | 'other') => `var(--w-${k})`;

/** One icon per kind of work, used wherever a kind is shown. Always beside or labelled with its name. */
export const KIND_ICON: Record<SweTask | 'other', LucideIcon> = {
  feature: Sparkles,
  debug: Bug,
  test: FlaskConical,
  refactor: Blocks,
  migration: ArrowRightLeft,
  review: Eye,
  explore: Compass,
  setup: Wrench,
  docs: FileText,
  performance: Gauge,
  security: ShieldCheck,
  ui: Palette,
  other: Circle,
};

/** The kind's icon in its colour. Decorative: put the kind's name next to it, or pass `label` to name it. */
export function KindIcon({ kind, size = 14, label }: { kind: SweTask | 'other'; size?: number; label?: boolean }) {
  const I = KIND_ICON[kind] ?? Circle;
  return <I size={size} className="kind-icon" style={{ color: kindColor(kind) }} aria-hidden={!label} aria-label={label ? (kind === 'other' ? 'Other' : kindLabel(kind)) : undefined} role={label ? 'img' : undefined} />;
}

/** A small chip: the kind's icon and name. */
export function KindChip({ kind, children }: { kind: SweTask; children?: ReactNode }) {
  return (
    <span className="kind-chip" style={{ ['--kind' as string]: kindColor(kind) }}>
      <KindIcon kind={kind} size={13} />
      {children ?? kindLabel(kind)}
    </span>
  );
}

/**
 * Shows `children` when the panel has data (`has`) and fits the kind of work. A panel that has data but doesn't fit
 * folds to one line with a "Show anyway" button.
 */
export function ForWork({ kinds, has = true, title, children }: { kinds: readonly SweTask[]; has?: boolean; title: string; children: ReactNode }) {
  const w = useWork();
  const [open, setOpen] = useState(false);
  if (!has) return null;
  const fit = fitsWork(w, kinds);
  if (fit.show || open) return <>{children}</>;
  return (
    <section className="card fold-card" aria-label={`${title} (folded)`}>
      <span className="fold-title">{title}</span>
      <span className="muted small">
        {fit.why} <CertaintyLabel c="Inferred" />
      </span>
      <button className="btn" onClick={() => setOpen(true)}>
        Show anyway
      </button>
    </section>
  );
}

/** The kind's icon and name: the legend entry used everywhere. */
export function KindKey({ kind, children }: { kind: SweTask; children?: ReactNode }) {
  return (
    <span className="kind-key">
      <KindIcon kind={kind} />
      {children ?? kindLabel(kind)}
    </span>
  );
}

/**
 * The share of labelled steps by kind, as one stacked bar. With `legend`, each kind is named with its share beside the
 * bar; without, the names are in the bar's accessible label and tooltips (the sidebar's compact form).
 */
export function ShareBar({ w, legend = false, height = 10 }: { w: WorkMap; legend?: boolean; height?: number }) {
  if (!w.labelled) return null;
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const said = w.share.map((x) => `${kindLabel(x.kind)} ${pct(x.share)}`).join(', ');
  return (
    <div className="share">
      <div className="share-bar" style={{ height }} role="img" aria-label={`Steps by kind of work: ${said}.`}>
        {w.share.map((x) => (
          <span key={x.kind} style={{ flexGrow: x.steps, background: kindColor(x.kind) }} title={`${kindLabel(x.kind)}: ${x.steps} steps (${pct(x.share)})`} />
        ))}
      </div>
      {legend && (
        <ul className="share-legend" aria-hidden>
          {w.share.map((x) => (
            <li key={x.kind}>
              <KindKey kind={x.kind}>
                {kindLabel(x.kind)} <span className="muted">{pct(x.share)}</span>
              </KindKey>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
