// Memory edits (docs): what the agent wrote into the project's memory and instruction files in this session.
//
//   ┌ Timeline: the shared chain of changes (timeline/), cut to the steps that changed or read a knowledge file ──────┐
//   ┌ Files ─ grouped by kind, each with  ┐ ┌ the picked file: its change over the session as a diff, whether the    ┐
//   │ created / changed / deleted, lines  │ │ memory index lists it, the steps that changed or read it; your request │
//   │ in and out, and its flags           │ │ and what the agent said before it, at the bottom                       │
//
// Everything is Recorded or Derived (knowledgeEdits in @atv/evidence). This project only: the person's own
// ~/.claude/CLAUDE.md and other projects' memories are left out for now. Keys: j / k move between files.
import { useEffect, useMemo, useState } from 'react';
import { KNOWLEDGE_KIND, knowledgeEdits, type KnowledgeEdit, type KnowledgeOp } from '@atv/evidence';
import type { KnowledgeKind, Session } from '@atv/model';
import { CertaintyLabel } from '../../components/Certainty.tsx';
import { Diff } from '../../components/Diff.tsx';
import { StepChip } from '../../components/StepChip.tsx';
import { cx, typingIn } from '../../lib/format.ts';
import { useSession } from '../../lib/load.ts';
import { Timeline } from '../../timeline/Timeline.tsx';
import { ViewFrame } from '../ViewFrame.tsx';
import '../shared/panels.css';
import './memory.css';

const OP: Record<KnowledgeOp, { label: string; tone: string }> = {
  created: { label: 'Created', tone: 'tone-good' },
  changed: { label: 'Changed', tone: 'tone-info' },
  deleted: { label: 'Deleted', tone: 'tone-bad' },
};
const KIND_ORDER: KnowledgeKind[] = ['instructions', 'memory-index', 'memory'];
const cache = new WeakMap<Session, KnowledgeEdit[]>();

export function MemoryView() {
  const { session: s } = useSession();
  const edits = useMemo(() => cache.get(s) ?? cache.set(s, knowledgeEdits(s)).get(s)!, [s]);
  // the list's order (grouped by kind), so j / k walk what is on screen
  const ordered = useMemo(() => KIND_ORDER.flatMap((k) => edits.filter((e) => e.kind === k)), [edits]);
  const [pick, setPick] = useState<string | null>(null);
  const cur = ordered.find((e) => e.path === pick) ?? ordered[0] ?? null;
  // the timeline shows only the steps that changed or read these files; picking a mark picks its file too
  const steps = useMemo(() => {
    const ids = new Set(edits.flatMap((e) => [...e.steps, ...e.reads].map((x) => x.id)));
    return { ids, key: 'knowledge', empty: 'No change to a memory or instruction file at this detail.' };
  }, [edits]);
  const [mark, setMark] = useState<string | null>(null);
  const onMark = (id: string | null) => {
    setMark(id);
    const step = id?.startsWith('n:') ? id.slice(2) : null;
    const file = step && edits.find((e) => e.steps.some((x) => x.id === step) || e.reads.some((x) => x.id === step));
    if (file) setPick(file.path);
  };

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (typingIn(ev.target) || ev.metaKey || ev.ctrlKey || ev.altKey || !cur) return;
      if (ev.key !== 'j' && ev.key !== 'k') return;
      const i = ordered.indexOf(cur);
      const next = ordered[Math.max(0, Math.min(ordered.length - 1, i + (ev.key === 'j' ? 1 : -1)))];
      if (next) {
        setPick(next.path);
        document.getElementById(rowId(next.path))?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ordered, cur]);

  return (
    <ViewFrame id="memory" placeholder={false}>
      {!edits.length ? (
        <p className="muted">The agent didn’t change a memory or instruction file in this session.</p>
      ) : (
        <>
          <Timeline steps={steps} selected={mark} onSelect={onMark} />
          <div className="me-cols">
            <nav className="card me-list" aria-labelledby="me-files">
              <h2 id="me-files">Files</h2>
              {KIND_ORDER.map((k) => {
                const group = edits.filter((e) => e.kind === k);
                if (!group.length) return null;
                return (
                  <div key={k} className="me-group">
                    <h3>{KNOWLEDGE_KIND[k].plural}</h3>
                    <ul className="me-rows">
                      {group.map((e) => (
                        <li key={e.path}>
                          <FileRow e={e} current={e === cur} onPick={() => setPick(e.path)} />
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </nav>
            {cur && <Detail e={cur} />}
          </div>
        </>
      )}
    </ViewFrame>
  );
}

const rowId = (path: string) => 'me-row-' + path.replace(/[^\w-]/g, '_');

function FileRow({ e, current, onPick }: { e: KnowledgeEdit; current: boolean; onPick: () => void }) {
  const total = Math.max(1, e.added + e.removed);
  return (
    <button id={rowId(e.path)} className={cx('me-row', current && 'on')} onClick={onPick} aria-current={current ? 'true' : undefined}>
      <span className={cx('badge', OP[e.op].tone)}>{OP[e.op].label}</span>
      <span className="me-name mono">{e.name}</span>
      <span className="me-churn" aria-label={`${e.added} lines added, ${e.removed} removed`}>
        <span className="me-bar" aria-hidden>
          <span className="add" style={{ width: `${(e.added / total) * 100}%` }} />
          <span className="del" style={{ width: `${(e.removed / total) * 100}%` }} />
        </span>
        <span className="mono muted" aria-hidden>
          +{e.added} −{e.removed}
        </span>
      </span>
      {(e.indexed === false || !e.asked) && (
        <span className="me-flags">
          {e.indexed === false && <span className="badge tone-warn">Not in MEMORY.md</span>}
          {!e.asked && (
            <span className="badge" title="Your request before it doesn’t mention memory, CLAUDE.md or AGENTS.md">
              Not asked
            </span>
          )}
        </span>
      )}
    </button>
  );
}

function Detail({ e }: { e: KnowledgeEdit }) {
  const readsAfter = e.reads.filter((r) => r.seq > e.steps[e.steps.length - 1].seq);
  return (
    <section className="card me-detail" aria-labelledby="me-detail-title">
      <header className="me-detail-head">
        <h2 id="me-detail-title" className="mono">
          {e.name}
        </h2>
        <span className={cx('badge', OP[e.op].tone)}>{OP[e.op].label}</span>
        <span className="badge">{KNOWLEDGE_KIND[e.kind].label}</span>
        {e.note?.type && <span className="badge tone-neutral">{e.note.type}</span>}
      </header>
      {e.note?.description && <p className="me-desc">{e.note.description}</p>}
      {e.kind === 'memory' && e.op !== 'deleted' && (
        <p className="me-index">
          {e.indexed === true && <span className="badge tone-good">In MEMORY.md</span>}
          {e.indexed === false && (
            <>
              <span className="badge tone-warn">Not in MEMORY.md</span> <span className="muted">The next session won’t see it unless it opens the file.</span>
            </>
          )}
          {e.indexed == null && (
            <>
              <span className="muted">MEMORY.md</span> <CertaintyLabel c="Unknown" />
            </>
          )}
        </p>
      )}
      <div className="me-diff diff">
        {e.lines.length ? <Diff lines={e.lines} context={e.kind === 'memory' ? 40 : 3} /> : <p className="muted">The log doesn’t hold this change’s text.</p>}
      </div>
      {e.fragment && e.lines.length > 0 && <p className="muted me-small">Only the changed parts are in the log, not the whole file.</p>}
      <dl className="me-facts">
        <dt>Changed</dt>
        <dd className="chip-row">
          {e.steps.map((x) => (
            <StepChip key={x.id} e={x} />
          ))}
        </dd>
        {readsAfter.length > 0 && (
          <>
            <dt>Read after</dt>
            <dd className="chip-row">
              {readsAfter.map((x) => (
                <StepChip key={x.id} e={x} />
              ))}
            </dd>
          </>
        )}
      </dl>
      {(e.request || e.said) && (
        <div className="me-words">
          {e.request && (
            <figure>
              <figcaption>
                Your request <span className="muted">· {e.asked ? 'names memory or an instruction file' : 'doesn’t name memory or an instruction file'}</span>
              </figcaption>
              <blockquote className="said">{clip(e.request.text ?? '', 420)}</blockquote>
            </figure>
          )}
          {e.said && (
            <figure>
              <figcaption>Agent said</figcaption>
              <blockquote className="said">{clip(e.said.text ?? '', 420)}</blockquote>
            </figure>
          )}
        </div>
      )}
    </section>
  );
}

const clip = (t: string, n: number) => {
  const s = t.replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};
