// The overview's notes under the timeline. "Worth checking": up to four rows the chain names (last run failed, tests
// weakened, changes no run came after, undone work); hovering one lights up its marks on the timeline, picking it opens
// the view that answers it or the first mark. "About this log", folded: the session's stats and what the log couldn't
// tell us (skipped lines and notes), never hidden but not the first thing on the page.
import { AlertTriangle, CircleAlert, CircleHelp, Undo2, type LucideIcon } from 'lucide-react';
import type { ChainCheck, CheckId } from '@atv/evidence';
import { skipReport } from '@atv/ingest';
import { BoxScore } from '../components/BoxScore.tsx';
import { CertaintyLabel } from '../components/Certainty.tsx';
import { HealthBanner } from '../components/HealthBanner.tsx';
import { useSession } from '../lib/load.ts';
import { navigate, useRoute } from '../lib/router.ts';
import { useViews } from '../views/registry.ts';

const CHECK_ICON: Record<CheckId, { icon: LucideIcon; tone: string }> = {
  failing: { icon: CircleAlert, tone: 'bad' },
  weakened: { icon: AlertTriangle, tone: 'warn' },
  untested: { icon: CircleHelp, tone: 'neutral' },
  undone: { icon: Undo2, tone: 'neutral' },
};

export function WorthChecking({ checks, hl, setHl, onPick }: { checks: ChainCheck[]; hl: CheckId | null; setHl: (c: CheckId | null) => void; onPick: (id: string) => void }) {
  const { shown } = useViews();
  const route = useRoute();
  return (
    <section className="wh-sec" aria-labelledby="wh-check">
      <h2 id="wh-check" className="wh-h">
        Worth checking
      </h2>
      <ul className="wh-checks">
        {checks.map((c) => {
          const v = c.view ? shown.find((x) => x.view.id === c.view)?.view : undefined;
          const { icon: I, tone } = CHECK_ICON[c.id];
          const open = () => {
            if (v && route.page === 'session') navigate({ ...route, view: v.id, step: null, file: null });
            else {
              if (c.nodeIds[0]) onPick(c.nodeIds[0]);
            }
          };
          return (
            <li key={c.id}>
              <button className={hl === c.id ? 'wh-check hl' : 'wh-check'} onClick={open} onMouseEnter={() => setHl(c.id)} onMouseLeave={() => setHl(null)} onFocus={() => setHl(c.id)} onBlur={() => setHl(null)}>
                <span className={`wh-k tone-${tone}`} aria-hidden>
                  <I size={17} />
                </span>
                <span className="wh-t">{c.title}</span>
                <span className="wh-d">
                  {c.detail} <CertaintyLabel c={c.certainty} />
                </span>
                <span className="wh-v">{v ? `${v.title} →` : `Show ${c.nodeIds.length === 1 ? 'it' : 'the first'}`}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The session's stats bar and the log notes, folded. The summary says when lines were skipped. */
export function LogNotes() {
  const { session: s } = useSession();
  const skipped = skipReport(s.health);
  const notes = s.health.notes.length;
  const said = [skipped.total ? `${skipped.total.toLocaleString()} line${skipped.total === 1 ? '' : 's'} skipped` : '', notes ? `${notes} note${notes === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
  return (
    <details className="card log-notes">
      <summary>
        About this log{said && <span className="muted small log-notes-sub"> {said}</span>}
      </summary>
      <BoxScore />
      <HealthBanner health={s.health} />
    </details>
  );
}
