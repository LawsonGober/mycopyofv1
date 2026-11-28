// The step drawer (from Rahul's views): any step chip in any view opens it. It shows the steps around this one, what
// the agent said before it, the diff or output, and the raw JSONL record. ←/→ (or j/k) walk step to step; Esc closes.
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { eventChanges } from '@atv/evidence';
import { commandOf } from '@atv/ingest';
import type { TraceEvent } from '@atv/model';
import { useSession } from '../lib/load.ts';
import { CATEGORY, headline, offset, typingIn } from '../lib/format.ts';
import { CertaintyLabel } from './Certainty.tsx';
import { Diff } from './Diff.tsx';
import { openStep, StepChip } from './StepChip.tsx';
import { ImageStrip } from './ImageStrip.tsx';

const AROUND = 3;

export function StepDrawer({ stepId }: { stepId: string }) {
  const { session: s, rawLines } = useSession();
  const e = s.byId.get(stepId);
  const panel = useRef<HTMLDivElement>(null);
  const returnTo = useRef<Element | null>(null);

  useEffect(() => {
    returnTo.current = document.activeElement;
    panel.current?.focus();
    return () => (returnTo.current as HTMLElement | null)?.focus?.();
  }, []);

  useEffect(() => {
    if (!e) return;
    const onKey = (ev: KeyboardEvent) => {
      if (typingIn(ev.target) || ev.metaKey || ev.ctrlKey || ev.altKey) return;
      const go = (d: number) => {
        const next = s.events[e.seq + d];
        if (next) openStep(next.id, { replace: true });
        ev.preventDefault();
      };
      if (ev.key === 'Escape') {
        openStep(null);
        ev.preventDefault();
      } else if (ev.key === 'ArrowRight' || ev.key === 'j') go(1);
      else if (ev.key === 'ArrowLeft' || ev.key === 'k') go(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [e, s.events]);

  if (!e) {
    return (
      <Frame panel={panel} title="Step not found" sub="This session has no step with that id.">
        <p className="muted">The link may come from another session.</p>
      </Frame>
    );
  }

  const prev = s.events[e.seq - 1];
  const next = s.events[e.seq + 1];
  const around = s.events.slice(Math.max(0, e.seq - AROUND), e.seq + AROUND + 1);
  const reason = e.reasonIds.map((id) => s.byId.get(id)).find((r) => r?.category === 'message');
  const said = e.purpose || reason?.text;
  const cmd = commandOf(e.input);
  const changes = e.category === 'edit' ? eventChanges(s, e) : [];
  const isText = e.category === 'prompt' || e.category === 'message' || e.category === 'thinking';
  const raw = e.raw ? [e.raw.line, e.raw.resultLine].filter((n): n is number => !!n) : [];

  return (
    <Frame
      panel={panel}
      title={headline(e, 200)}
      sub={`${CATEGORY[e.category].label} · step ${e.seq + 1} of ${s.events.length}${s.scope ? ` in the period (step ${s.scope.from + e.seq + 1} of ${s.scope.total} in the session)` : ''}${e.ts != null ? ' · ' + offset(e.ts, s.startedAt) : ''}${e.agentId !== 'main' ? ` · sub-agent ${e.agentId}` : ''}`}
      nav={
        <>
          <button className="icon-btn" disabled={!prev} onClick={() => prev && openStep(prev.id, { replace: true })} aria-label="Previous step">
            <ChevronLeft size={18} aria-hidden />
          </button>
          <button className="icon-btn" disabled={!next} onClick={() => next && openStep(next.id, { replace: true })} aria-label="Next step">
            <ChevronRight size={18} aria-hidden />
          </button>
        </>
      }
    >
      <section aria-labelledby="sd-around">
        <h3 id="sd-around">Around this step</h3>
        <div className="around">
          {around.map((x) => (
            <div key={x.id}>
              <StepChip e={x} />
            </div>
          ))}
        </div>
      </section>

      {isText && e.text && (
        <section aria-labelledby="sd-text">
          <h3 id="sd-text">
            {e.category === 'prompt' ? 'You asked' : e.category === 'thinking' ? 'Reasoning' : 'Agent said'} <CertaintyLabel always c="Recorded" />
          </h3>
          {e.category === 'prompt' ? <pre className="block">{e.text}</pre> : <blockquote className="said">{e.text}</blockquote>}
        </section>
      )}
      {e.images && e.images.length > 0 && <ImageStrip images={e.images} title={e.category === 'prompt' ? 'Images you attached' : 'Images it returned'} id="sd-images" />}


      {!isText && (
        <section aria-labelledby="sd-said">
          <h3 id="sd-said">
            Agent said <CertaintyLabel always c={said ? 'Recorded' : 'Unknown'} />
          </h3>
          {said ? (
            <>
              <blockquote className="said">{said.replace(/\s+/g, ' ').trim().slice(0, 600)}</blockquote>
              <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                {e.purpose ? 'Its note on this call.' : <>Visible text just before the call, at <StepChip e={reason!} label={`step ${reason!.seq + 1}`} />.</>}
              </p>
            </>
          ) : (
            <p className="muted">The agent wrote nothing visible before this step.</p>
          )}
        </section>
      )}

      {cmd && (
        <section aria-labelledby="sd-cmd">
          <h3 id="sd-cmd">Command</h3>
          <pre className="block">{cmd}</pre>
        </section>
      )}

      {changes.length > 0 && (
        <section aria-labelledby="sd-diff">
          <h3 id="sd-diff">
            Change <CertaintyLabel always c={changes.some((c) => c.fragment || c.approx) ? 'Derived' : 'Recorded'} />
          </h3>
          {changes.map((c) => (
            <div className="diff" key={c.path} role="group" aria-label={`Changes to ${c.display}`} tabIndex={0}>
              <div className="diff-file">
                <span>{c.display}</span>
                {c.created && <span className="badge tone-good">New file</span>}
                {c.deleted && <span className="badge tone-bad">Deleted</span>}
                <span style={{ marginLeft: 'auto' }}>
                  <span className="delta-add">+{c.added}</span>
                  <span className="delta-del">−{c.removed}</span>
                </span>
              </div>
              {c.lines.length ? <Diff lines={c.lines} /> : <div className="diff-gap">The log doesn’t record what changed.</div>}
              {(c.fragment || c.approx) && <div className="diff-gap">{c.fragment ? 'Only the changed snippet is known; line numbers are relative to it.' : 'Rebuilt from a shell command, so it may not be exact.'}</div>}
            </div>
          ))}
        </section>
      )}
      {e.category === 'edit' && !changes.length && e.edits.length > 0 && <p className="muted">The edit didn’t apply, or the log doesn’t say what it changed.</p>}

      {/* Output that is only image placeholders adds nothing when the images themselves are shown above. */}
      {!isText && e.output && !(e.images?.some((i) => i.dataUrl) && /^(\s*\[image\]\s*)+$/.test(e.output)) && <Output e={e} />}

      <section aria-labelledby="sd-raw">
        <h3 id="sd-raw">
          Raw record <CertaintyLabel always c="Recorded" />
        </h3>
        {raw.length ? (
          raw.map((n) => (
            <details key={n}>
              <summary className="mono">
                {e.raw!.file} line {n}
                {n === e.raw!.resultLine ? ' (result)' : ''}
              </summary>
              <pre className="block">{pretty(rawLines[n - 1])}</pre>
            </details>
          ))
        ) : (
          <p className="muted">No raw record is linked to this step.</p>
        )}
      </section>
    </Frame>
  );
}

function Output({ e }: { e: TraceEvent }) {
  const out = (e.output || '').replace(/\s+$/, '');
  const lines = out.split('\n');
  const shown = lines.length > 60 ? '…\n' + lines.slice(-60).join('\n') : out;
  return (
    <section aria-labelledby="sd-out">
      <h3 id="sd-out">
        {e.status === 'error' ? 'Error output' : 'Output'} {e.testResult && <span className={`badge ${e.testResult === 'pass' ? 'tone-good' : 'tone-bad'}`}>{e.testResult === 'pass' ? 'Passed' : 'Failed'}</span>}
        {e.status === 'error' && !e.testResult && <span className="badge tone-bad">{e.exitCode != null ? `Exit ${e.exitCode}` : 'Error'}</span>}
      </h3>
      <pre className={`block ${e.status === 'error' ? 'err' : ''}`} tabIndex={0}>{shown}</pre>
      {lines.length > 60 && <p className="muted" style={{ fontSize: 12 }}>Showing the last 60 of {lines.length} lines.</p>}
    </section>
  );
}

/** Long base64 values (embedded images) as one short line: the image itself is shown above, not as text. */
function elideBase64(_key: string, v: unknown, parent?: unknown): unknown {
  if (typeof v !== 'string' || v.length < 1000) return v;
  const m = v.match(/^data:([\w/+.-]+);base64,/);
  const body = m ? v.slice(m[0].length) : v;
  if (!/^[A-Za-z0-9+/=\r\n]+$/.test(body.slice(0, 4000))) return v;
  const kind = m?.[1] ?? ((parent as { media_type?: string } | undefined)?.media_type || 'data');
  return `[${Math.round((body.length * 3) / 4 / 1024)} KB of base64 data (${kind}), shown as an image above]`;
}

function pretty(line: string | undefined): string {
  if (!line) return '(line not available)';
  try {
    const s = JSON.stringify(
      JSON.parse(line, function (this: unknown, k, v) {
        return elideBase64(k, v, this);
      }),
      null,
      2,
    );
    return s.length > 20000 ? s.slice(0, 20000) + '\n… (truncated for display)' : s;
  } catch {
    return line;
  }
}

function Frame({ panel, title, sub, nav, children }: { panel: React.RefObject<HTMLDivElement | null>; title: string; sub: string; nav?: React.ReactNode; children: React.ReactNode }) {
  return (
    <>
      <div className="drawer-scrim" onClick={() => openStep(null)} aria-hidden />
      <aside className="drawer" role="dialog" aria-modal="true" aria-labelledby="sd-title" ref={panel} tabIndex={-1}>
        <header className="drawer-head">
          <div className="grow">
            <h2 id="sd-title">{title}</h2>
            <div className="sub">{sub}</div>
          </div>
          {nav}
          <button className="icon-btn" onClick={() => openStep(null)} aria-label="Close step">
            <X size={18} aria-hidden />
          </button>
        </header>
        <div className="drawer-body">{children}</div>
        <footer className="drawer-foot">
          <span>
            <span className="kbd">←</span> <span className="kbd">→</span> or <span className="kbd">j</span> <span className="kbd">k</span> move between steps
          </span>
          <span>
            <span className="kbd">Esc</span> closes
          </span>
        </footer>
      </aside>
    </>
  );
}
