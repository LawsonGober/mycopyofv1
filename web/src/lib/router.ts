// URL hash routing: #/p/<project>/s/<session>[/t/<task>][/<view>]?step=<id>&file=<path>
//   …/s/<session>                  the session's home
//   …/s/<session>/t/<task>         a SWE task's page
//   …/s/<session>/t/<task>/<view>  a view, scoped to that task
//   …/s/<session>/<view>           a view, unscoped (cross-task views, the flat fallback list, and every older link)
// `file` opens the file drawer (Merge view); `step` opens the step drawer, which stacks above it.
// A hash route needs no server support, so the same build works from the Node server, file:// and Electron.
// The router doesn't know which views exist: `view` is whatever the URL says, and ViewHost resolves it (an unknown
// or missing view opens the session's home view). That keeps adding a view free of router changes. The same goes for
// `task`: the router passes it through, and the shell checks it against SWE_TASKS. No view may have the id "t".
import { useSyncExternalStore } from 'react';

export type Route =
  | { page: 'start' }
  | { page: 'session'; project: string; session: string; view: string | null; step: string | null; file?: string | null; task?: string | null };

export function parseHash(hash: string): Route {
  const h = hash.replace(/^#/, '');
  const [path, query = ''] = h.split('?');
  const parts = path.split('/').filter(Boolean);
  if (parts[0] === 'p' && parts[2] === 's' && parts.length >= 4) {
    const scoped = parts[4] === 't' && !!parts[5];
    const task = scoped ? decodeURIComponent(parts[5]) : null;
    const v = scoped ? parts[6] : parts[4];
    const view = v ? decodeURIComponent(v) : null;
    const q = new URLSearchParams(query);
    const step = q.get('step');
    const file = q.get('file');
    return { page: 'session', project: decodeURIComponent(parts[1]), session: decodeURIComponent(parts[3]), view, step: step || null, ...(file ? { file } : {}), ...(task ? { task } : {}) };
  }
  return { page: 'start' };
}

export function formatRoute(r: Route): string {
  if (r.page === 'start') return '#/';
  const params = [r.step ? `step=${encodeURIComponent(r.step)}` : '', r.file ? `file=${encodeURIComponent(r.file)}` : ''].filter(Boolean);
  const q = params.length ? `?${params.join('&')}` : '';
  return `#/p/${encodeURIComponent(r.project)}/s/${encodeURIComponent(r.session)}${r.task ? `/t/${encodeURIComponent(r.task)}` : ''}${r.view ? `/${encodeURIComponent(r.view)}` : ''}${q}`;
}

export function navigate(r: Route, opts: { replace?: boolean } = {}) {
  const h = formatRoute(r);
  if (location.hash === h) return;
  if (opts.replace) history.replaceState(null, '', h);
  else history.pushState(null, '', h);
  // pushState doesn't fire hashchange; tell subscribers ourselves
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

const subscribe = (cb: () => void) => {
  window.addEventListener('hashchange', cb);
  return () => window.removeEventListener('hashchange', cb);
};
const snapshot = () => location.hash;

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, snapshot, () => '');
  return parseHash(hash);
}
