// Ideas: what the agent was trying to achieve for each prompt. Only chapters that changed code count.
// Within one prompt, chapters are clustered by what they touched (functions, files), what they talked about
// (distinctive words) and the plan step they ran under. A prompt that sent the agent after several problems
// yields several ideas; different prompts never share one. All of this is an inference, labeled as such.
import type { Chapter, ChapterFile, Goal, Idea, Outcome, Requirement, TraceEvent } from '@atv/model';
import { basename, intentTitle, sentences } from '@atv/ingest';

const STOP = new Set(
  'the a an and or but if then than that this these those with without for from into onto over under about above below to of in on at by as is are was were be been being it its you your we our they them their i me my not no yes do does did done have has had can could should would will shall may might must also just only more most less very so such each every any all some other another same own both either neither use using used make made need needs want like get got let one two three new old first last next please now here there still back again file files code change changes changed edit edits update updated add added fix fixed line lines run ran test tests check checks work works working see look looks good great okay ok well want going able done let\'s i\'ll i\'m that\'s it\'s'.split(' '),
);

function terms(s: string): string[] {
  return (s.toLowerCase().replace(/[‘’]/g, "'").match(/[a-z_][a-z0-9_]{2,}/g) || []).filter((w) => w.length > 2 && !STOP.has(w) && !/^\d/.test(w));
}

/** Throwaway files: probes, debug scripts, profiling harnesses, notes. They support an idea; they aren't one. */
export const SCRATCH_FILE = /(^|\/)(scratch\w*|tmp|temp|debug|dbg|probes?|experiments?|sandbox|playground|memory|notes)\/|(^|\/)(dbg|debug|prof|profile|bench|mb|test_|tmp|scratch|probe|try|quick|check_|repro|_)[\w.-]*\.\w+$|_(dbg|debug|bench|prof|tmp|scratch|old|bak|v\d+\w?)\.\w+$|\.(md|txt|log|csv|json)$/i;

interface Unit {
  ch: Chapter;
  scratch: boolean;
  fns: Set<string>;
  files: Set<string>;
  tf: Map<string, number>;
  goal?: string;
  size: number;
}

const jacc = (a: Set<string>, b: Set<string>) => {
  if (!a.size || !b.size) return 0;
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n / (a.size + b.size - n);
};

export function buildIdeas(chapters: Chapter[], events: TraceEvent[], goals: Goal[]): Idea[] {
  const byId = new Map(events.map((e) => [e.id, e]));
  const planGoal = new Map(goals.filter((g) => g.source === 'plan').map((g) => [g.id, g]));
  const coding = chapters.filter((c) => c.files.length);
  const scopes = new Map<string, Chapter[]>();
  for (const c of coding) {
    const k = c.promptId || '_';
    scopes.set(k, [...(scopes.get(k) || []), c]);
  }

  const clusters: Chapter[][] = [];
  for (const group of scopes.values()) {
    const units: Unit[] = group.map((ch) => {
      const words = [ch.title, ch.trigger || '', ...ch.statements.map((id) => byId.get(id)?.text || '').map((t) => t.slice(0, 1200)), ...ch.files.flatMap((f) => [basename(f.path).replace(/\.\w+$/, ''), ...f.functions])].join(' ');
      const tf = new Map<string, number>();
      for (const w of terms(words)) tf.set(w, (tf.get(w) || 0) + 1);
      return {
        ch,
        scratch: ch.files.every((f) => SCRATCH_FILE.test(f.display)),
        fns: new Set(ch.files.flatMap((f) => f.functions.map((fn) => f.path + '#' + fn))),
        files: new Set(ch.files.map((f) => f.path)),
        tf,
        goal: ch.goalId && planGoal.has(ch.goalId) ? ch.goalId : undefined,
        size: ch.files.reduce((n, f) => n + f.added + f.removed, 0),
      };
    });
    // idf within this prompt: a word every chapter uses says nothing about which problem it's on
    const df = new Map<string, number>();
    for (const u of units) for (const w of u.tf.keys()) df.set(w, (df.get(w) || 0) + 1);
    const N = units.length;
    const vec = units.map((u) => {
      const v = new Map<string, number>();
      let norm = 0;
      for (const [w, c] of u.tf) {
        const idf = Math.log(1 + N / (df.get(w) || 1));
        if (N > 3 && (df.get(w) || 0) > N * 0.6) continue;
        const x = (1 + Math.log(c)) * idf;
        v.set(w, x);
        norm += x * x;
      }
      return { v, norm: Math.sqrt(norm) || 1 };
    });
    const cos = (i: number, j: number) => {
      const a = vec[i];
      const b = vec[j];
      let dot = 0;
      for (const [w, x] of a.v) {
        const y = b.v.get(w);
        if (y) dot += x * y;
      }
      return dot / (a.norm * b.norm);
    };
    // when every chapter edits the same one file, sharing it says nothing
    const manyFiles = new Set(units.filter((u) => !u.scratch).flatMap((u) => [...u.files])).size > 1;
    const sim: number[][] = units.map(() => new Array(N).fill(0));
    for (let i = 0; i < N; i++)
      for (let j = i + 1; j < N; j++) {
        const a = units[i];
        const b = units[j];
        let s = 0.45 * jacc(a.fns, b.fns) + (manyFiles ? 0.12 * jacc(a.files, b.files) : 0) + 0.43 * cos(i, j);
        if (a.goal && b.goal) s += a.goal === b.goal ? 0.08 : -0.3;
        if (a.ch.revertedBy === b.ch.id || b.ch.revertedBy === a.ch.id) s += 0.5; // an undo belongs with what it undid
        if (j === i + 1) s += 0.04; // a little continuity
        sim[i][j] = sim[j][i] = s;
      }
    // average-linkage agglomeration over the real work; scratch-only chapters join the idea they served afterwards
    const product = units.map((u, i) => (u.scratch ? -1 : i)).filter((i) => i >= 0);
    const seed = product.length ? product : units.map((_, i) => i);
    let cl: number[][] = seed.map((i) => [i]);
    const cap = Math.max(1, Math.min(10, Math.round(Math.sqrt(seed.length) * 1.3)));
    const link = (A: number[], B: number[]) => {
      let t = 0;
      for (const a of A) for (const b of B) t += sim[a][b];
      return t / (A.length * B.length);
    };
    while (cl.length > 1) {
      let best = -Infinity;
      let bi = 0;
      let bj = 1;
      for (let i = 0; i < cl.length; i++)
        for (let j = i + 1; j < cl.length; j++) {
          const l = link(cl[i], cl[j]);
          if (l > best) {
            best = l;
            bi = i;
            bj = j;
          }
        }
      if (best < 0.22 && cl.length <= cap) break;
      cl[bi] = [...cl[bi], ...cl[bj]].sort((a, b) => a - b);
      cl.splice(bj, 1);
    }
    // a lone one-line tweak is not an idea of its own: fold it into its closest neighbour
    if (cl.length > 1)
      cl = cl.filter((c, ci) => {
        if (c.length > 1 || units[c[0]].size > 6) return true;
        let best = -1;
        let bs = -Infinity;
        cl.forEach((d, di) => {
          if (di === ci || (d.length === 1 && units[d[0]].size <= 6)) return;
          const l = link(c, d);
          if (l > bs) {
            bs = l;
            best = di;
          }
        });
        if (best < 0) return true;
        cl[best].push(c[0]);
        cl[best].sort((a, b) => a - b);
        return false;
      });
    if (product.length)
      units.forEach((u, i) => {
        if (!u.scratch) return;
        // the idea it's most like; ties go to the next idea in time (a probe usually prepares the change that follows)
        let best = 0;
        let bs = -Infinity;
        cl.forEach((c, ci) => {
          const after = c.some((j) => j > i) ? 0.03 : 0;
          const near = Math.min(...c.map((j) => Math.abs(j - i)));
          const l = link([i], c) + after - near * 0.004;
          if (l > bs) {
            bs = l;
            best = ci;
          }
        });
        cl[best].push(i);
        cl[best].sort((a, b) => a - b);
      });
    for (const c of cl) clusters.push(c.map((i) => units[i].ch));
  }

  clusters.sort((a, b) => a[0].startSeq - b[0].startSeq);
  const perPrompt = new Map<string, number>();
  for (const c of clusters) perPrompt.set(c[0].promptId || '_', (perPrompt.get(c[0].promptId || '_') || 0) + 1);
  const codingIds = new Set(coding.map((c) => c.id));
  const ideas = clusters.map((chs, k) => makeIdea(chs, k, byId, planGoal, perPrompt.get(chs[0].promptId || '_') === 1, codingIds));
  titleFromSummaries(ideas, events);
  return ideas;
}

/**
 * Agents usually end a turn with a summary listing what they did, one bullet per change, naming files.
 * A bullet that clearly names an idea's files is the agent's own words for what that idea achieved.
 */
function titleFromSummaries(ideas: Idea[], events: TraceEvent[]) {
  const byPrompt = new Map<string, Idea[]>();
  for (const i of ideas) byPrompt.set(i.promptId || '_', [...(byPrompt.get(i.promptId || '_') || []), i]);
  for (const [pid, group] of byPrompt) {
    const start = pid === '_' ? 0 : events.findIndex((e) => e.id === pid);
    let end = events.findIndex((e, k) => k > start && e.category === 'prompt');
    if (end < 0) end = events.length;
    let summary: TraceEvent | undefined;
    for (let k = end - 1; k > start; k--)
      if (events[k].category === 'message' && (events[k].text || '').length > 120) {
        summary = events[k];
        break;
      }
    if (!summary) continue;
    const bullets = (summary.text || '')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /^([-*•]|\d+[.)])\s+/.test(l))
      .map((l) => l.replace(/^([-*•]|\d+[.)])\s+/, ''))
      // instructions to the person ("To try it, run…") say what to do next, not what was done
      .filter((l) => !/^(\*\*)?(to (try|test|run|use|see)|run |open |press |click |note|if |you |then |make sure|remember|restart|deploy|next|todo)/i.test(l));
    if (group.length === 1) {
      // one idea for this prompt: the wrap-up's opening "Implemented / Fixed / Added …" says what it achieved
      const first = sentences(summary.text || '')[0] || '';
      const done = /^(i\s+)?(implemented|added|fixed|built|created|updated|changed|made|moved|replaced|removed|switched|wired|refactored|rewrote|patched|reworked|set up|enabled|restored|converted|optimi[sz]ed|resolved)\b/i.test(first);
      const lone = group[0];
      if (done && first.length >= 12 && lone.titleSource !== 'recorded') {
        lone.summary = lone.title;
        lone.title = trimTitle(first.replace(/^i\s+/i, ''));
        lone.titleSource = 'stated';
        continue;
      }
      if (bullets.length < 2) continue;
    }
    if (bullets.length < 2) continue;
    const scored: { idea: Idea; b: number; score: number }[] = [];
    for (const idea of group) {
      const names = idea.files.filter((f) => !SCRATCH_FILE.test(f.display)).map((f) => basename(f.path).toLowerCase());
      const fns = idea.keywords.map((k) => k.split('.').pop()!.toLowerCase());
      bullets.forEach((b, bi) => {
        const lb = b.toLowerCase();
        let score = 0;
        for (const n of names) if (lb.includes(n) || (n.length > 8 && lb.includes(n.replace(/\.\w+$/, '')))) score += 3;
        for (const f of fns) if (f.length > 3 && lb.includes(f)) score += 1.5;
        if (score >= 3) scored.push({ idea, b: bi, score });
      });
    }
    scored.sort((a, b) => b.score - a.score);
    const used = new Set<number>();
    const done = new Set<string>();
    for (const x of scored) {
      if (done.has(x.idea.id) || used.has(x.b)) continue;
      const text = trimTitle(bullets[x.b]);
      if (text.length < 10) continue;
      done.add(x.idea.id);
      used.add(x.b);
      x.idea.summary = x.idea.title;
      x.idea.title = text;
      x.idea.titleSource = 'stated';
    }
  }
}

const VERB = /^(add|adding|build|building|implement|implementing|replace|replacing|fuse|fusing|write|writing|fix|fixing|make|making|rewrite|rewriting|switch|switching|move|moving|refactor|refactoring|create|creating|wire|wiring|port|porting|split|splitting|tune|tuning|remove|removing|drop|dropping|restore|restoring|use|using|change|changing|optimi[sz]e|optimi[sz]ing|reduce|reducing|cache|caching|support|supporting|handle|handling|allow|allowing|enable|enabling|convert|converting|store|storing|persist|load|loading|patch|patching|route|routing|expose|merge|merging|extract|extracting|inline|inlining|parallel\w*|vectori[sz]e|unroll|pipeline|overlap|batch|precompute|precomputing|prefetch|prefetching|stream|streaming|set up|setting up|get|getting|introduce|introducing|extend|extending|improve|improving|speed up|speeding up|eliminate|eliminating|avoid|avoiding|collapse|collapsing|share|sharing|reuse|reusing)\b/i;

function trimTitle(t: string): string {
  const text = t
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*`]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[.:;]\s*$/, '')
    .trim();
  return text.length > 120 ? text.slice(0, 117).trimEnd() + '…' : text;
}

function coverage(g: Goal, chs: Chapter[], codingIds: Set<string>): number {
  const coding = g.chapterIds.filter((id) => codingIds.has(id));
  if (!coding.length) return 0;
  return coding.filter((id) => chs.some((c) => c.id === id)).length / coding.length;
}

const WEAK = /^(re-?apply|revert|verify|run|check|test|fix (it|this|that)|try again|retry|clean ?up|rebuild|recompile|measure|benchmark|profile|confirm|wire it|do it|implement that|now|update it)\b/i;

function makeIdea(chs: Chapter[], k: number, byId: Map<string, TraceEvent>, planGoal: Map<string, Goal>, onlyForPrompt: boolean, codingIds: Set<string>): Idea {
  const id = 'i' + (k + 1);
  for (const c of chs) c.ideaId = id;
  const goalVotes = new Map<string, number>();
  for (const c of chs) if (c.goalId && planGoal.has(c.goalId)) goalVotes.set(c.goalId, (goalVotes.get(c.goalId) || 0) + 1);
  const topGoal = [...goalVotes.entries()].sort((a, b) => b[1] - a[1])[0];
  // title: the best-stated goal among its chapters — an imperative intent, early, behind a real change
  const sizeOf = (c: Chapter) => c.files.filter((f) => !SCRATCH_FILE.test(f.display)).reduce((n, f) => n + f.added + f.removed, 0);
  const scored = chs.map((c, i) => ({
    c,
    s: (c.titleSource === 'inferred' ? -2 : 1) + (VERB.test(c.title) ? 2.5 : 0) + (WEAK.test(c.title) ? -3 : 0) + Math.log10(1 + sizeOf(c)) * 0.8 - i * 0.08 + (c.title.length < 14 ? -1.5 : 0) + (c.title.length > 90 ? -0.5 : 0),
  }));
  const lead = scored.sort((a, b) => b.s - a.s)[0].c;
  let title = lead.title;
  let titleSource = lead.titleSource;
  let summary = lead.trigger || chs.find((c) => c.trigger)?.trigger;
  // the only idea serving a prompt is best named by what the person asked for
  const prompt = chs[0].promptId ? byId.get(chs[0].promptId) : undefined;
  // with nothing stated, what the person asked for is a better name than a list of files
  if (titleSource === 'inferred' && onlyForPrompt && prompt?.text && !/:\s*$/.test(prompt.text.trim().split('\n')[0])) {
    const asked = intentTitle(prompt.text.trim().split('\n')[0], 110);
    if (asked.length >= 12) {
      title = asked;
      titleSource = 'recorded';
    }
  } else if (topGoal && topGoal[1] >= chs.length * 0.75 && coverage(planGoal.get(topGoal[0])!, chs, codingIds) >= 0.6) {
    // most of the code changed under this plan step is in this idea: the agent's own plan names it best
    summary = lead.title;
    title = planGoal.get(topGoal[0])!.title;
    titleSource = 'stated';
  }
  // files: merge per path
  const fm = new Map<string, ChapterFile>();
  for (const c of chs)
    for (const f of c.files) {
      const x = fm.get(f.path) || { path: f.path, display: f.display, added: 0, removed: 0, functions: [], versions: [] };
      x.added += f.added;
      x.removed += f.removed;
      x.versions.push(...f.versions);
      for (const fn of f.functions) if (!x.functions.includes(fn)) x.functions.push(fn);
      fm.set(f.path, x);
    }
  const files = [...fm.values()].map((f) => ({ ...f, versions: [...new Set(f.versions)].sort((a, b) => a - b) })).sort((a, b) => b.added + b.removed - (a.added + a.removed));
  // keywords: functions touched most often, then distinctive words
  const fnCount = new Map<string, number>();
  for (const c of chs) for (const f of c.files) if (!SCRATCH_FILE.test(f.display)) for (const fn of f.functions) fnCount.set(fn, (fnCount.get(fn) || 0) + 1);
  const keywords = [...fnCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([fn]) => fn);
  // outcome: where it ended up — the last chapter that wasn't undone
  const alive = chs.filter((c) => c.outcome !== 'reverted');
  const last = alive[alive.length - 1];
  let outcome: Outcome = last ? last.outcome : 'reverted';
  if (outcome === 'exploration') outcome = 'unverified';
  const outcomeEventId = last?.outcomeEventId;
  return {
    id,
    index: k + 1,
    title,
    titleSource,
    summary,
    chapterIds: chs.map((c) => c.id),
    promptId: chs[0].promptId,
    goalId: topGoal?.[0],
    files,
    keywords,
    outcome,
    outcomeEventId,
    startSeq: Math.min(...chs.map((c) => c.startSeq)),
    endSeq: Math.max(...chs.map((c) => c.endSeq)),
    churn: files.reduce((n, f) => n + f.added + f.removed, 0),
  };
}

// ── which part of the request does each idea serve? (inferred by word overlap) ──
export function linkRequirements(prompts: TraceEvent[], ideas: Idea[], chapters: Chapter[], events: TraceEvent[]): Requirement[] {
  const first = prompts.find((p) => (p.text || '').length > 30);
  if (!first) return [];
  const raw = (first.text || '')
    .split(/\n+|(?<=[.!?])\s+(?=[A-Z(`"])/)
    .map((s) => s.replace(/^\s*([-*•]|\d+[.)])\s*/, '').trim())
    .filter((s) => s.length >= 24 && terms(s).length >= 3);
  const reqs: Requirement[] = raw.slice(0, 14).map((text, index) => ({ index, text, ideaIds: [] }));
  if (!reqs.length) return [];
  const byId = new Map(events.map((e) => [e.id, e]));
  const chById = new Map(chapters.map((c) => [c.id, c]));
  const docs = ideas.map((i) => {
    const chs = i.chapterIds.map((id) => chById.get(id)!).filter(Boolean);
    const words = [i.title, ...chs.flatMap((c) => [c.title, ...c.statements.map((s) => byId.get(s)?.text || '')]), ...i.files.map((f) => f.display + ' ' + f.functions.join(' '))].join(' ');
    return new Set(terms(words));
  });
  const df = new Map<string, number>();
  const rt = reqs.map((r) => new Set(terms(r.text)));
  for (const s of rt) for (const w of s) df.set(w, (df.get(w) || 0) + 1);
  ideas.forEach((idea, k) => {
    if (idea.promptId !== first.id) return;
    let best = -1;
    let bestScore = 0;
    rt.forEach((s, ri) => {
      let score = 0;
      for (const w of s) if (docs[k].has(w)) score += Math.log(1 + reqs.length / (df.get(w) || 1));
      if (score > bestScore) {
        bestScore = score;
        best = ri;
      }
    });
    if (best >= 0 && bestScore >= 2.2) {
      idea.requirement = best;
      reqs[best].ideaIds.push(idea.id);
    }
  });
  return reqs;
}
