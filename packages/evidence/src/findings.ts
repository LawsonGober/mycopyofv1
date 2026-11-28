// Dead ends, fix loops, retries, failed edits, rewrites. These are pointers worth a look, not errors.
import type { FileHistory, Finding, TraceEvent } from '@atv/model';
import { basename, oneLine } from '@atv/ingest';

export function detectFindings(events: TraceEvent[], files: FileHistory[]): Finding[] {
  const out: Finding[] = [];
  const byId = new Map(events.map((e) => [e.id, e]));
  let n = 0;
  const id = () => 'f' + ++n;

  // 1. Dead ends: a file went A → B → … → A again.
  for (const f of files) {
    for (const ver of f.versions) {
      if (ver.revertOf == null) continue;
      const span = f.versions.slice(ver.revertOf + 1, ver.v);
      if (!span.length) continue;
      const evIds = [...span.map((s) => s.eventId), ver.eventId].filter(Boolean) as string[];
      const start = span[0].seq;
      const whole = ver.content != null && f.versions[ver.revertOf].content != null;
      out.push({
        id: id(),
        kind: 'dead-end',
        title: `Undid ${span.length} change${span.length > 1 ? 's' : ''} to ${basename(f.path)}`,
        detail: whole
          ? `The file returned to exactly how it was at v${ver.revertOf} — v${ver.revertOf + 1}${span.length > 1 ? `–v${ver.v - 1}` : ''} were abandoned.`
          : `A later edit reversed this change word for word.`,
        startSeq: start,
        endSeq: ver.seq,
        eventIds: evIds,
        path: f.path,
      });
    }
  }

  // 2. Fix loops: the same check failing again and again with edits in between.
  const tests = events.filter((e) => e.category === 'test' && e.testResult);
  const streak = new Map<string, TraceEvent[]>();
  const sig = (e: TraceEvent) => {
    const origin = e.waitsFor ? events.find((x) => x.backgroundId === e.waitsFor) : null;
    return oneLine((origin || e).title).toLowerCase();
  };
  const closeLoop = (key: string, end: TraceEvent | null) => {
    const fails = streak.get(key) || [];
    streak.delete(key);
    if (fails.length < 3) return;
    const first = fails[0];
    const edits = events.filter((e) => e.seq > first.seq && e.seq < (end ? end.seq : fails[fails.length - 1].seq) && e.category === 'edit').length;
    if (!edits) return;
    out.push({
      id: id(),
      kind: 'fix-loop',
      title: `${fails.length} failed runs of ${key.replace(/^ran /, '')}`,
      detail: `${edits} edit${edits > 1 ? 's' : ''} between failures.${end ? ` It passed at step ${end.seq + 1}.` : ' It never passed after this.'}`,
      startSeq: first.seq,
      endSeq: end ? end.seq : fails[fails.length - 1].seq,
      eventIds: [...fails.map((f) => f.id), ...(end ? [end.id] : [])],
    });
  };
  for (const t of tests) {
    const key = sig(t);
    if (t.testResult === 'fail') {
      const s = streak.get(key) || [];
      s.push(t);
      streak.set(key, s);
    } else closeLoop(key, t);
  }
  for (const key of [...streak.keys()]) closeLoop(key, null);

  // 3. Retries: the same command, back to back, with nothing changed in between.
  let run: TraceEvent[] = [];
  const flushRun = () => {
    if (run.length >= 3) {
      out.push({ id: id(), kind: 'retry', title: `Ran the same command ${run.length}× in a row`, detail: oneLine(run[0].subtitle || run[0].title).slice(0, 160), startSeq: run[0].seq, endSeq: run[run.length - 1].seq, eventIds: run.map((r) => r.id) });
      for (const r of run) if (!r.flags.includes('retry')) r.flags.push('retry');
    }
    run = [];
  };
  for (const e of events) {
    if (e.category === 'edit') flushRun();
    if ((e.category !== 'run' && e.category !== 'test') || !e.subtitle || e.waitsFor != null || e.flags.includes('approx')) continue;
    if (run.length && run[0].subtitle === e.subtitle) run.push(e);
    else {
      flushRun();
      run = [e];
    }
  }
  flushRun();

  // 4. Failed edits, grouped per file.
  const failed = events.filter((e) => e.flags.includes('failed-edit'));
  const perFile = new Map<string, TraceEvent[]>();
  for (const e of failed) {
    const p = e.edits[0]?.path || '?';
    perFile.set(p, [...(perFile.get(p) || []), e]);
  }
  for (const [p, es] of perFile) {
    out.push({ id: id(), kind: 'failed-edit', title: `${es.length} edit${es.length > 1 ? 's' : ''} to ${basename(p)} did not apply`, detail: oneLine(es[0].output || '').slice(0, 160) || 'The tool reported an error.', startSeq: es[0].seq, endSeq: es[es.length - 1].seq, eventIds: es.map((e) => e.id), path: p });
  }

  // 5. Rewrites: a whole-file write that replaced most of the file — usually a change of approach.
  for (const e of events) {
    if (!e.flags.includes('rewrite')) continue;
    const v = e.versions[0];
    const f = files.find((x) => x.path === v?.path);
    const ver = f?.versions[v.v];
    out.push({ id: id(), kind: 'rewrite', title: `Rewrote ${basename(v?.path || '')} from scratch`, detail: ver ? `${ver.removed} lines removed, ${ver.added} added in one write.` : 'Most of the file changed at once.', startSeq: e.seq, endSeq: e.seq, eventIds: [e.id], path: v?.path });
  }

  // 6. Claims without proof: the last message says it works, but nothing passed after the last edit.
  const lastEdit = [...events].reverse().find((e) => e.category === 'edit' && e.status !== 'error');
  const lastMsg = [...events].reverse().find((e) => e.category === 'message');
  if (lastEdit && lastMsg && lastMsg.seq > lastEdit.seq && /\b(all (tests|checks) pass|tests? pass(es|ed)?|passes|works|verified|is (now )?correct|PASS)\b/i.test(lastMsg.text || '')) {
    const passAfter = events.some((e) => e.seq > lastEdit.seq && e.category === 'test' && e.testResult === 'pass');
    if (!passAfter)
      out.push({ id: id(), kind: 'unverified-claim', title: 'Final summary claims success without a passing run after the last edit', detail: 'No passing test was recorded after the last change. The claim may still be true; the log just does not show it.', startSeq: lastEdit.seq, endSeq: lastMsg.seq, eventIds: [lastEdit.id, lastMsg.id] });
  }

  for (const f of out) for (const eid of f.eventIds) {
    const e = byId.get(eid);
    if (e && f.kind === 'fix-loop' && !e.flags.includes('loop')) e.flags.push('loop');
  }
  out.sort((a, b) => a.startSeq - b.startSeq);
  assignLanes(out.filter((f) => f.kind === 'dead-end' || f.kind === 'fix-loop'));
  return out;
}

/** Overlapping branches get stacked lanes, like parallel subway tracks. */
function assignLanes(fs: Finding[]) {
  const ends: number[] = [];
  for (const f of fs) {
    let lane = ends.findIndex((end) => end < f.startSeq);
    if (lane < 0) {
      lane = ends.length;
      ends.push(f.endSeq);
    } else ends[lane] = f.endSeq;
    f.lane = lane;
  }
}
