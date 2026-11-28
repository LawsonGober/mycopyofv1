// What led the agent to each decision, as far as the log can show it.
//   • Read (Recorded): files it opened before deciding, especially the one it then changed.
//   • Pattern (Derived): its new code uses names that already existed in a file it had read. That's the closest a
//     log gets to "it saw how this was done elsewhere and copied it".
//   • Error (Recorded): a check or command that had just failed.
//   • Asked (Recorded): what you asked, when the decision opens a request or echoes your words.
//   • Said / Thought (Recorded): its own words and, when the provider keeps it, its reasoning.
// The "why" a model would write sits on top of these, labeled Inferred. This prototype doesn't call a model: it
// fills that slot from a template so the layout can be judged, and says so on screen.
import type { Session, TraceEvent } from '@atv/model';
import type { Decision, DecisionTree } from './decisions.ts';
import type { ErrorModel } from './errors.ts';
import { displayPath, eventChanges, promptTitle, type Story } from './story.ts';

export type InfluenceKind = 'asked' | 'error' | 'read' | 'pattern' | 'said' | 'thought';

export interface Influence {
  kind: InfluenceKind;
  label: string; // short, for the chip
  detail: string; // a sentence for the detail panel
  eventIds: string[];
  source?: string; // a file path, or an error id, shared across decisions for cross-highlighting
  terms?: string[];
  certainty: 'Recorded' | 'Derived';
}

export interface Why {
  influences: Influence[];
  mock: string; // what a model's explanation might say: built from the influences by a template
}

const KEYWORDS = new Set('const let var function return import export from default class extends interface type async await new this true false null undefined void typeof instanceof while for else switch case break continue throw catch finally try public private protected static readonly self none pass def elif lambda yield with print string number boolean object array value values data result error props state children index length item items key keys name type text test expect describe should mock json then each push some find filter map join split slice promise error date array object math console window document react usestate useeffect usememo useref usecallback string number boolean record partial readonly setTimeout settimeout process require module exports buffer symbol'.split(' '));

/** Names worth matching: camelCase, snake_case, dotted members and PascalCase, not keywords or tiny words. */
function idents(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/[A-Za-z_$][\w$]{3,}/g)) {
    const w = m[0];
    if (KEYWORDS.has(w.toLowerCase())) continue;
    if (/[a-z][A-Z]|_|^[A-Z][a-z]+[A-Z]/.test(w) || (w.length >= 7 && /^[a-z]+$/.test(w) === false)) out.add(w);
  }
  return out;
}

export function buildInfluences(s: Session, story: Story, tree: DecisionTree, errors: ErrorModel): Map<string, Why> {
  const out = new Map<string, Why>();
  const fileByPath = new Map(s.files.map((f) => [f.path, f]));

  // what the agent actually saw of a file before a given step: the output of its reads (cat, sed -n, Read…),
  // falling back to the file's reconstructed content at that point
  const readsOf = new Map<string, TraceEvent[]>();
  for (const e of s.events) for (const t of e.touches) if (t.op === 'read') readsOf.set(t.path, [...(readsOf.get(t.path) || []), e]);
  const seenBefore = (path: string, seq: number): { content: string; seq: number; eventId: string } | null => {
    const reads = (readsOf.get(path) || []).filter((e) => e.seq < seq);
    if (!reads.length) return null;
    const lastRead = reads[reads.length - 1];
    const shown = reads.map((e) => (e.touches.filter((t) => t.op === 'read').length === 1 ? e.output || '' : '')).join('\n');
    const v = [...(fileByPath.get(path)?.versions || [])].reverse().find((x) => x.seq <= lastRead.seq && x.content != null);
    const content = shown.trim().length > 40 ? shown : v?.content;
    return content ? { content, seq: lastRead.seq, eventId: lastRead.id } : null;
  };

  for (const d of tree.byId.values()) {
    const inf: Influence[] = [];
    const task = story.tasks.find((t) => t.id === d.taskId);
    const ids = tree.perTask.get(d.taskId)!.decisions;
    const prev = ids.indexOf(d.id) > 0 ? tree.byId.get(ids[ids.indexOf(d.id) - 1]) : undefined;
    // what happened since the previous decision began (a failure inside it is what this one reacts to)
    const from = prev ? prev.startSeq : (task?.startSeq ?? 0);

    // asked: the request this decision opens, or one whose words it echoes
    if (task?.prompt && (!prev || overlap(task.prompt.text || '', d.title) >= 2)) {
      inf.push({ kind: 'asked', label: 'You asked', detail: `“${promptTitle(task.prompt.text, 160)}”`, eventIds: [task.prompt.id], certainty: 'Recorded' });
    }

    // error: the latest failure between the previous decision and this one
    const fail = [...s.events].reverse().find((e) => e.seq < d.startSeq + 2 && e.seq > from - 1 && errors.ofEvent.has(e.id));
    if (fail) {
      const th = errors.byId.get(errors.ofEvent.get(fail.id)!)!;
      inf.push({ kind: 'error', label: th.kind === 'reported' ? 'After your report' : 'After a failure', detail: `${th.kind === 'reported' ? 'You reported' : 'It had just seen'}: ${th.message.slice(0, 180)}`, eventIds: [fail.id], source: th.id, certainty: 'Recorded' });
    }

    // the code it wrote, for matching against what it had read
    const added: string[] = [];
    for (const id of d.eventIds) {
      const e = s.byId.get(id);
      if (!e?.versions.length) continue;
      for (const c of eventChanges(s, e)) for (const l of c.lines) if (l.t === '+') added.push(l.text);
    }
    const mine = idents(added.join('\n'));
    const edited = new Set(d.files.map((f) => f.path));

    // read + pattern
    const readFiles = new Map<string, TraceEvent>();
    for (const e of s.events) {
      if (e.seq >= d.startSeq + 1 || e.seq < from - 40) continue;
      for (const t of e.touches) if (t.op === 'read') readFiles.set(t.path, e);
    }
    for (const id of d.eventIds) {
      const e = s.byId.get(id);
      if (e) for (const t of e.touches) if (t.op === 'read' && e.seq <= (s.byId.get(d.eventIds.find((x) => s.byId.get(x)?.versions.length) || '')?.seq ?? Infinity)) readFiles.set(t.path, e);
    }
    const patterns: { path: string; shared: string[]; eventId: string }[] = [];
    for (const [path, ev] of readFiles) {
      if (edited.has(path) || !mine.size || /\.(log|txt|lock|csv)$/i.test(path)) continue;
      const seen = seenBefore(path, d.endSeq + 1);
      if (!seen) continue;
      const theirs = idents(seen.content);
      // names it introduced in this edit that already existed in the file it read, minus names the edited file already had
      const editedBefore = [...edited].map((p) => seenBefore(p, d.startSeq + 1)?.content || '').join('\n');
      const own = idents(editedBefore);
      const shared = [...mine].filter((w) => theirs.has(w) && !own.has(w));
      if (shared.length >= 2) patterns.push({ path, shared: shared.slice(0, 6), eventId: ev.id });
    }
    patterns.sort((a, b) => b.shared.length - a.shared.length);
    for (const p of patterns.slice(0, 2))
      inf.push({ kind: 'pattern', label: `Follows ${base(p.path)}`, detail: `Its new code uses ${p.shared.slice(0, 4).map((w) => '`' + w + '`').join(', ')}, which were already in ${displayPath(s, p.path)}, a file it had read.`, eventIds: [p.eventId], source: p.path, terms: p.shared, certainty: 'Derived' });

    const readList = [...readFiles.entries()].sort((a, b) => b[1].seq - a[1].seq);
    const readEdited = readList.filter(([p]) => edited.has(p));
    const readOther = readList.filter(([p]) => !edited.has(p) && !patterns.some((x) => x.path === p));
    for (const [p, e] of readEdited.slice(0, 2)) inf.push({ kind: 'read', label: `Read ${base(p)}`, detail: `It read ${displayPath(s, p)} at step ${e.seq + 1} before changing it.`, eventIds: [e.id], source: p, certainty: 'Recorded' });
    if (readOther.length) inf.push({ kind: 'read', label: readOther.length === 1 ? `Read ${base(readOther[0][0])}` : `Read ${readOther.length} other files`, detail: `It also read ${readOther.slice(0, 5).map(([p]) => base(p)).join(', ')}${readOther.length > 5 ? ` and ${readOther.length - 5} more` : ''}.`, eventIds: readOther.slice(0, 5).map(([, e]) => e.id), source: readOther.length === 1 ? readOther[0][0] : undefined, certainty: 'Recorded' });

    // its own words and reasoning
    if (d.trigger) inf.push({ kind: 'said', label: 'It said', detail: `“${d.trigger}”`, eventIds: d.saidIds.slice(0, 1), certainty: 'Recorded' });
    const thought = d.thoughtIds.map((id) => s.byId.get(id)).find((e) => (e?.text || '').trim().length > 20);
    if (thought) inf.push({ kind: 'thought', label: 'Its reasoning', detail: (thought.text || '').replace(/\s+/g, ' ').slice(0, 400), eventIds: [thought.id], certainty: 'Recorded' });

    out.set(d.id, { influences: inf, mock: mockWhy(d, inf) });
  }
  return out;
}

const base = (p: string) => p.split('/').pop() || p;

function overlap(a: string, b: string): number {
  const w = (t: string) => new Set((t.toLowerCase().match(/[a-z]{4,}/g) || []).filter((x) => !KEYWORDS.has(x)));
  const A = w(a);
  return [...w(b)].filter((x) => A.has(x)).length;
}

/** The sentence a model would write. Here it's a template over the evidence, so it can't say more than the evidence does. */
function mockWhy(_d: Decision, inf: Influence[]): string {
  const err = inf.find((i) => i.kind === 'error');
  const pat = inf.find((i) => i.kind === 'pattern');
  const read = inf.find((i) => i.kind === 'read');
  const asked = inf.find((i) => i.kind === 'asked');
  const parts: string[] = [];
  if (err) parts.push(err.label === 'After your report' ? 'it was answering your report that something broke' : 'it was reacting to the failure it had just seen');
  if (pat) parts.push(`it copied an approach it saw in ${pat.label.replace(/^Follows /, '')} (${(pat.terms || []).slice(0, 2).map((w) => '`' + w + '`').join(', ')})`);
  else if (read) parts.push(`it had just ${read.label.replace(/^Read/, 'read')}`);
  if (asked && !err) parts.push('it was working toward what you asked');
  if (!parts.length) return 'The log doesn’t show what prompted this decision. A model reading the surrounding messages might find a reason; this placeholder won’t invent one.';
  return `Most likely, ${parts.join('; and ')}.`;
}
