// The layered side panel every prototype page shares. Picking a mark on the page opens it; each pick inside goes one
// layer deeper (a stack of node ids), and Back goes up one. A page resolves its own ids; "step:<id>" is the same
// everywhere: the step record (the change, the command and its output, what the agent said), with a link to the full
// step drawer. Keys: Esc goes up a layer, then closes.
import { useEffect, useRef, type ReactNode } from 'react';
import { ArrowLeft, ChevronRight, ExternalLink, X } from 'lucide-react';
import { eventChanges, type Mark } from '@atv/evidence';
import type { Certainty } from '@atv/model';
import { CertaintyLabel } from '../components/Certainty.tsx';
import { Diff } from '../components/Diff.tsx';
import { openStep } from '../components/StepChip.tsx';
import { headline, typingIn } from '../lib/format.ts';
import { useSession } from '../lib/load.ts';
import { useRoute } from '../lib/router.ts';

export interface PanelNode {
  title: string;
  sub?: ReactNode;
  body: ReactNode;
}

const GLYPH: Record<Mark, string> = { yes: '✓', weak: '!', no: '✕', unknown: '?', na: '–' };
export const MARK_WORD: Record<Mark, string> = { yes: 'Yes', weak: 'Weak', no: 'No', unknown: 'Not checked', na: 'Does not apply' };

/** A status glyph. Decorative: the word goes in the text or the accessible name beside it. */
export function Glyph({ m, big }: { m: Mark; big?: boolean }) {
  return (
    <span className={`pg pg-${m}${big ? ' big' : ''}`} aria-hidden>
      {GLYPH[m]}
    </span>
  );
}

/** A row that opens the next layer. */
export function Go({ to, title, detail, lead, push }: { to: string; title: ReactNode; detail?: ReactNode; lead?: ReactNode; push: (id: string) => void }) {
  return (
    <li>
      <button className="pp-go" onClick={() => push(to)}>
        <span className="pp-lead">{lead}</span>
        <span className="pp-t">{title}</span>
        {detail && <span className="pp-d">{detail}</span>}
        <ChevronRight size={16} className="pp-chev" aria-hidden />
      </button>
    </li>
  );
}

/** A row with nothing deeper. */
export function Row({ title, detail, lead }: { title: ReactNode; detail?: ReactNode; lead?: ReactNode }) {
  return (
    <li>
      <div className="pp-go static">
        <span className="pp-lead">{lead}</span>
        <span className="pp-t">{title}</span>
        {detail && <span className="pp-d">{detail}</span>}
      </div>
    </li>
  );
}

/** Rows for a set of steps: one row each, opening the step record. */
export function StepRows({ ids, push, max = 12 }: { ids: string[]; push: (id: string) => void; max?: number }) {
  const { session: s } = useSession();
  const evs = ids.map((id) => s.byId.get(id)).filter((e) => !!e);
  return (
    <ul className="pp-list">
      {evs.slice(0, max).map((e) => (
        <Go key={e.id} to={`step:${e.id}`} title={headline(e, 80)} detail={`Step ${e.seq + 1}`} push={push} />
      ))}
      {evs.length > max && <Row title={`And ${evs.length - max} more steps`} />}
    </ul>
  );
}

export function Section({ title, c, children }: { title: string; c?: Certainty; children: ReactNode }) {
  return (
    <section className="pp-sec">
      <h3>
        {title} {c && <CertaintyLabel c={c} always />}
      </h3>
      {children}
    </section>
  );
}

/** The step record: the bottom layer on every page. */
export function stepNode(id: string, s: ReturnType<typeof useSession>['session']): PanelNode {
  const e = s.byId.get(id);
  if (!e) return { title: 'Step not found', body: <p className="muted">This session has no step with that id.</p> };
  const changes = e.category === 'edit' || e.edits.length ? eventChanges(s, e) : [];
  const reason = e.reasonIds.map((r) => s.byId.get(r)).find((r) => r?.category === 'message');
  const said = e.purpose || reason?.text;
  const out = (e.output || '').replace(/\s+$/, '');
  const lines = out.split('\n');
  return {
    title: headline(e, 120),
    sub: `Step ${e.seq + 1}`,
    body: (
      <>
        {changes.map((c) => (
          <Section key={c.path} title="Change" c={c.fragment || c.approx ? 'Derived' : 'Recorded'}>
            <p className="mono pp-file">
              {c.display} <span className="delta-add">+{c.added}</span> <span className="delta-del">−{c.removed}</span>
            </p>
            <div className="diff" tabIndex={0} role="group" aria-label={`Changes to ${c.display}`}>
              {c.lines.length ? <Diff lines={c.lines} maxRows={120} /> : <div className="diff-gap">The log doesn’t record what changed.</div>}
            </div>
          </Section>
        ))}
        {e.subtitle && !changes.length && (
          <Section title="Command" c="Recorded">
            <pre className="block" tabIndex={0}>
              {e.subtitle}
            </pre>
          </Section>
        )}
        {out && !changes.length && (
          <Section title={e.status === 'error' ? 'Error output' : 'Output'} c="Recorded">
            <pre className={`block ${e.status === 'error' ? 'err' : ''}`} tabIndex={0}>
              {lines.length > 40 ? '…\n' + lines.slice(-40).join('\n') : out}
            </pre>
          </Section>
        )}
        {(e.category === 'message' || e.category === 'prompt') && e.text && (
          <Section title={e.category === 'prompt' ? 'You asked' : 'Agent said'} c="Recorded">
            <blockquote className="said">{e.text.slice(0, 1200)}</blockquote>
          </Section>
        )}
        {e.category !== 'message' && e.category !== 'prompt' && (
          <Section title="Agent said" c={said ? 'Recorded' : 'Unknown'}>
            {said ? <blockquote className="said">{said.replace(/\s+/g, ' ').trim().slice(0, 500)}</blockquote> : <p className="muted">It wrote nothing visible before this step.</p>}
          </Section>
        )}
        <button className="btn pp-full" onClick={() => openStep(e.id)}>
          <ExternalLink size={14} aria-hidden /> Open the full step
        </button>
      </>
    ),
  };
}

/** The panel itself: the top of the stack, with Back to the layer under it. */
export function Panel({ stack, setStack, resolve }: { stack: string[]; setStack: (s: string[]) => void; resolve: (id: string, push: (id: string) => void) => PanelNode }) {
  const { session: s } = useSession();
  const route = useRoute();
  const head = useRef<HTMLHeadingElement>(null);
  const top = stack[stack.length - 1];
  const push = (id: string) => setStack([...stack, id]);
  const node = (id: string) => (id.startsWith('step:') ? stepNode(id.slice(5), s) : resolve(id, push));
  const n = node(top);
  const prev = stack.length > 1 ? node(stack[stack.length - 2]) : null;

  useEffect(() => {
    head.current?.focus();
  }, [top]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (route.page === 'session' && (route.step || route.file)) return; // the step drawer is on top
      if (e.key !== 'Escape' || typingIn(e.target)) return;
      e.preventDefault();
      setStack(stack.slice(0, -1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stack, setStack, route]);

  return (
    <aside className="pp-panel" aria-labelledby="pp-title">
      <header className="pp-head">
        {prev && (
          <button className="pp-back" onClick={() => setStack(stack.slice(0, -1))}>
            <ArrowLeft size={15} aria-hidden /> <span>{prev.title}</span>
          </button>
        )}
        <h2 id="pp-title" ref={head} tabIndex={-1}>
          {n.title}
        </h2>
        <button className="icon-btn pp-x" onClick={() => setStack([])} aria-label="Close the panel" title="Close">
          <X size={18} aria-hidden />
        </button>
        {n.sub && <div className="pp-sub">{n.sub}</div>}
      </header>
      <div className="pp-body">{n.body}</div>
      <footer className="drawer-foot">
        <span>
          <span className="kbd">Esc</span> {stack.length > 1 ? 'back one layer' : 'closes'}
        </span>
      </footer>
    </aside>
  );
}
