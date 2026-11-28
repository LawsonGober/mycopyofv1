// Why the agent did things: link each action to the words that preceded it, then cut the session into
// chapters — stretches of work that follow one stated intention — and place chapters under goals (plan steps or prompts).
// Chapters are what the Timeline shows zoomed out; chapters.ts groups the code-changing ones into chapters.
import type { Category, Chapter, FileHistory, Goal, TraceEvent } from '@atv/model';
import { basename, intentAndTrigger, intentTitle, oneLine, trunc } from '@atv/ingest';

const ACTION: Set<Category> = new Set(['explore', 'edit', 'run', 'test', 'plan', 'delegate']);
export const isAction = (e: TraceEvent) => ACTION.has(e.category);

/** Each action's reasons: the agent's latest narration in this turn, plus the thinking right before it. */
export function linkReasons(events: TraceEvent[]) {
  let lastSay: TraceEvent | null = null;
  let thoughts: TraceEvent[] = [];
  let lastThought: TraceEvent | null = null;
  for (const e of events) {
    if (e.category === 'prompt') {
      lastSay = null;
      thoughts = [];
      lastThought = null;
    } else if (e.category === 'message') lastSay = e;
    else if (e.category === 'thinking') {
      thoughts.push(e);
      lastThought = e;
    } else if (isAction(e)) {
      const ids: string[] = [];
      if (lastSay) ids.push(lastSay.id);
      if (thoughts.length) ids.push(...thoughts.slice(-2).map((t) => t.id));
      else if (lastThought) ids.push(lastThought.id);
      e.reasonIds = ids;
      // Thinking right before a batch of parallel calls explains the whole batch.
      const next = events[e.seq + 1];
      if (!next || !isAction(next) || next.messageId !== e.messageId) thoughts = [];
    }
  }
}

interface Draft {
  statements: TraceEvent[];
  thoughts: TraceEvent[];
  actions: TraceEvent[];
  prompt?: TraceEvent;
}

export function buildChapters(events: TraceEvent[], files: FileHistory[]): { chapters: Chapter[]; goals: Goal[] } {
  // ── 1. segment ──
  const drafts: Draft[] = [];
  let cur: Draft | null = null;
  let prompt: TraceEvent | undefined;
  const open = () => {
    cur = { statements: [], thoughts: [], actions: [], prompt };
    drafts.push(cur);
    return cur;
  };
  for (const e of events) {
    if (e.category === 'prompt') {
      prompt = e;
      cur = null;
      continue;
    }
    if (e.sidechain && cur) {
      if (isAction(e)) (cur as Draft).actions.push(e);
      continue;
    }
    if (e.category === 'message') {
      const c: Draft = cur && !(cur as Draft).actions.length ? cur : open();
      c.statements.push(e);
    } else if (e.category === 'thinking') {
      // Thinking opens a new chapter only for agents that never narrate; otherwise it joins the current one.
      const c: Draft = cur && (!(cur as Draft).actions.length || (cur as Draft).statements.length) ? cur : open();
      c.thoughts.push(e);
    } else if (isAction(e)) {
      (cur || open()).actions.push(e);
    }
  }

  // ── 2. merge small investigation stretches so the list reads as intentions, not chatter ──
  const merged: Draft[] = [];
  const quiet = (d: Draft) => !d.actions.some((a) => a.category === 'edit' || a.category === 'test');
  for (const d of drafts) {
    if (!d.actions.length && !d.statements.length) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.prompt === d.prompt && quiet(prev) && quiet(d) && prev.actions.length + d.actions.length <= 10 && prev.statements.length + d.statements.length <= 4) {
      prev.statements.push(...d.statements);
      prev.thoughts.push(...d.thoughts);
      prev.actions.push(...d.actions);
      continue;
    }
    // A closing statement with no actions (the final summary) stays its own chapter only if it's the last thing said.
    merged.push(d);
  }

  // ── 3. build chapters ──
  const fileByPath = new Map(files.map((f) => [f.path, f]));
  const chapters: Chapter[] = merged.map((d, i) => {
    const id = 'c' + (i + 1);
    const all = [...d.statements, ...d.thoughts, ...d.actions].sort((a, b) => a.seq - b.seq);
    const counts: Partial<Record<Category, number>> = {};
    for (const a of d.actions) counts[a.category] = (counts[a.category] || 0) + 1;
    const fileMap = new Map<string, Chapter['files'][number]>();
    for (const a of d.actions) {
      for (const v of a.versions) {
        const f = fileByPath.get(v.path);
        const ver = f?.versions[v.v];
        if (!f || !ver) continue;
        ver.chapterId = id;
        if (ver.sideEffect || (ver.kind === 'shell' && ver.content == null && !ver.fragment)) continue; // side effects of commands aren't the chapter's changes
        const x = fileMap.get(v.path) || { path: v.path, display: f.display, added: 0, removed: 0, functions: [], versions: [] };
        x.added += ver.added;
        x.removed += ver.removed;
        x.versions.push(v.v);
        for (const fn of ver.functions) if (!x.functions.includes(fn)) x.functions.push(fn);
        fileMap.set(v.path, x);
      }
    }
    const said = d.statements.map((s) => s.text || '').find((t) => intentTitle(t).length > 8);
    let title = '';
    let trigger = '';
    if (said) ({ intent: title, trigger } = intentAndTrigger(said));
    let titleSource: Chapter['titleSource'] = 'stated';
    if (!title && d.thoughts.length) {
      ({ intent: title, trigger } = intentAndTrigger(d.thoughts[0].text || ''));
      titleSource = 'reasoning';
    }
    if (!title) {
      title = actionTitle(d.actions, [...fileMap.values()]);
      titleSource = 'inferred';
    }
    for (const a of all) a.chapterId = id;
    return {
      id,
      index: i + 1,
      title,
      titleSource,
      trigger: trigger || undefined,
      statements: d.statements.map((s) => s.id),
      thoughts: d.thoughts.map((s) => s.id),
      eventIds: d.actions.map((a) => a.id),
      startSeq: all[0]?.seq ?? 0,
      endSeq: all[all.length - 1]?.seq ?? 0,
      files: [...fileMap.values()].sort((a, b) => b.added + b.removed - (a.added + a.removed)),
      outcome: 'unverified',
      counts,
      promptId: d.prompt?.id,
    };
  });

  scoreOutcomes(chapters, events, files);
  const goals = buildGoals(chapters, events);
  return { chapters, goals };
}

function actionTitle(actions: TraceEvent[], files: Chapter['files']): string {
  if (!actions.length) return 'Summarized the work';
  const c = (k: Category) => actions.filter((a) => a.category === k).length;
  if (files.length) return `Changed ${files.slice(0, 2).map((f) => basename(f.path)).join(' and ')}${files.length > 2 ? ` and ${files.length - 2} more` : ''}`;
  if (c('test')) return 'Ran ' + (actions.find((a) => a.category === 'test')?.title.replace(/^Ran /, '') || 'tests');
  if (c('explore') >= actions.length / 2) {
    const reads = [...new Set(actions.flatMap((a) => a.touches.filter((t) => t.op === 'read').map((t) => basename(t.path))))];
    return reads.length ? `Looked at ${reads.slice(0, 3).join(', ')}${reads.length > 3 ? '…' : ''}` : 'Explored the workspace';
  }
  return actions[0].title;
}

function scoreOutcomes(chapters: Chapter[], events: TraceEvent[], files: FileHistory[]) {
  const byId = new Map(events.map((e) => [e.id, e]));
  const fileByPath = new Map(files.map((f) => [f.path, f]));
  for (let i = 0; i < chapters.length; i++) {
    const chapter = chapters[i];
    const acts = chapter.eventIds.map((id) => byId.get(id)!).filter(Boolean);
    const own = new Set(chapter.files.flatMap((f) => f.versions.map((v) => f.path + '#' + v)));
    const edits = acts.filter((a) => a.versions.some((v) => own.has(v.path + '#' + v.v)));
    if (!edits.length) {
      const t = [...acts].reverse().find((a) => a.category === 'test' && a.testResult);
      chapter.outcome = t ? (t.testResult === 'pass' ? 'verified' : 'failed') : 'exploration';
      if (t) chapter.outcomeEventId = t.id;
      continue;
    }
    // Reverted later?
    const dead = chapter.files.some((f) => f.versions.some((v) => fileByPath.get(f.path)?.versions[v]?.deadEnd));
    if (dead) {
      chapter.outcome = 'reverted';
      for (const f of chapter.files) {
        const h = fileByPath.get(f.path);
        const rv = h?.versions.find((v) => v.revertOf != null && v.revertOf < Math.min(...f.versions) && v.v > Math.max(...f.versions));
        const ev = rv?.eventId ? byId.get(rv.eventId) : undefined;
        if (ev?.chapterId) chapter.revertedBy = ev.chapterId;
      }
      continue;
    }
    // First test after the last edit, before another chapter touches the same files.
    const lastEdit = edits[edits.length - 1].seq;
    const paths = new Set(chapter.files.map((f) => f.path));
    let outcome: Chapter['outcome'] = 'unverified';
    for (let s = lastEdit + 1; s < events.length; s++) {
      const e = events[s];
      if (e.chapterId !== chapter.id && e.versions.some((v) => paths.has(v.path))) break;
      if (e.category === 'test' && e.testResult) {
        outcome = e.testResult === 'pass' ? 'verified' : 'failed';
        chapter.outcomeEventId = e.id;
        break;
      }
    }
    chapter.outcome = outcome;
  }
}

function buildGoals(chapters: Chapter[], events: TraceEvent[]): Goal[] {
  // Replay plan updates: which plan item was active when each chapter started?
  const goals = new Map<string, Goal>();
  const keyOf = (t: string) => oneLine(t).toLowerCase().slice(0, 120);
  let active: string | null = null;
  const tasks = new Map<string, string>(); // TaskCreate id → goal key
  const timeline: { seq: number; key: string | null }[] = [];
  const ensure = (text: string): Goal => {
    const k = keyOf(text);
    let g = goals.get(k);
    if (!g) {
      g = { id: 'g' + (goals.size + 1), title: trunc(oneLine(text), 120), source: 'plan', status: 'pending', chapterIds: [] };
      goals.set(k, g);
    }
    return g;
  };
  for (const e of events) {
    const plan = (e as any).plan;
    if (!plan) continue;
    if (Array.isArray(plan)) {
      for (const it of plan) if (it.text) ensure(it.text).status = it.status;
      const act = plan.find((x: any) => x.status === 'active');
      active = act ? keyOf(act.text) : null;
    } else if (plan.id) {
      if (plan.subject) tasks.set(plan.id, keyOf(plan.subject));
      const k = tasks.get(plan.id);
      if (k) {
        const g = goals.get(k) || ensure(plan.subject || k);
        const st = String(plan.status || '');
        g.status = /complete/.test(st) ? 'done' : /progress/.test(st) ? 'active' : /delete/.test(st) ? 'done' : g.status;
        if (/progress/.test(st)) active = k;
        else if (/complete|delete/.test(st) && active === k) active = null;
      }
    }
    timeline.push({ seq: e.seq, key: active });
  }
  const activeAt = (seq: number) => {
    let k: string | null = null;
    for (const t of timeline) {
      if (t.seq > seq) break;
      k = t.key;
    }
    return k;
  };

  // Ideas with no active plan item fall under the prompt they answer.
  const promptGoals = new Map<string, Goal>();
  const byId = new Map(events.map((e) => [e.id, e]));
  const out: Goal[] = [];
  const pushOnce = (g: Goal) => {
    if (!out.includes(g)) out.push(g);
  };
  for (const chapter of chapters) {
    const firstAct = chapter.eventIds.length ? byId.get(chapter.eventIds[0])!.seq : chapter.startSeq;
    const k = activeAt(firstAct);
    let g = k ? goals.get(k) : undefined;
    if (!g) {
      const pid = chapter.promptId || '_none';
      g = promptGoals.get(pid);
      if (!g) {
        const p = chapter.promptId ? byId.get(chapter.promptId) : undefined;
        g = { id: 'gp' + (promptGoals.size + 1), title: p ? trunc(oneLine(p.text || ''), 140) : 'Work the agent did without an active plan step', source: 'prompt', status: 'unknown', chapterIds: [], promptId: chapter.promptId };
        promptGoals.set(pid, g);
      }
    }
    g.chapterIds.push(chapter.id);
    chapter.goalId = g.id;
    pushOnce(g);
  }
  // Plan items that never got an chapter still show (e.g. "pending" steps the agent never reached).
  for (const g of goals.values()) pushOnce(g);
  return out;
}

