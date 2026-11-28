// The sidebar's "Prototype" section (#119), shown only while the switch is on: the four task pages, unscoped.
import { navigate, type Route } from '../lib/router.ts';
import { PROTO_PAGES } from './proto.ts';

type SessionRoute = Extract<Route, { page: 'session' }>;

export function ProtoNav({ route }: { route: SessionRoute }) {
  return (
    <>
      <div className="nav-heading" id="nav-proto">
        Prototype
      </div>
      <ul className="nav-list" aria-labelledby="nav-proto">
        {PROTO_PAGES.map((p) => {
          const I = p.icon;
          return (
            <li key={p.id}>
              <button className="nav-item" aria-current={!route.task && route.view === p.id ? 'page' : undefined} onClick={() => navigate({ ...route, task: null, view: p.id, step: null, file: null })}>
                <I size={18} aria-hidden style={{ color: p.color }} />
                <span>{p.title}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}
