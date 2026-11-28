// Knowledge (cross-task): what the agent is told and remembers about this project, where each piece came from, and
// whether it still holds.
//
//   ┌ Context at start ─ one bar, a segment per file the harness loaded, width by size ─────────────────────────────┐
//   ┌ History ─ knowledge files × the project's sessions: created, changed, deleted, loaded, read. Sessions are     ┐
//   │ columns under day bands with angled titles; picking one opens a Session card under the grid (History.tsx)     │
//   ┌ the picked file: its flags (not on disk, not in MEMORY.md, names files that are gone, changed since this      ┐
//   │ session loaded it), where it came from, and its text                                                          │
//
// Files on disk and the other sessions come from the server (server/knowledge.mjs); this session's own facts come from
// its log. Recorded and Derived only. This project only for now: the person's own ~/.claude/CLAUDE.md and other
// projects' memories are left out (see the note in @atv/evidence knowledge.ts). Every mark, column, file and segment
// has the timeline's styled tooltip (components/FloatTip.tsx) on hover and focus.
import { useEffect, useMemo, useState } from 'react';
import { knowledgeGrid, knowledgeName, lineDiff, missingFiles, projectContext, sessionAbout, sessionKnowledgeTouches, type KnowledgeFileNow, type KnowledgeGrid, type KnowledgeRow, type SessionKnowledge } from '@atv/evidence';
import { hashText, indexedMemories, parseMemoryNote } from '@atv/ingest';
import type { LoadedContext, Session } from '@atv/model';
import { CertaintyLabel } from '../../components/Certainty.tsx';
import { Diff } from '../../components/Diff.tsx';
import { FloatTip, useFloatTip } from '../../components/FloatTip.tsx';
import { api } from '../../lib/api.ts';
import { cx, dateTime, relative, typingIn } from '../../lib/format.ts';
import { useSession } from '../../lib/load.ts';
import { projectRoot } from '../shared/review.ts';
import { ViewFrame } from '../ViewFrame.tsx';
import { History, KnowledgeTip, MAX_COLUMNS, SessionCard, sessionName, tokens, type Flags, type TipOf } from './History.tsx';
import '../shared/panels.css';
import './knowledge.css';

type Data = { state: 'loading' } | { state: 'none'; why: string } | { state: 'ready'; root: string; files: KnowledgeFileNow[]; sessions: SessionKnowledge[]; disk: boolean; tree: string[] | null; claude: boolean };

/** The Claude config dir the session loaded its memory from (~/.claude-work), so the server looks there too. */
const configHint = (s: Session) => s.loadedContext?.map((c) => c.path.match(/^(~\/\.claude[^/]*)\/projects\//)?.[1]).find(Boolean) ?? null;

function useKnowledge(): [Data, () => void] {
  const { session: s, project } = useSession();
  const [data, setData] = useState<Data>({ state: 'loading' });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    const root = projectRoot(project.key, s.cwd) ?? s.cwd;
    if (!root) {
      setData({ state: 'none', why: 'The log doesn’t name the project folder.' });
      return;
    }
    if (!version) setData({ state: 'loading' });
    api
      .knowledge(root, configHint(s))
      .then(async (k) => {
        const tree = k.disk ? await api.tree(root).then((t) => t.files.map((f) => f.rel), () => null) : null;
        if (live) setData({ state: 'ready', root, files: k.files, sessions: k.sessions, disk: k.disk, tree, claude: k.claude });
      })
      .catch((e) => live && setData({ state: 'none', why: `Couldn’t read the project’s files (${(e as Error).message}).` }));
    return () => {
      live = false;
    };
  }, [s, project.key, version]);
  return [data, () => setVersion((v) => v + 1)];
}

export function KnowledgeView() {
  const { session: s, sessionKey, claude } = useSession();
  const [data, reload] = useKnowledge();
  // the open session's summary is in hand when Claude read it on load
  const ownSummary = claude.state === 'done' ? claude.profile.goal?.trim() || undefined : undefined;
  const context = useMemo(() => projectContext(s), [s]);
  const [pick, setPick] = useState<string | null>(null);
  const [col, setCol] = useState<number | null>(null);

  const grid = useMemo(() => {
    if (data.state !== 'ready') return null;
    // the open session may not be in the library (a file opened from disk): add its own column from its log
    const own = (x: SessionKnowledge): SessionKnowledge => (ownSummary ? { ...x, summary: ownSummary, summarizable: false } : x);
    const sessions = data.sessions.some((x) => x.key === sessionKey)
      ? data.sessions.map((x) => (x.key === sessionKey ? own(x) : x))
      : [...data.sessions, own({ key: sessionKey, when: s.startedAt ?? Date.now(), title: s.title, loaded: context?.map((c) => ({ path: c.path, hash: c.hash, chars: c.chars })) ?? null, touches: sessionKnowledgeTouches(s.events, s.cwd), ...sessionAbout(s.events, s.agent, s.model) })];
    return knowledgeGrid(data.files, sessions, sessionKey, s.cwd, data.disk);
  }, [data, s, sessionKey, context, ownSummary]);

  // "Summarize": ask Claude about the shown sessions it hasn't read, then read the project again
  const [asking, setAsking] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const unsummarized = grid && data.state === 'ready' && data.claude ? grid.columns.slice(-MAX_COLUMNS).filter((c) => c.summarizable) : [];
  const summarize = async () => {
    if (data.state !== 'ready' || !unsummarized.length) return;
    setAsking({ busy: true, error: null });
    try {
      const r = await api.summarize(data.root, unsummarized.map((c) => c.key));
      const failed = Object.keys(r.errors).length;
      setAsking({ busy: false, error: failed ? `Claude couldn’t summarize ${failed} session${failed === 1 ? '' : 's'}: ${Object.values(r.errors)[0]}` : null });
    } catch (e) {
      setAsking({ busy: false, error: (e as Error).message });
    }
    reload();
  };

  const flags = useMemo(() => {
    const out = new Map<string, Flags>();
    if (!grid || data.state !== 'ready') return out;
    // memory files link each other by bare name: the memory folders' own files count as present
    const known = data.tree ? [...data.tree, ...grid.rows.filter((r) => r.now && r.kind !== 'instructions').map((r) => base(r.path))] : null;
    const indexes = new Map(grid.rows.filter((r) => r.kind === 'memory-index' && r.now).map((r) => [dir(r.path), indexedMemories(r.now!.text)]));
    for (const r of grid.rows) {
      const loaded = context?.find((c) => c.path === r.path);
      const idx = indexes.get(dir(r.path));
      out.set(r.path, {
        gone: data.disk && !r.now,
        unindexed: r.kind === 'memory' && !!r.now && !!idx && !idx.includes(base(r.path)),
        missing: r.now && known ? missingFiles(r.now.kind === 'memory' ? parseMemoryNote(r.now.text).body : r.now.text, known) : [],
        changedSince: !!loaded && !!r.now && hashText(r.now.text) !== loaded.hash,
      });
    }
    return out;
  }, [grid, data, context]);

  const rows = grid?.rows ?? [];
  const flagged = (r: KnowledgeRow) => {
    const f = flags.get(r.path);
    return !!f && (f.gone || f.unindexed || f.missing.length > 0);
  };
  const cur = rows.find((r) => r.path === pick) ?? rows.find(flagged) ?? rows[0] ?? null;

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (typingIn(ev.target) || ev.metaKey || ev.ctrlKey || ev.altKey || !cur) return;
      if (ev.key !== 'j' && ev.key !== 'k') return;
      const i = rows.indexOf(cur);
      const next = rows[Math.max(0, Math.min(rows.length - 1, i + (ev.key === 'j' ? 1 : -1)))];
      if (next) {
        setPick(next.path);
        document.getElementById(rowId(next.path))?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [rows, cur]);

  const { tip, hide, handlers } = useFloatTip<TipOf>((el) => {
    const t = el.closest('[data-tip]')?.getAttribute('data-tip');
    if (!t) return null;
    const [k, a, b] = t.split('|');
    if (k === 's') return { of: { seg: context?.find((c) => c.path === a) ?? null } };
    if (!grid) return null;
    if (k === 'c') return { of: { col: Number(a) }, wide: true };
    if (k === 'f') return { of: { row: Number(a) } };
    if (k === 'x') return { of: { row: Number(a), cell: Number(b) } };
    return null;
  }, [grid]);
  const pickCol = (i: number | null) => setCol((c) => (c === i ? null : i));

  return (
    <ViewFrame id="knowledge" placeholder={false}>
      <div className="kn-tips" {...handlers} onKeyDown={(e) => e.key === 'Escape' && hide()}>
      <ContextBar s={s} context={context} current={cur?.path ?? null} onPick={setPick} />
      {data.state === 'loading' && <p className="muted kn-gap">Reading the project’s files…</p>}
      {data.state === 'none' && (
        <p className="muted kn-gap">
          {data.why} <CertaintyLabel c="Unknown" />
        </p>
      )}
      {grid && !rows.length && <p className="muted kn-gap">This project has no CLAUDE.md, AGENTS.md or memory files.</p>}
      {grid && rows.length > 0 && (
        <>
          <History grid={grid} flags={flags} current={cur?.path ?? null} onPick={setPick} col={col} onPickCol={pickCol} summarize={unsummarized.length ? { n: unsummarized.length, busy: asking.busy, run: summarize } : null} summarizeError={asking.error} />
          {col != null && grid.columns[col] && <SessionCard grid={grid} col={col} onPickRow={setPick} onClose={() => setCol(null)} />}
          {cur && <Detail row={cur} grid={grid} flags={flags.get(cur.path)} loaded={context?.find((c) => c.path === cur.path) ?? null} onPickCol={(i) => setCol(i)} />}
        </>
      )}
      </div>
      {tip && (
        <FloatTip box={tip.box}>
          <KnowledgeTip of={tip.of} grid={grid} flags={flags} cwd={s.cwd} />
        </FloatTip>
      )}
    </ViewFrame>
  );
}

const dir = (p: string) => p.replace(/\/[^/]+$/, '');
const base = (p: string) => p.replace(/^.*\//, '');
const rowId = (path: string) => 'kn-row-' + path.replace(/[^\w-]/g, '_');
/** What the harness put in the agent's context before it began: one segment per file, width by size. */
function ContextBar({ s, context, current, onPick }: { s: Session; context: LoadedContext[] | null; current: string | null; onPick: (p: string) => void }) {
  const total = context?.reduce((n, c) => n + c.chars, 0) ?? 0;
  return (
    <section className="card kn-context" aria-labelledby="kn-context-h">
      <div className="mg-head">
        <h2 id="kn-context-h">Context at start</h2>
        {context && total > 0 && <span className="muted">{tokens(total)}</span>}
      </div>
      {context == null ? (
        <p className="muted">
          {s.agent === 'codex' ? 'This log doesn’t show an AGENTS.md being loaded.' : 'This log doesn’t record what was loaded.'} <CertaintyLabel c="Unknown" />
        </p>
      ) : !context.length ? (
        <p className="muted">No project instructions or memory were loaded.</p>
      ) : (
        <div className="kn-bar" role="group" aria-label="Files loaded at the start">
          {context.map((c) => (
            <button key={c.path} className={cx('kn-seg', `k-${c.kind}`, current === c.path && 'on')} style={{ flexGrow: Math.max(c.chars, total * 0.06) }} onClick={() => onPick(c.path)} aria-pressed={current === c.path} data-tip={`s|${c.path}`}>
              <span className="kn-seg-name mono">{knowledgeName(c.path, s.cwd)}</span>
              <span className="kn-seg-size">{tokens(c.chars)}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function Detail({ row: r, grid, flags: f, loaded, onPickCol }: { row: KnowledgeRow; grid: KnowledgeGrid; flags?: Flags; loaded: LoadedContext | null; onPickCol: (i: number) => void }) {
  const note = r.now && r.kind === 'memory' ? parseMemoryNote(r.now.text) : null;
  const sessionLink = (i: number | null) => {
    if (i == null) return <CertaintyLabel c="Unknown" />;
    const c = grid.columns[i];
    // opens the Session card for that column, rather than leaving the page
    return (
      <button className="linkish" onClick={() => onPickCol(i)}>
        {i === grid.current ? 'this session' : `${dateTime(c.when)} · ${sessionName(c)}`}
      </button>
    );
  };
  const used = r.usedIn;
  const sinceDiff = useMemo(() => (f?.changedSince && loaded && r.now ? lineDiff(loaded.content, r.now.text) : null), [f?.changedSince, loaded, r.now]);
  return (
    <section className="card kn-detail" aria-labelledby="kn-detail-h">
      <header className="kn-detail-head">
        <h2 id="kn-detail-h" className="mono">
          {r.name}
        </h2>
        {note?.type && <span className="badge tone-neutral">{note.type}</span>}
        {f?.gone && <span className="badge tone-neutral">Not on disk now</span>}
      </header>
      {note?.description && <p className="kn-desc">{note.description}</p>}
      <dl className="kn-facts">
        <dt>First written</dt>
        <dd>{r.bornIn == null ? <span className="muted">Before these logs</span> : sessionLink(r.bornIn)}</dd>
        {r.lastChangedIn != null && r.lastChangedIn !== r.bornIn && (
          <>
            <dt>Last changed</dt>
            <dd>{sessionLink(r.lastChangedIn)}</dd>
          </>
        )}
        {r.now && (
          <>
            <dt>On disk</dt>
            <dd>
              modified {relative(r.now.mtime)}
            </dd>
          </>
        )}
        <dt>Used</dt>
        <dd>
          {used ? `loaded or read in ${used} of ${grid.columns.length} sessions` : 'no session loaded or read it'}
        </dd>
      </dl>
      {f?.unindexed && (
        <p className="kn-flag">
          <span className="badge tone-warn">Not in MEMORY.md</span> <span>A session only sees it if it opens the file.</span>
        </p>
      )}
      {f && f.missing.length > 0 && (
        <p className="kn-flag">
          <span className="badge tone-warn">Missing files</span> <span>Names {f.missing.length === 1 ? 'a file' : 'files'} not in the project now:</span>{' '}
          {f.missing.slice(0, 8).map((m) => (
            <code key={m} className="kn-missing">
              {m}
            </code>
          ))}
          {f.missing.length > 8 && <span className="muted"> and {f.missing.length - 8} more</span>}
        </p>
      )}
      {sinceDiff && (
        <>
          <h3 className="kn-sub">Changed since this session loaded it</h3>
          <div className="diff kn-diff">
            <Diff lines={sinceDiff} />
          </div>
        </>
      )}
      {r.now ? (
        <>
          <h3 className="kn-sub">Text</h3>
          <pre className="kn-text">{note ? note.body : r.now.text}</pre>
        </>
      ) : loaded ? (
        <>
          <h3 className="kn-sub">As this session loaded it</h3>
          <pre className="kn-text">{loaded.content}</pre>
        </>
      ) : null}
    </section>
  );
}
