// The loading screen while a session opens, and the small spinner the sidebar shows while Claude is asked again.
// Each stage of the load is a line: done ones say "done", the current one spins. While Claude is being asked, a timer
// counts the seconds so a slow answer doesn't look like a hang. Motion stops for prefers-reduced-motion; the words
// carry the state either way.
import { useEffect, useState } from 'react';
import { ASKING } from '../lib/load.ts';

/** The stages in the order App and loadSession report them. Unknown messages are shown as the current stage. */
const STAGES = ['Reading the log…', 'Reading what the agent did…', 'Working out the story…', ASKING];

export function Spinner({ size = 16, label }: { size?: number; label?: string }) {
  return (
    <svg className="spinner" width={size} height={size} viewBox="0 0 24 24" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

/** Whole seconds since `since` changed, ticking once a second. */
export function useElapsed(since: unknown): number {
  const [start, setStart] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t0 = Date.now();
    setStart(t0);
    setNow(t0);
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [since]);
  return Math.max(0, Math.floor((now - start) / 1000));
}

export function LoadingScreen({ status }: { status: string }) {
  const at = STAGES.indexOf(status);
  const stages = at === -1 ? [status || 'Loading…'] : STAGES.slice(0, at + 1);
  const asking = status === ASKING;
  const secs = useElapsed(status);
  return (
    <main className="loading" aria-busy="true">
      <div className="loading-card">
        <svg className="loading-mark" width="56" height="56" viewBox="0 0 32 32" fill="none" aria-hidden>
          <path d="m3 19 7-11 9 17L29 9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" pathLength={1} />
        </svg>
        <ol className="loading-steps" role="status" aria-live="polite">
          {stages.map((m) => {
            const current = m === stages[stages.length - 1];
            return (
              <li key={m} data-state={current ? 'current' : 'done'}>
                {current ? <Spinner /> : <span className="loading-done" aria-hidden>✓</span>}
                <span>{m.replace(/…$/, '')}</span>
                {!current && <span className="sr-only">: done</span>}
              </li>
            );
          })}
        </ol>
        {asking && (
          <p className="loading-note">
            {secs}s · A new session usually takes 5 to 30 seconds. A saved answer comes back at once. After 45 seconds the session opens without Claude’s labels.
          </p>
        )}
      </div>
    </main>
  );
}
