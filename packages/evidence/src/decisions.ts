// Decisions: the approaches the agent chose, as a tree. Each decision is a stretch of work under one stated
// intention that changed code or ran a check. Normally each decision follows the last. When the agent abandons
// an approach, the branch ends, and the next decision grows from the point it went back to.
//
// Two kinds of evidence say a branch was abandoned:
//   • Reverted (Derived): a file's content returned to an earlier exact version, so the edits in between were
//     undone. The branch point is the decision that made the version it returned to.
//   • Stated (Recorded): the agent said so ("Worse, let me revert that", "that didn't work, back to…"). The branch
//     point is the decision before the abandoned one.
// For every abandoned branch, we check what it left behind: lines it added that are still in the final
// file, lines it removed that never came back, files it created that still exist. A stated abandonment whose
// changes are all still there is the case most worth a look.
import type { Chapter, FileHistory, Session, TraceEvent } from '@atv/model';
import { firstSentence } from '@atv/ingest';
import { lineDiff, splitLines } from './diff.ts';
import { displayPath, type Story } from './story.ts';

export interface DecisionFile {
  path: string;
  display: string;
  added: number;
  removed: number;
  versions: number[];
}

export type LeftoverStatus = 'undone' | 'partly' | 'kept' | 'unknown';

export interface Leftover {
  path: string;
  display: string;
  status: LeftoverStatus;
  added: number; // lines the branch added
  removed: number; // lines the branch removed
  keptAdded: string[]; // added lines still in the final file
  stillRemoved: string[]; // removed lines still missing from the final file
  created: boolean; // the branch created the file
  stillExists: boolean; // at the moment it was measured
  goneByEnd: boolean; // what was left over had been removed by the end of the session
}

export interface Abandonment {
  how: 'reverted' | 'stated' | 'both';
  atSeq: number;
  eventId: string; // the revert edit, or the message that said so
  said?: string; // the agent's words, when it said why
  detail: string;
  returnTo: string | null; // decision id the work went back to; null = the start of the request
  leftovers: Leftover[];
  status: LeftoverStatus | 'none'; // overall: what the branch left behind when the agent started again
  measuredSeq: number; // the moment the leftovers were measured: just before the next new change
  laterTask?: string; // undone while answering a later request, so the branch can't regrow in this one
  revertedPaths: string[]; // files the content revert put back exactly
  laterCleaned: boolean; // some leftovers were gone by the end of the session
}

export interface Decision {
  id: string;
  taskId: string;
  index: number; // 1-based within the session
  title: string;
  titleSource: Chapter['titleSource'];
  trigger?: string; // what it had just seen, in its own words
  chapterIds: string[];
  saidIds: string[];
  thoughtIds: string[];
  eventIds: string[];
  lookedFirst: string[]; // files read in the investigation just before it
  startSeq: number;
  endSeq: number;
  files: DecisionFile[];
  checks: { runs: number; passed: number; failed: number; last: 'pass' | 'fail' | null };
  parent: string | null; // null = grows from the request itself
  children: string[];
  abandoned?: Abandonment; // set on the first decision of an abandoned branch
  inAbandoned?: string; // id of the first decision of the abandoned branch this one sits in
  final: boolean; // on the path that led to the end of the request
  undo?: string; // this decision only undid the abandoned branch with this head id
}

export interface DecisionTree {
  byId: Map<string, Decision>;
  perTask: Map<string, { roots: string[]; decisions: string[] }>;
  ofEvent: Map<string, string>; // event id → decision id
  abandoned: Decision[]; // branch heads, in time order
  leftovers: number; // abandoned branches that left something behind
}

// Strong phrases only. "instead" alone shows up in plans far more than in reversals.
const ABANDON = /\b(revert(ing|ed)?\b(?! to (the )?(reference|original) structure)|roll(ing|ed)? (it |that |this )?back|undo(ing)? (that|this|it|the)|undid|go(ing)? back to|back to the (previous|original|old|working|good|earlier)|(didn'?t|doesn'?t|did not|does not) (work|help)|no (gain|improvement|speedup)|(is|was|got|made it) (slower|worse)|\bworse\b|abandon(ing)?|scrap(ping)?|start(ing)? over|(a )?different approach|another approach|drop(ping)? (that|this|the) (idea|approach|change))/i;
// talk about a revert that already happened, or one that might: not a new abandonment
const NOT_ABANDON = /\b(before revert(ing)?|whether to revert|if (it|that|this) (doesn'?t|fails)|or revert|could revert|might revert|would revert|after (the|a|my|that) (\w+ )?revert|(we'?re|we are|it'?s|is|are) back to|verify\b[^.]*\bback|confirm\b[^.]*\bback|instead of revert|keep(ing)? (it|that|this|them)\b|leave (it|that|this) in)/i;
const UNDO_TITLE = /^(revert|undo|restore|roll ?back|go back|back out|put back|reverting)\b/i;

export function buildDecisions(s: Session, story: Story): DecisionTree {
  const byChapter = new Map(s.chapters.map((c) => [c.id, c]));
  const fileByPath = new Map(s.files.map((f) => [f.path, f]));
  const byId = new Map<string, Decision>();
  const perTask = new Map<string, { roots: string[]; decisions: string[] }>();
  const ofEvent = new Map<string, string>();
  let n = 0;

  // 1. decisions: chapters that changed code or ran a check; investigation before them becomes their context
  for (const task of story.tasks) {
    const chs = [...new Set(task.eventIds.map((id) => s.byId.get(id)?.chapterId).filter(Boolean) as string[])].map((id) => byChapter.get(id)!).filter(Boolean);
    const list: Decision[] = [];
    let looked: string[] = [];
    let pendingChapters: Chapter[] = [];
    for (const c of chs) {
      const acts = c.eventIds.map((id) => s.byId.get(id)).filter(Boolean) as TraceEvent[];
      const changes = c.files.filter((f) => f.versions.length);
      const checks = acts.filter((e) => e.testResult || (e.shellKind === 'build' && (e.status === 'ok' || e.status === 'error') && !e.backgroundId));
      if (!changes.length && !checks.length) {
        // reading and searching: remember what it looked at, and let its words introduce the next decision
        for (const e of acts) for (const t of e.touches) if (t.op === 'read') looked.push(displayPath(s, t.path));
        pendingChapters.push(c);
        continue;
      }
      const d: Decision = {
        id: `d${++n}`,
        taskId: task.id,
        index: n,
        title: c.title,
        titleSource: c.titleSource,
        trigger: c.trigger,
        chapterIds: [...pendingChapters.map((x) => x.id), c.id],
        saidIds: [...pendingChapters.flatMap((x) => x.statements), ...c.statements],
        thoughtIds: [...pendingChapters.flatMap((x) => x.thoughts), ...c.thoughts],
        eventIds: [...pendingChapters.flatMap((x) => x.eventIds), ...c.eventIds],
        lookedFirst: [...new Set(looked)],
        startSeq: Math.min(c.startSeq, ...pendingChapters.map((x) => x.startSeq)),
        endSeq: c.endSeq,
        files: changes.map((f) => ({ path: f.path, display: f.display, added: f.added, removed: f.removed, versions: f.versions })),
        checks: {
          runs: checks.length,
          passed: checks.filter((e) => (e.testResult ? e.testResult === 'pass' : e.status === 'ok')).length,
          failed: checks.filter((e) => (e.testResult ? e.testResult === 'fail' : e.status === 'error')).length,
          last: checks.length ? (checks[checks.length - 1].testResult ?? (checks[checks.length - 1].status === 'ok' ? 'pass' : 'fail')) : null,
        },
        parent: list.length ? list[list.length - 1].id : null,
        children: [],
        final: false,
      };
      // a decision whose title says nothing ("Edited x.py") takes the intent stated while investigating
      if (d.titleSource === 'inferred' && pendingChapters.length) {
        const st = [...pendingChapters].reverse().find((x) => x.titleSource === 'stated');
        if (st) {
          d.title = st.title;
          d.titleSource = 'stated';
          d.trigger = d.trigger || st.trigger;
        }
      }
      looked = [];
      pendingChapters = [];
      list.push(d);
      byId.set(d.id, d);
      for (const id of [...d.eventIds, ...d.saidIds, ...d.thoughtIds]) ofEvent.set(id, d.id);
    }
    perTask.set(task.id, { roots: [], decisions: list.map((d) => d.id) });
  }

  const decisionOfSeq = (taskId: string, seq: number): Decision | undefined => {
    const ids = perTask.get(taskId)?.decisions || [];
    let hit: Decision | undefined;
    for (const id of ids) {
      const d = byId.get(id)!;
      if (d.startSeq <= seq) hit = d;
    }
    return hit;
  };
  const decisionOfEvent = (eventId: string | null | undefined): Decision | undefined => {
    if (!eventId) return undefined;
    const id = ofEvent.get(eventId);
    if (id) return byId.get(id);
    const e = s.byId.get(eventId);
    const tid = e ? story.taskOfEvent.get(e.id) : undefined;
    return e && tid ? decisionOfSeq(tid, e.seq) : undefined;
  };

  // 2. abandonments
  interface Cut {
    first: Decision; // first decision of the abandoned branch
    last: Decision; // last decision in it
    next?: Decision; // the decision that starts again
    returnTo: Decision | null;
    how: 'reverted' | 'stated';
    path?: string; // the file a content revert put back
    atSeq: number;
    eventId: string;
    said?: string;
    detail: string;
  }
  const cuts: Cut[] = [];

  // 2a. reverted by content: the versions between the restored one and the revert were abandoned
  for (const f of s.findings) {
    if (f.kind !== 'dead-end' || !f.path) continue;
    const fh = fileByPath.get(f.path);
    // a whole-file revert names the version it went back to; a word-for-word reversal of a snippet only has the step range
    const revert = fh?.versions.find((v) => v.revertOf != null && v.seq === f.endSeq) || fh?.versions.find((v) => v.seq === f.endSeq);
    if (!fh || !revert) continue;
    const abandonedVers = revert.revertOf != null ? fh.versions.slice(revert.revertOf + 1, revert.v) : fh.versions.filter((v) => v.seq >= f.startSeq && v.seq < f.endSeq && v.kind !== 'baseline');
    if (!abandonedVers.length) continue;
    const ds = [...new Set(abandonedVers.map((v) => decisionOfEvent(v.eventId)).filter(Boolean) as Decision[])].sort((a, b) => a.index - b.index);
    if (!ds.length) continue;
    const reverter = decisionOfEvent(revert.eventId);
    const restored = revert.revertOf != null ? fh.versions[revert.revertOf] : fh.versions[abandonedVers[0].v - 1];
    let returnTo = !restored || restored.kind === 'baseline' || !restored.eventId ? null : decisionOfEvent(restored.eventId) || null;
    if (returnTo && returnTo.index >= ds[0].index) returnTo = byId.get(ds[0].parent || '') || null;
    const task = ds[0].taskId;
    const ids = perTask.get(task)!.decisions;
    const last = ds[ds.length - 1];
    // the decision that made the revert usually *is* the fresh start; when it only reverted, the next one is
    const next = reverter && reverter.index > last.index ? reverter : byId.get(ids[ids.indexOf(last.id) + 1]);
    cuts.push({ first: ds[0], last, next, returnTo, how: 'reverted', path: f.path, atSeq: revert.seq, eventId: revert.eventId!, detail: f.detail });
  }

  // 2b. stated: the words that open a decision say the previous approach is being dropped
  for (const [, { decisions }] of perTask) {
    for (let i = 1; i < decisions.length; i++) {
      const d = byId.get(decisions[i])!;
      const prev = byId.get(decisions[i - 1])!;
      if (!prev.files.length) continue; // nothing to abandon but a check
      const words = d.saidIds.map((id) => s.byId.get(id)).filter((e): e is TraceEvent => !!e && e.seq < (s.byId.get(d.eventIds.find((x) => s.byId.get(x)?.versions.length) || '')?.seq ?? Infinity));
      const hit = words.find((e) => ABANDON.test(e.text || '') && !NOT_ABANDON.test(e.text || ''));
      if (!hit) continue;
      const m = (hit.text || '').match(ABANDON);
      const sentence = sentenceAround(hit.text || '', m?.index ?? 0);
      // "num_stages doesn't help" is about num_stages: only abandon the previous decision if it's what the words are about
      const ref = refersTo(sentence, prev, s, fileByPath);
      if (!ref.ok) continue;
      const detail = ref.via === 'words' ? `The agent’s words name ${ref.term}, which this branch’s edits don’t touch, so some of these lines may belong to a part it kept.` : '';
      cuts.push({ first: prev, last: prev, next: d, returnTo: byId.get(prev.parent || '') || null, how: 'stated', atSeq: hit.seq, eventId: hit.id, said: sentence, detail });
    }
  }

  // merge cuts that describe the same abandonment (a stated revert that the content confirms)
  cuts.sort((a, b) => a.first.index - b.first.index || (a.how === 'reverted' ? -1 : 1));
  const merged: (Cut & { both: boolean })[] = [];
  for (const c of cuts) {
    const same = merged.find((m) => m.first.id === c.first.id || (m.next && c.next && m.next.id === c.next.id && Math.abs(m.first.index - c.first.index) <= 1));
    if (same) {
      // two content reverts of one branch (a revert inside it, then one undoing it all): the outer one counts
      if (same.how === 'reverted' && c.how === 'reverted' && same.first.id === c.first.id) {
        if (c.atSeq > same.atSeq) Object.assign(same, { ...c, said: same.said, both: same.both });
        continue;
      }
      if (same.how !== c.how) same.both = true;
      if (c.said && !same.said) same.said = c.said;
      if (c.how === 'reverted' && same.how === 'stated') Object.assign(same, { ...c, said: same.said, both: true });
      continue;
    }
    merged.push({ ...c, both: false });
  }

  // 3. re-parent: the fresh start grows from where the work went back to
  for (const c of merged) {
    if (!c.next || c.next.index <= c.last.index) continue;
    const later = c.next.taskId !== c.first.taskId;
    if (!later) c.next.parent = c.returnTo ? c.returnTo.id : null;
    c.first.abandoned = {
      how: c.both ? 'both' : c.how,
      atSeq: c.atSeq,
      eventId: c.eventId,
      said: c.said,
      detail: c.detail,
      returnTo: c.returnTo?.id ?? null,
      leftovers: [],
      status: 'none',
      measuredSeq: c.atSeq,
      laterCleaned: false,
      laterTask: later ? c.next.taskId : undefined,
      revertedPaths: c.path ? [c.path] : [],
    };
    if (later) continue;
    // the next step only undid it ("Revert that"): it's the undo at the restart point
    const onlyReverts = c.next.files.length > 0 && c.next.files.every((f) => f.versions.every((v) => fileByPath.get(f.path)?.versions[v]?.revertOf != null));
    if ((UNDO_TITLE.test(c.next.title) || onlyReverts) && c.next.files.length && !c.next.checks.runs) c.next.undo = c.first.id;
  }

  // 4. children, roots, and which decisions sit inside an abandoned branch
  for (const d of byId.values()) {
    if (d.parent) byId.get(d.parent)?.children.push(d.id);
    else perTask.get(d.taskId)!.roots.push(d.id);
  }
  for (const d of byId.values()) d.children.sort((a, b) => byId.get(a)!.index - byId.get(b)!.index);
  for (const [, t] of perTask) {
    t.roots.sort((a, b) => byId.get(a)!.index - byId.get(b)!.index);
    // the final path: from the last decision of the request back to its root
    let cur = t.decisions.length ? byId.get(t.decisions[t.decisions.length - 1]) : undefined;
    while (cur) {
      cur.final = true;
      cur = cur.parent ? byId.get(cur.parent) : undefined;
    }
  }
  const mark = (head: Decision) => {
    const walk = (d: Decision) => {
      if (d !== head && d.abandoned) return; // a nested abandonment marks its own
      d.inAbandoned = head.id;
      for (const c of d.children) {
        const k = byId.get(c)!;
        if (!k.final) walk(k);
      }
    };
    walk(head);
  };
  for (const d of byId.values()) if (d.abandoned) mark(d);

  // 5. what each abandoned branch left behind
  const abandoned = [...byId.values()].filter((d) => d.abandoned).sort((a, b) => a.index - b.index);
  for (const head of abandoned) {
    const branch = [...byId.values()].filter((d) => d.inAbandoned === head.id);
    // measure when the agent started again: just before the first new change after the branch (an undo step counts as part of going back)
    const ids = perTask.get(head.taskId)!.decisions.map((id) => byId.get(id)!);
    const lastBranch = Math.max(...branch.map((d) => d.index));
    const later = head.abandoned!.laterTask ? perTask.get(head.abandoned!.laterTask)!.decisions.map((id) => byId.get(id)!) : [];
    const restart = [...ids, ...later].find((d) => d.index > lastBranch && !d.inAbandoned && !d.undo && d.files.length && d.startSeq > head.abandoned!.atSeq - 1);
    const firstEdit = restart ? Math.min(...restart.files.flatMap((f) => f.versions.map((v) => fileByPath.get(f.path)?.versions[v]?.seq ?? Infinity))) : Infinity;
    // a content revert is part of going back, so never measure before it
    const floor = head.abandoned!.how !== 'stated' ? head.abandoned!.atSeq + 1 : -Infinity;
    const at = Math.max(Number.isFinite(firstEdit) ? firstEdit : Infinity, floor);
    head.abandoned!.measuredSeq = Number.isFinite(at) ? at : (s.events[s.events.length - 1]?.seq ?? 0);
    head.abandoned!.leftovers = leftoversOf(s, branch, fileByPath, at, new Set(head.abandoned!.revertedPaths));
    head.abandoned!.status = overall(head.abandoned!.leftovers);
    head.abandoned!.laterCleaned = head.abandoned!.leftovers.some((l) => l.goneByEnd);
  }

  return { byId, perTask, ofEvent, abandoned, leftovers: abandoned.filter((d) => d.abandoned!.status === 'partly' || d.abandoned!.status === 'kept').length };
}

const STOP = new Set('about above after again against because before being below between could doesn didn does doing during each first further having here itself just more most other ourselves should since still such than that their them then there these they this those through under until very were what when where which while will with would your about really actually already instead approach different another better worse faster slower again version change changes thing things think means probably'.split(' '));

/** The distinctive words of a sentence: identifiers, and longer words that aren't filler. */
function distinct(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/[A-Za-z_][\w.]*[A-Za-z0-9_]/g)) {
    const w = m[0].toLowerCase();
    const ident = /[_.]|[a-z][A-Z]/.test(m[0]) || /\d/.test(m[0]);
    if (ident ? w.length >= 3 : w.length >= 5 && !STOP.has(w)) out.add(w.replace(/[.]+$/, ''));
  }
  return out;
}

function refersTo(sentence: string, prev: Decision, s: Session, fileByPath: Map<string, FileHistory>): { ok: boolean; via?: 'pronoun' | 'bare' | 'code' | 'words'; term?: string } {
  if (/\b(revert(ing)?|undo(ing)?|roll(ing)? back|back(ing)? out|drop(ping)?)\s+(that|this|it|those|these|the (last|previous) (change|edit|one))\b/i.test(sentence)) return { ok: true, via: 'pronoun' };
  const said = distinct(sentence);
  if (!said.size) return { ok: true, via: 'bare' }; // a bare "Worse." is about whatever was just tried
  const words = distinct([prev.title, prev.trigger || '', ...prev.saidIds.map((id) => s.byId.get(id)?.text || '')].join(' '));
  const pool = new Set<string>();
  for (const f of prev.files) {
    for (const p of f.display.split(/[/.]/)) if (p.length >= 3) pool.add(p.toLowerCase());
    const fh = fileByPath.get(f.path);
    for (const v of f.versions) {
      const ver = fh?.versions[v];
      const prevC = fh?.versions[v - 1]?.content;
      if (ver?.content != null && prevC != null) for (const l of lineDiff(prevC, ver.content)) if (l.t !== ' ') for (const w of distinct(l.text)) pool.add(w);
      else if (ver?.fragment) for (const w of distinct(ver.fragment.before + ' ' + ver.fragment.after)) pool.add(w);
    }
  }
  for (const w of said) if (pool.has(w)) return { ok: true, via: 'code', term: w };
  for (const w of said) if (words.has(w)) return { ok: true, via: 'words', term: w };
  return { ok: false };
}

function sentenceAround(text: string, at: number): string {
  const t = text.replace(/```[\s\S]*?```/g, ' ');
  const start = Math.max(0, t.lastIndexOf('.', at - 1) + 1, t.lastIndexOf('\n', at - 1) + 1);
  const rest = t.slice(start);
  return firstSentence(rest, 200) || firstSentence(t, 200);
}

const trivial = (l: string) => {
  const t = l.trim();
  return !t || /^[{}()[\];,]+$/.test(t) || /^(\/\/|#|\*|\/\*|\*\/)\s*$/.test(t);
};

/** A line's code, without its trailing comment or spacing: a reworded comment isn't a leftover. */
const code = (l: string) => l.replace(/\s+(#|\/\/).*$/, '').replace(/\s+/g, ' ').trim();

function counts(lines: string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const l of lines) if (!trivial(l) && code(l)) m.set(code(l), (m.get(code(l)) || 0) + 1);
  return m;
}

/** For each file the branch changed: compare the file before the branch with the file at the end of the session. */
function leftoversOf(_s: Session, branch: Decision[], fileByPath: Map<string, FileHistory>, atSeq: number, exact: Set<string>): Leftover[] {
  const out: Leftover[] = [];
  const paths = new Set(branch.flatMap((d) => d.files.map((f) => f.path)));
  for (const path of paths) {
    const fh = fileByPath.get(path);
    if (!fh) continue;
    const vs = branch.flatMap((d) => d.files.filter((f) => f.path === path).flatMap((f) => f.versions)).sort((a, b) => a - b);
    if (!vs.length) continue;
    const firstV = vs[0];
    const lastV = vs[vs.length - 1];
    const before = fh.versions[firstV - 1];
    const atEnd = fh.versions[lastV];
    const usable = fh.versions.filter((v) => v.kind !== 'disk' && v.kind !== 'between');
    // the file as it was when the agent started again (or at the end, if it never changed it after)
    const final = [...usable].reverse().find((v) => v.seq < atSeq) || usable[usable.length - 1];
    const end = usable[usable.length - 1];
    const created = !before || before.kind === 'delete' || (before.kind === 'baseline' && before.content == null && fh.versions[firstV].kind === 'create') || fh.versions[firstV].kind === 'create';
    const stillExists = !!final && final.kind !== 'delete';
    const display = fh.display;
    const base = { path, display, created, stillExists, goneByEnd: false };
    const pre = created ? '' : before?.content;
    if (pre == null || atEnd?.content == null || final?.content == null) {
      // content unknown: an exact reversal of this file, or a created file nobody deleted, are still facts
      if (exact.has(path) && !created) out.push({ ...base, status: 'undone', added: 0, removed: 0, keptAdded: [], stillRemoved: [] });
      else if (created && final?.kind === 'delete') out.push({ ...base, status: 'undone', added: 0, removed: 0, keptAdded: [], stillRemoved: [] });
      else out.push({ ...base, status: created && stillExists ? 'kept' : 'unknown', added: 0, removed: 0, keptAdded: [], stillRemoved: [] });
      continue;
    }
    const d = lineDiff(pre, atEnd.content);
    const addedLines = d.filter((l) => l.t === '+' && !trivial(l.text) && code(l.text)).map((l) => l.text);
    const removedLines = d.filter((l) => l.t === '-' && !trivial(l.text) && code(l.text)).map((l) => l.text);
    if (!addedLines.length && !removedLines.length) continue;
    const cPre = counts(splitLines(pre));
    const cFinal = counts(final.kind === 'delete' ? [] : splitLines(final.content));
    const keptAdded: string[] = [];
    const seenA = new Map<string, number>();
    for (const l of addedLines) {
      const k = code(l);
      const used = seenA.get(k) || 0;
      if ((cFinal.get(k) || 0) - (cPre.get(k) || 0) - used > 0) {
        keptAdded.push(l);
        seenA.set(k, used + 1);
      }
    }
    const stillRemoved: string[] = [];
    const seenR = new Map<string, number>();
    for (const l of removedLines) {
      const k = code(l);
      const used = seenR.get(k) || 0;
      if ((cPre.get(k) || 0) - (cFinal.get(k) || 0) - used > 0) {
        stillRemoved.push(l);
        seenR.set(k, used + 1);
      }
    }
    const total = addedLines.length + removedLines.length;
    const left = keptAdded.length + stillRemoved.length;
    // were the leftovers gone by the end anyway?
    let goneByEnd = false;
    if (left && end && end !== final && end.content != null) {
      const endLines = new Set(splitLines(end.kind === 'delete' ? '' : end.content).map(code));
      goneByEnd = keptAdded.every((l) => !endLines.has(code(l))) && stillRemoved.every((l) => endLines.has(code(l)));
    }
    out.push({ ...base, goneByEnd, status: left === 0 ? 'undone' : left >= total ? 'kept' : 'partly', added: addedLines.length, removed: removedLines.length, keptAdded, stillRemoved });
  }
  return out.sort((a, b) => rank(a.status) - rank(b.status) || a.display.localeCompare(b.display));
}

const rank = (x: LeftoverStatus) => ({ kept: 0, partly: 1, unknown: 2, undone: 3 })[x];

function overall(ls: Leftover[]): Abandonment['status'] {
  if (!ls.length) return 'none';
  if (ls.every((l) => l.status === 'undone')) return 'undone';
  if (ls.every((l) => l.status === 'unknown')) return 'unknown';
  if (ls.some((l) => l.status === 'kept' || l.status === 'partly')) return ls.every((l) => l.status === 'kept') ? 'kept' : 'partly';
  return 'unknown';
}

/** A short "what it did" line for a decision. */
export function decisionSummary(d: Decision): string {
  const parts: string[] = [];
  if (d.files.length) {
    const add = d.files.reduce((n, f) => n + f.added, 0);
    const del = d.files.reduce((n, f) => n + f.removed, 0);
    parts.push(`${d.files.length} file${d.files.length > 1 ? 's' : ''} +${add} −${del}`);
  }
  if (d.checks.runs) parts.push(`${d.checks.runs} check${d.checks.runs > 1 ? 's' : ''}, last ${d.checks.last === 'pass' ? 'passed' : 'failed'}`);
  return parts.join(' · ');
}

export const isScratch = (p: string) => /(^|\/)(scratch|tmp|temp|_temp\w*)\//i.test(p) || /(^|\/)(repro|debug|test_?tmp|scratch)[\w.-]*\.\w+$/i.test(p);
