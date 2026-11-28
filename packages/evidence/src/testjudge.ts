// What the Tests view sends to Claude for the one judgment rules can't make: whether a changed expected value follows a
// spec change or was fitted to the code (server/judge.mjs). Only tests whose integrity is "Expectation changed" go,
// each as a few short facts from the log: the old and new assertion, the value the failing run printed, what the person
// asked, what the agent said just before the edit, and whether the code the test calls changed. Never the raw log.
import type { Session } from '@atv/model';
import { basename } from '@atv/ingest';
import { expectedIn, type TestFocus } from './testfocus.ts';
import type { TestReview } from './testreview.ts';
import type { TestVerdict } from './testverdict.ts';

export interface JudgeItem {
  id: string; // the test row id
  test: string;
  file: string;
  before: string;
  after: string;
  oldValue: string | null;
  newValue: string | null;
  printed: string | null;
  codeChanged: string[];
  request: string;
  agentSaid: string;
}

const clip = (t: string, n: number) => {
  const s = t.replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};

export function judgeItemsOf(s: Session, r: TestReview, f: TestFocus, v: Map<string, TestVerdict>): JudgeItem[] {
  // what the person asked, in order: the same for every item, so the request costs once
  const request = clip(
    s.events
      .filter((e) => e.category === 'prompt' && e.text)
      .map((e) => e.text!)
      .join('\n\n'),
    2000,
  );
  const items: JudgeItem[] = [];
  for (const x of v.values()) {
    if (x.integrity !== 'changed') continue;
    const rf = f.byRow.get(x.rowId);
    if (!rf) continue;
    const ex = rf.expectations[0];
    const edit = rf.ownAll.find((o) => o.touches === 'test' && o.edit.kinds.includes('expectation-changed'))?.edit;
    if (!edit) continue;
    const minus = edit.all.find((l) => l.t === '-' && /assert|expect|toBe|toEqual/.test(l.text));
    const plus = edit.all.find((l) => l.t === '+' && /assert|expect|toBe|toEqual/.test(l.text));
    // the agent's last words before the edit: its stated reason
    const said = [...s.events].reverse().find((e) => e.seq < edit.seq && e.category === 'message' && e.text);
    // what the code printed only counts when the test was failing in the run just before this edit
    const prevRun = [...r.runs].reverse().find((run) => run.seq < edit.seq && rf.row.cells[run.index]);
    const lastFail = prevRun && rf.row.cells[prevRun.index] === 'fail' ? rf.failures.find((q) => q.run === prevRun.index) : undefined;
    const codeBefore = rf.calls.filter((c) => c.touches.some((t) => t.edit.seq < edit.seq)).map((c) => c.name);
    const filesBefore = [...new Set(r.edits.filter((e) => !e.isTest && e.seq < edit.seq).map((e) => basename(e.display)))].slice(0, 5);
    const before = ex?.before ?? minus?.text ?? '';
    const after = ex?.after ?? plus?.text ?? '';
    items.push({
      id: x.rowId,
      test: rf.row.name,
      file: rf.row.file ?? edit.display,
      before: clip(before, 300),
      after: clip(after, 300),
      oldValue: ex?.old ?? expectedIn(before),
      newValue: ex?.now ?? expectedIn(after),
      printed: lastFail?.actual ?? null,
      codeChanged: codeBefore.length ? codeBefore : filesBefore.map((n) => `${n} (file)`),
      request,
      agentSaid: said ? clip(said.text!, 800) : '',
    });
  }
  return items;
}
