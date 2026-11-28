// A view as a card on the overview or a task page: its icon and title, and the reason it applies to this session when it
// has one (the view's `relevance.why`, with its certainty when that is Inferred or Unknown). Opens the view, scoped to `task` when
// one is given. The plan's small sketch of each view (an optional `thumb` in the manifest) is not built yet.
import type { SweTask } from '@atv/model';
import { CertaintyLabel } from './Certainty.tsx';
import { ALWAYS_AVAILABLE } from '../views/define.ts';
import { navigate, useRoute } from '../lib/router.ts';
import type { ViewState } from '../views/nav.ts';

export function ViewCard({ state: { view: v, relevance: r }, task }: { state: ViewState; task: SweTask | null }) {
  const route = useRoute();
  const I = v.icon;
  const open = () => route.page === 'session' && navigate({ ...route, task, view: v.id, step: null, file: null });
  return (
    <button className="card view-card" data-view={v.id} onClick={open}>
      <span className="vc-head">
        <I size={18} aria-hidden />
        <span className="vc-title">{v.title}</span>
        {r.state === 'suggested' && <span className="vc-tag">Suggested</span>}
      </span>
      {r !== ALWAYS_AVAILABLE && (
        <span className="vc-why muted small">
          {r.why} <CertaintyLabel c={r.certainty ?? 'Derived'} />
        </span>
      )}
    </button>
  );
}
