// Pick a project, then one of its sessions (backtrack's two-column picker). Or open a folder by path, pick a .jsonl
// file, or drop one on the page. Nothing leaves this machine.
import { ArrowRight, FileText, FlaskConical, Folder, FolderOpen, HardDrive, RotateCcw, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, sessionKey, type LogRef, type ProjectInfo } from './lib/api.ts';
import { bytes, cx, dateTime, relative } from './lib/format.ts';
import { navigate } from './lib/router.ts';

export interface LastOpened {
  project: string;
  session: string;
  label: string;
  title: string;
  when: number;
  skipped: string | null;
}

export function readLast(): LastOpened | null {
  try {
    return JSON.parse(localStorage.getItem('atv.last') || 'null');
  } catch {
    return null;
  }
}

/** A file opened from disk has no server path, so it is handed to the loader in memory. */
export const pendingFile: { current: { name: string; text: string } | null } = { current: null };

export function Start() {
  const [projects, setProjects] = useState<ProjectInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<ProjectInfo | null>(null);
  const [sessions, setSessions] = useState<LogRef[] | null>(null);
  const [path, setPath] = useState('');
  const [over, setOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const last = readLast();

  useEffect(() => {
    document.title = 'Choose a session · Agent Trace Viz';
    api.projects().then(
      (r) => setProjects(r.projects),
      (e) => setError(`Couldn’t list session logs: ${String(e.message || e)}`),
    );
  }, []);

  const pick = async (p: ProjectInfo) => {
    setPicked(p);
    setSessions(null);
    let list = p.sessions;
    // a folder may also have sessions started in a parent folder that worked inside it
    if (p.kind === 'folder' && p.root) {
      try {
        list = (await api.project(p.root)).sessions;
      } catch {}
    }
    const seen = new Set<string>();
    setSessions(
      list.filter((s) => {
        const k = `${s.name}|${s.size}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      }),
    );
  };

  const openPath = async () => {
    const root = path.trim();
    if (!root) return;
    try {
      const r = await api.project(root);
      if (!r.exists && !r.sessions.length) return setError(`No folder or session logs found for ${root}`);
      const name = r.root.split('/').filter(Boolean).pop() || r.root;
      pick({ key: r.root, label: name, kind: 'folder', root: r.root, display: r.display, exists: r.exists, git: r.git, sessions: r.sessions, last: r.sessions[0]?.when ?? 0 });
    } catch (e) {
      setError(String((e as Error).message));
    }
  };

  const openFile = async (f: File) => {
    if (!/\.(jsonl|ndjson|json)$/i.test(f.name)) return setError(`${f.name} isn’t a .jsonl session log.`);
    pendingFile.current = { name: f.name, text: await f.text() };
    navigate({ page: 'session', project: 'file', session: `file:${f.name}`, view: null, step: null });
  };

  const filtered = useMemo(() => {
    const n = q.trim().toLowerCase();
    return (projects || []).filter((p) => !n || [p.label, p.display, p.key].some((x) => x && x.toLowerCase().includes(n)));
  }, [projects, q]);

  return (
    <div
      className="start"
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const f = e.dataTransfer.files[0];
        if (f) openFile(f);
      }}
    >
      <main className="start-inner">
        <header className="start-hero">
          <h1>Open an agent session</h1>
          <p className="lead">Pick a project, then a session.</p>
          {last && (
            <div style={{ marginTop: 14, display: 'grid', gap: 6, justifyItems: 'start' }}>
              <button className="btn primary" onClick={() => navigate({ page: 'session', project: last.project, session: last.session, view: null, step: null })}>
                <RotateCcw size={14} aria-hidden /> Reopen {last.title} · {last.label} · {dateTime(last.when)}
              </button>
              {last.skipped && <div className="banner tone-warn">Last time: {last.skipped}.</div>}
            </div>
          )}
        </header>

        <div className="start-cols">
          <section className="card" aria-labelledby="pick-project">
            <h2 className="start-step" id="pick-project">
              <span className="step-n" aria-hidden>
                1
              </span>{' '}
              Choose the project
            </h2>
            <div style={{ position: 'relative', marginTop: 10 }}>
              <label className="sr-only" htmlFor="proj-filter">
                Filter projects
              </label>
              <Search size={14} aria-hidden style={{ position: 'absolute', left: 10, top: 11, color: 'var(--faint)' }} />
              <input id="proj-filter" className="field" style={{ paddingLeft: 30 }} placeholder="Filter projects" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            {!projects && !error && <p className="muted" style={{ padding: 12 }}>Looking for session logs…</p>}
            {projects && (
              <ul className="pick-list" aria-label="Projects">
                {filtered.map((p) => (
                  <li key={p.key}>
                    <button className="pick" aria-pressed={picked?.key === p.key} onClick={() => pick(p)}>
                      <span style={{ minWidth: 0, display: 'flex', gap: 8, alignItems: 'center' }}>
                        {p.kind === 'benchmark' ? <FlaskConical size={16} aria-hidden /> : <Folder size={16} aria-hidden />}
                        <span style={{ minWidth: 0 }}>
                          <span className="t">{p.label}</span>
                          <span className="s">{p.kind === 'benchmark' ? 'Benchmark runs' : p.display}</span>
                        </span>
                      </span>
                      <span className="r">
                        {p.exists ? (
                          <span className="badge tone-good" title="The folder is on this machine, so its code can be read">
                            <HardDrive size={11} aria-hidden /> on disk
                          </span>
                        ) : (
                          <span className="badge" title="The folder isn’t on this machine: only what the logs recorded">
                            logs only
                          </span>
                        )}
                        <span>
                          {p.sessions.length} session{p.sessions.length === 1 ? '' : 's'} · {relative(p.last)}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
                {!filtered.length && <li className="muted" style={{ padding: 12 }}>No projects match.</li>}
              </ul>
            )}
            <div style={{ marginTop: 14 }}>
              <label htmlFor="path-box" style={{ fontSize: 12, fontWeight: 600, color: 'var(--muted)' }}>
                Or open a folder by path
              </label>
              <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                <input id="path-box" className="field" placeholder="/path/to/project" value={path} onChange={(e) => setPath(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && openPath()} />
                <button className="btn" onClick={openPath}>
                  <FolderOpen size={14} aria-hidden /> Open
                </button>
              </div>
            </div>
            <div className="dropzone" data-over={over}>
              Drop a <span className="mono">.jsonl</span> log anywhere on this page, or{' '}
              <button className="btn ghost" style={{ padding: '2px 4px', textDecoration: 'underline' }} onClick={() => fileInput.current?.click()}>
                <FileText size={14} aria-hidden /> choose a file
              </button>
              <input
                ref={fileInput}
                type="file"
                accept=".jsonl,.json,.ndjson"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) openFile(f);
                }}
              />
            </div>
            {error && (
              <div className="banner tone-bad" role="alert" style={{ marginTop: 10 }}>
                {error}
              </div>
            )}
          </section>

          <section className={cx('card')} aria-labelledby="pick-session">
            <h2 className="start-step" id="pick-session">
              <span className="step-n" aria-hidden>
                2
              </span>{' '}
              Open a session
            </h2>
            {!picked && <p className="muted" style={{ padding: '14px 2px' }}>Pick a project to see the agent sessions that worked on it.</p>}
            {picked && !sessions && <p className="muted" style={{ padding: '14px 2px' }}>Finding sessions…</p>}
            {picked && sessions && (
              <ul className="pick-list" aria-label={`Sessions in ${picked.label}`}>
                {sessions.map((s) => (
                  <li key={sessionKey(s)}>
                    <button className="pick" onClick={() => navigate({ page: 'session', project: picked.key, session: sessionKey(s), view: null, step: null })}>
                      <span style={{ minWidth: 0 }}>
                        <span className="t">{s.title || (s.harness === 'codex' ? 'Codex session' : s.harness?.includes('claude') || s.source === 'claude' ? 'Claude Code session' : s.name.replace(/\.jsonl$/, ''))}</span>
                        <span className="s">
                          {dateTime(s.when)} · {bytes(s.size)}
                          {s.via === 'parent' && ' · started in a parent folder'}
                        </span>
                      </span>
                      <ArrowRight size={14} aria-hidden />
                    </button>
                  </li>
                ))}
                {!sessions.length && <li className="muted" style={{ padding: 12 }}>No session logs mention this folder.</li>}
              </ul>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
