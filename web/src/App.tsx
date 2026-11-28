// Routes: the start screen, or one session seen through one of its views (views/registry.ts decides which).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, splitSessionKey } from './lib/api.ts';
import { askClaudeAgain, ClaudeControlContext, loadPeriod, loadSession, PeriodContext, SessionContext, type Loaded } from './lib/load.ts';
import type { Period } from '@atv/evidence';
import { LoadingScreen } from './components/Loading.tsx';
import { navigate, useRoute } from './lib/router.ts';
import { resetUi } from './lib/store.ts';
import { skipReport } from '@atv/ingest';
import { Shell } from './shell/Shell.tsx';
import { pendingFile, Start, type LastOpened } from './Start.tsx';
import { ViewHost } from './views/ViewHost.tsx';

export function App() {
  const route = useRoute();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [status, setStatus] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const current = useRef<Loaded | null>(null);
  current.current = loaded;
  // the log's text, kept to analyze a period of it again; and the period the other pages are limited to
  const source = useRef<{ text: string; name: string } | null>(null);
  const [period, setPeriod] = useState<Period | null>(null);
  const [scoped, setScoped] = useState<Loaded | null>(null);
  const [scoping, setScoping] = useState(false);

  const want = route.page === 'session' ? `${route.project}\n${route.session}` : null;
  const have = loaded ? `${loaded.project.key}\n${loaded.sessionKey}` : null;

  useEffect(() => {
    if (route.page !== 'session' || want === have) return;
    let cancelled = false;
    setError(null);
    setLoaded(null);
    setAsking(false);
    setPeriod(null);
    setScoped(null);
    source.current = null;
    resetUi();
    (async () => {
      let text: string;
      let name: string;
      let label: string;
      if (route.project === 'file') {
        const f = pendingFile.current;
        if (!f || `file:${f.name}` !== route.session) throw new Error('A file opened from disk can’t be reopened from a link. Open it again from the start screen.');
        ({ text, name } = f);
        label = 'Opened file';
      } else {
        const ref = splitSessionKey(route.session);
        if (!ref) throw new Error('This link doesn’t name a session.');
        setStatus('Reading the log…');
        text = await api.log(ref);
        name = ref.id.split(/[\\/]/).pop() || ref.id;
        label = route.project.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || route.project;
      }
      const l = await loadSession(text, name, { key: route.project, label }, route.session, setStatus);
      if (cancelled) return;
      source.current = { text, name };
      setLoaded(l);
      if (route.project !== 'file') {
        const last: LastOpened = { project: route.project, session: route.session, label, title: l.title.slice(0, 60), when: Date.now(), skipped: skipReport(l.session.health).text };
        try {
          localStorage.setItem('atv.last', JSON.stringify(last));
        } catch {}
      }
    })().catch((e) => !cancelled && setError(String((e as Error).message || e)));
    return () => {
      cancelled = true;
    };
  }, [want]); // the route fields it reads are all encoded in `want`

  // "Refresh insights": the session stays on screen with the old answer while the new one comes; then every view and
  // the sidebar follow the new tags. Dropped if another session opened meanwhile.
  const askAgain = useCallback(() => {
    const l = current.current;
    if (!l || asking) return;
    setAsking(true);
    askClaudeAgain(l)
      .then((next) => {
        if (current.current === l) setLoaded(next);
      })
      .finally(() => setAsking(false));
  }, [asking]);
  const control = useMemo(() => ({ asking, askAgain }), [asking, askAgain]);

  // A picked period: analyze just those steps; rebuilt when the session or Claude's answer changes.
  useEffect(() => {
    if (!period || !loaded || !source.current) {
      setScoped(null);
      return;
    }
    let cancelled = false;
    setScoping(true);
    loadPeriod(loaded, source.current.text, source.current.name, period)
      .then((l) => !cancelled && setScoped(l))
      .catch(() => !cancelled && setPeriod(null))
      .finally(() => !cancelled && setScoping(false));
    return () => {
      cancelled = true;
    };
  }, [period, loaded]);
  const periodControl = useMemo(() => ({ period, full: loaded, busy: scoping, setPeriod }), [period, loaded, scoping]);

  if (route.page === 'start') return <Start />;
  if (error)
    return (
      <main className="loading" role="alert">
        <p>{error}</p>
        <button className="btn" onClick={() => navigate({ page: 'start' })}>
          Choose a session
        </button>
      </main>
    );
  if (!loaded || want !== have) return <LoadingScreen status={status} />;
  // every page reads the period when one is picked
  return (
    <SessionContext.Provider value={(period && scoped) || loaded}>
      <PeriodContext.Provider value={periodControl}>
        <ClaudeControlContext.Provider value={control}>
          <Shell route={route}>
            <ViewHost route={route} />
          </Shell>
        </ClaudeControlContext.Provider>
      </PeriodContext.Provider>
    </SessionContext.Provider>
  );
}
