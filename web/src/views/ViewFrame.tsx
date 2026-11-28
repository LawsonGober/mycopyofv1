// Every view opens with its title (`intro={false}` makes it smaller, for a view that should open on its content).
// Placeholders also list what the view is built from and its suggested owner, so each owner starts from a working,
// routed page. The pain point and task in view.ts are for the team, not shown.
import type { ReactNode } from 'react';
import { useCurrentView } from './define.ts';

/** `id` names the view for whoever reads the code; the title comes from its view.ts. `actions` sit beside the title. */
export function ViewFrame({ id, children, placeholder = true, intro = true, actions }: { id: string; children?: ReactNode; placeholder?: boolean; intro?: boolean; actions?: ReactNode }) {
  const v = useCurrentView();
  if (import.meta.env.DEV && v.id !== id) console.error(`[views] <ViewFrame id="${id}"> is rendered inside the "${v.id}" view`);
  return (
    <>
      <header className={intro ? 'view-head' : 'view-head compact'}>
        <h1 id="view-title">{v.title}</h1>
        {actions && <div className="view-actions">{actions}</div>}
      </header>
      {placeholder && (
        <section className="card placeholder-note" aria-label="About this placeholder">
          <h2>Placeholder</h2>
          <p className="muted">
            This view is not built yet.{v.owner ? ` Suggested owner: ${v.owner}.` : ''} Built from (paths under <span className="mono">experiments/prototypes/mvps/</span>):
          </p>
          <ul>
            {(v.builtFrom ?? []).map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </section>
      )}
      {children}
    </>
  );
}

/** Show the first n items and say how many more there are; big traces reach 1,000+ steps. */
export function Capped<T>({ items, n = 40, render }: { items: T[]; n?: number; render: (x: T, i: number) => ReactNode }) {
  return (
    <>
      {items.slice(0, n).map(render)}
      {items.length > n && <li className="muted">{items.length - n} more not shown</li>}
    </>
  );
}
