// The Evidence Card: the same five rows in every lens (Change, Agent said, Looked at, Proof, Verdict). Each row is one
// line with its certainty, and the detail behind it opens on demand, so a card stays short until you ask for more.
// `focus` narrows the card to the steps a queue item is about; without it the card covers the whole request.
import { basename } from '@atv/ingest';
import { checkTools, eventChanges, type TaskEvidence } from '@atv/evidence';
import type { Certainty, TraceEvent } from '@atv/model';
import { useSession } from '../lib/load.ts';
import { CertaintyLabel } from './Certainty.tsx';
import { Diff } from './Diff.tsx';
import { StepChip } from './StepChip.tsx';
import '../views/shared/panels.css';
import './evidence-card.css';

export interface CardFocus {
  eventIds: string[];
  files: string[]; // paths
}

export function EvidenceCard({ te, focus, depsKnown }: { te: TaskEvidence; focus?: CardFocus; depsKnown: boolean }) {
  const { session: s } = useSession();
  const ct = checkTools(s);
  const taskEdits = te.changed.flatMap((f) => f.eventIds);
  // the edit the card is about: the item's last edit, or the request's last edit
  const pool = focus?.eventIds.filter((id) => s.byId.get(id)?.versions.length) ?? [];
  const editId = (pool.length ? pool : taskEdits).map((id) => s.byId.get(id)!).filter(Boolean).sort((a, b) => b.seq - a.seq)[0]?.id;
  const edit = editId ? s.byId.get(editId) : undefined;
  const files = focus?.files.length ? te.changed.filter((f) => focus.files.includes(f.path)) : te.changed;

  return (
    <dl className="ecard">
      <ChangeRow edit={edit} files={files} total={te.changed.length} />
      <SaidRow edit={edit} />
      <LookedRow te={te} files={files} depsKnown={depsKnown} />
      <ProofRow te={te} edit={edit} ct={ct} />
      <div className="ecard-row verdict">
        <dt>Verdict</dt>
        <dd>
          <strong>{te.verdict}</strong>
          <span className="ecard-chips">
            {te.chips.map((c) => {
              const [label, rest] = splitChip(c);
              return (
                <span key={c} className="ecard-chip">
                  <CertaintyLabel c={label} /> {rest}
                </span>
              );
            })}
          </span>
        </dd>
      </div>
    </dl>
  );
}

function ChangeRow({ edit, files, total }: { edit?: TraceEvent; files: TaskEvidence['changed']; total: number }) {
  const { session: s } = useSession();
  const changes = edit ? eventChanges(s, edit) : [];
  const ch = changes.find((c) => files.some((f) => f.path === c.path)) ?? changes[0];
  const add = files.reduce((n, f) => n + f.added, 0);
  const del = files.reduce((n, f) => n + f.removed, 0);
  if (!files.length)
    return (
      <Row label="Change" c="Recorded">
        <span>No file changed in this request.</span>
      </Row>
    );
  return (
    <Row label="Change" c={ch && (ch.fragment || ch.approx) ? 'Derived' : 'Recorded'}>
      <span>
        {files.length === 1 ? <span className="mono">{files[0].display}</span> : `${files.length} files`}
        {files.length < total && <span className="muted"> of {total} in this request</span>} <span className="delta-add">+{add}</span>
        <span className="delta-del">−{del}</span> {edit && <StepChip e={edit} label={`step ${edit.seq + 1}`} />}
      </span>
      {ch && ch.lines.length > 0 && (
        <details>
          <summary>Show the hunk in {basename(ch.display)}</summary>
          <div className="diff">
            <Diff lines={ch.lines} maxRows={60} />
          </div>
        </details>
      )}
      {files.length > 1 && (
        <details>
          <summary>Every file ({files.length})</summary>
          <ul className="ecard-list">
            {files.map((f) => (
              <li key={f.path}>
                <span className="mono">{f.display}</span> {f.op === 'create' ? 'created' : f.op === 'delete' ? 'deleted' : f.scripted ? 'written by a script' : 'edited'} <span className="delta-add">+{f.added}</span>
                <span className="delta-del">−{f.removed}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </Row>
  );
}

function SaidRow({ edit }: { edit?: TraceEvent }) {
  const { session: s } = useSession();
  const reason = edit?.reasonIds.map((id) => s.byId.get(id)).find((r) => r?.category === 'message');
  const said = edit?.purpose || reason?.text;
  if (!said)
    return (
      <Row label="Agent said" c="Unknown">
        <span className="muted">{edit ? 'Nothing visible before this edit.' : 'No edit to quote around.'}</span>
      </Row>
    );
  const text = said.replace(/\s+/g, ' ').trim();
  return (
    <Row label="Agent said" c="Recorded">
      <q className="said-inline">{text.length > 220 ? text.slice(0, 217) + '…' : text}</q> {reason && <StepChip e={reason} label={`step ${reason.seq + 1}`} />}
    </Row>
  );
}

function LookedRow({ te, files, depsKnown }: { te: TaskEvidence; files: TaskEvidence['changed']; depsKnown: boolean }) {
  const edited = files.filter((f) => f.op === 'edit' && !f.scripted);
  const readFirst = edited.filter((f) => f.readFirst).length;
  const unopened = te.unopened.filter((u) => files.some((f) => f.display === u.file));
  const n = unopened.reduce((x, u) => x + u.dependents.length, 0);
  return (
    <Row label="Looked at" c={depsKnown ? 'Derived' : 'Recorded'}>
      <span>
        {edited.length ? `Read ${readFirst} of ${edited.length} edited file${edited.length > 1 ? 's' : ''} before changing ${edited.length > 1 ? 'them' : 'it'}` : 'No existing file edited'}
        {` · ${te.reads.length} file${te.reads.length === 1 ? '' : 's'} read in this request`}
        {depsKnown ? (n ? ` · ${n} file${n > 1 ? 's' : ''} that import${n === 1 ? 's' : ''} the change never opened` : ' · every importer found was opened') : null}
      </span>
      {!depsKnown && (
        <span className="muted">
          {' '}
          Which files depend on it: <CertaintyLabel c="Unknown" /> (the project folder isn’t on this machine)
        </span>
      )}
      {n > 0 && (
        <details>
          <summary>Importers never opened ({n})</summary>
          <ul className="ecard-list">
            {unopened.map((u) => (
              <li key={u.file}>
                <span className="mono">{basename(u.file)}</span> is imported by {u.dependents.map((d, i) => (
                  <span key={d}>
                    {i ? ', ' : ''}
                    <span className="mono">{d}</span>
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </details>
      )}
    </Row>
  );
}

function ProofRow({ te, edit, ct }: { te: TaskEvidence; edit?: TraceEvent; ct: ReturnType<typeof checkTools> }) {
  const after = edit ? te.checks.filter((c) => c.seq > edit.seq) : te.checks;
  const last = after[after.length - 1];
  const weak = te.weakened;
  return (
    <Row label="Proof" c="Recorded">
      {last ? (
        <span>
          {after.length} check{after.length > 1 ? 's' : ''} ran after {edit ? 'this edit' : 'the start'}; the last{' '}
          <span className={`badge ${ct.ok(last) ? 'tone-good' : 'tone-bad'}`}>{ct.ok(last) ? 'Passed' : 'Failed'}</span> <StepChip e={last} label={`step ${last.seq + 1}`} />
        </span>
      ) : (
        <span>
          <span className="badge tone-neutral">No check</span> No test or build ran after {edit ? 'this edit' : 'the change'}
          {te.checks.length ? ` (${te.checks.length} ran before it)` : ''}.
        </span>
      )}
      {weak.length > 0 && (
        <span className="ecard-weak">
          {' '}
          <span className="badge tone-bad">Tests weaker</span> {weak.map((w) => w.detail).join(' ')} <CertaintyLabel c="Derived" />
        </span>
      )}
      {after.length > 1 && (
        <details>
          <summary>Every check after it ({after.length})</summary>
          <ul className="ecard-list">
            {after.map((c) => (
              <li key={c.id}>
                <span className={`badge ${ct.ok(c) ? 'tone-good' : 'tone-bad'}`}>{ct.ok(c) ? 'Passed' : 'Failed'}</span> <StepChip e={c} />
              </li>
            ))}
          </ul>
        </details>
      )}
      <span className="muted small"> Which tests cover this code: <CertaintyLabel c="Unknown" /></span>
    </Row>
  );
}

function Row({ label, c, children }: { label: string; c: Certainty; children: React.ReactNode }) {
  return (
    <div className="ecard-row">
      <dt>
        {label} <CertaintyLabel c={c} />
      </dt>
      <dd>{children}</dd>
    </div>
  );
}

function splitChip(c: string): [Certainty, string] {
  const m = c.match(/^(Recorded|Derived|Inferred|Unknown):\s*(.*)$/);
  return m ? [m[1] as Certainty, m[2]] : ['Derived', c];
}
