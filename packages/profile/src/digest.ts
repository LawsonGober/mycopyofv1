// The context sent to Claude to classify a session: a compact, redacted digest, never the raw log.
//
// It is built from an ATIF trajectory (so any agent Harbor can export is classifiable) plus the Derived facts. What
// goes in, and why:
//  - every request the developer typed, in full up to a cap: intent lives in the requests;
//  - the agent's last reply to each request: what it says it did;
//  - the latest plan or to-do list: what it set out to do;
//  - the files it changed, with kind and line counts: where the work landed (feature vs. tests vs. config);
//  - the first line of each distinct error: what it was fighting;
//  - the Derived facts (test runs, failures, git, installs): context, labelled as computed, not for the model to redo;
//  - a condensed timeline of steps (one line each, runs of reading folded): the shape of the work.
// What stays out: file contents, diffs, tool output beyond error first lines, and reasoning blocks. Home folders are
// already ~ (ingest redacts them); obvious secrets are scrubbed again here.
import type { AtifStep, AtifTrajectory, SessionFacts } from '@atv/model';
import { fileKind } from './facts.ts';

export const DIGEST_VERSION = 3; // 3: agent step ids for step labels; larger budget

export interface DigestFile {
  path: string;
  kind: string;
  added?: number;
  removed?: number;
  created?: boolean;
  deleted?: boolean;
  edits?: number;
}

export interface DigestRequest {
  index: number; // 1-based; 0 is work done before the first recorded request
  firstStep: number | null; // ATIF step ids
  lastStep: number | null;
  text: string;
  reply: string | null;
  changed: string[];
  tests: { passed: number; failed: number };
  failures: number;
}

export interface ProfileDigest {
  version: number;
  agent: { name: string; model?: string };
  facts: SessionFacts;
  requests: DigestRequest[];
  plan: string[];
  files: DigestFile[];
  errors: string[];
  timeline: string[];
  /** The ATIF step id of every agent step: what Claude labels, and what the answer check holds it to. Not rendered. */
  agentSteps: number[];
  /** What was cut to fit the budget, so the prompt (and the developer) can see it. */
  omitted: { timelineLines: number; files: number; requestChars: number };
}

export interface DigestOptions {
  maxChars?: number; // budget for the rendered digest (default 40,000 ≈ 11K tokens, so most sessions keep every step)
  files?: DigestFile[]; // per-file line counts, when the caller has them (a Session does; a bare ATIF file may not)
}

const CHANGE_OPS = new Set(['create', 'edit', 'delete', 'move']);
const OMITTED = /^… (\d+) lines omitted …$/;

export function buildDigest(t: AtifTrajectory, facts: SessionFacts, opts: DigestOptions = {}): ProfileDigest {
  const budget = opts.maxChars ?? 40000;
  const steps = t.steps;
  const users = steps.filter((s) => s.source === 'user');

  // Work before the first recorded request (some logs don't record the opening prompt) is its own entry, index 0.
  const firstUser = users[0]?.step_id ?? Infinity;
  const opening = steps.some((s) => s.source === 'agent' && s.step_id < firstUser);
  const segments: { index: number; from: number; to: number; message: string }[] = [
    ...(opening ? [{ index: 0, from: 0, to: firstUser, message: '(No request was recorded before this work. The requests after it, the plan and the files may say what it was for.)' }] : []),
    ...users.map((u, i) => ({ index: i + 1, from: u.step_id, to: users[i + 1]?.step_id ?? Infinity, message: text(u.message) })),
  ];

  const requests: DigestRequest[] = segments.map(({ index, from, to, message }) => {
    const seg = steps.filter((s) => s.step_id > from && s.step_id < to && s.source === 'agent');
    const changed = new Set<string>();
    let passed = 0,
      failed = 0,
      failures = 0;
    for (const s of seg) {
      for (const c of s.tool_calls || []) for (const f of files(c.extra)) if (CHANGE_OPS.has(f.op)) changed.add(f.path);
      for (const r of s.observation?.results || []) {
        const x = r.extra || {};
        if (x.test_result === 'pass') passed++;
        if (x.test_result === 'fail') failed++;
        if (x.status === 'error') failures++;
      }
    }
    const reply = [...seg].reverse().find((s) => text(s.message).trim());
    return {
      index,
      firstStep: seg[0]?.step_id ?? null,
      lastStep: seg[seg.length - 1]?.step_id ?? null,
      text: scrub(message),
      reply: reply ? scrub(text(reply.message)) : null,
      changed: [...changed].slice(0, 12).map(scrub),
      tests: { passed, failed },
      failures,
    };
  });

  const allFiles = (opts.files ?? filesFromTrajectory(t)).map((f) => ({ ...f, path: scrub(f.path), kind: f.kind || fileKind(f.path) }));
  allFiles.sort((a, b) => (b.added ?? 0) + (b.removed ?? 0) - ((a.added ?? 0) + (a.removed ?? 0)) || (b.edits ?? 0) - (a.edits ?? 0));

  const d: ProfileDigest = {
    version: DIGEST_VERSION,
    agent: { name: t.agent.name, ...(t.agent.model_name ? { model: t.agent.model_name } : {}) },
    facts,
    requests,
    plan: latestPlan(steps),
    files: allFiles.slice(0, 40),
    errors: errorLines(steps),
    timeline: timeline(steps),
    agentSteps: steps.filter((s) => s.source === 'agent').map((s) => s.step_id),
    omitted: { timelineLines: 0, files: Math.max(0, allFiles.length - 40), requestChars: 0 },
  };
  fit(d, budget);
  return d;
}

/**
 * Shrink until the rendered digest fits, cutting what matters least for labelling first: long messages and replies
 * (pasted logs, mostly; the ask is nearly always in the first few hundred characters), then the middle of the
 * timeline (every line there is a step to label), then messages in the middle of very long sessions, then the file
 * list. Every cut is counted in `omitted`.
 */
function fit(d: ProfileDigest, budget: number) {
  const size = () => renderDigest(d).length;
  if (size() <= budget) return;
  for (const cap of [1500, 900, 500, 300]) {
    for (const r of d.requests) {
      if (r.text.length > cap) {
        d.omitted.requestChars += r.text.length - cap;
        r.text = clip(r.text, cap);
      }
      if (r.reply && r.reply.length > cap / 2) r.reply = clip(r.reply, Math.floor(cap / 2));
    }
    if (size() <= budget) return;
  }
  for (const keep of [80, 60, 40, 20]) {
    while (size() > budget && d.timeline.length > keep) {
      const cut = Math.max(5, Math.min(d.timeline.length - keep, Math.ceil((d.timeline.length - keep) / 2)));
      const mid = Math.floor((d.timeline.length - cut) / 2);
      const removed = d.timeline.splice(mid, cut);
      // an earlier "… N lines omitted …" marker inside the cut carries its count into the new one
      const lines = removed.reduce((n, l) => n + (OMITTED.test(l) ? Number(l.match(OMITTED)![1]) : 1), 0);
      d.timeline.splice(mid, 0, `… ${lines} lines omitted …`);
      d.omitted.timelineLines += removed.filter((l) => !OMITTED.test(l)).length;
    }
    if (size() <= budget) return;
  }
  // Very many messages: keep the first three and the last three.
  while (size() > budget && d.requests.length > 6) {
    const r = d.requests.splice(3, 1)[0];
    d.omitted.requestChars += r.text.length;
  }
  while (size() > budget && d.files.length > 10) {
    d.files.pop();
    d.omitted.files++;
  }
  while (size() > budget && d.errors.length > 2) d.errors.pop();
}

export function renderDigest(d: ProfileDigest): string {
  const f = d.facts;
  const kinds = Object.entries(f.fileKinds)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k} ${n}`)
    .join(', ');
  const L: string[] = [];
  L.push('<session_digest>');
  L.push(`Agent: ${d.agent.name}${d.agent.model ? ` (${d.agent.model})` : ''}. ${f.steps} steps${f.activeMs ? ` over ${Math.round(f.activeMs / 60000)} active minutes` : ''}.`);
  L.push('');
  L.push('## Facts computed from the log (Derived; treat as true)');
  L.push(`- messages: ${f.requests}${f.answerOnlyRequests ? ` (${f.answerOnlyRequests} answered without any steps)` : ''}`);
  L.push(`- files changed: ${f.filesChanged} (created ${f.filesCreated}, deleted ${f.filesDeleted}), +${f.linesAdded} −${f.linesRemoved}${kinds ? `; by kind: ${kinds}` : ''}`);
  L.push(`- tests: ${f.testRuns} runs, ${f.testRunsFailed} failed; last run ${f.lastTest ?? 'none'}; ${f.testFileEdits} test-file edits (${f.weakeningTestEdits} weaken a test); ${f.editsAfterLastTest} edits after the last run`);
  L.push(`- failures: ${f.failedSteps} failed tool calls, ${f.failedChecks} failed checks; ${f.reversions} reversions; ${f.loops} fix loops; ${f.deadEnds} dead ends`);
  L.push(`- git: ${f.commits} commits, ${f.pushes} pushes, ${f.pullRequests} pull requests; ${f.installs} installs; ${f.delegations} delegations to subagents`);
  L.push('');
  L.push('## Messages the developer typed (their own words)');
  for (const r of d.requests) {
    const meta = [r.firstStep ? `steps s${r.firstStep}–s${r.lastStep}` : 'no steps', r.changed.length ? `changed ${r.changed.map(base).join(', ')}` : 'changed nothing', r.tests.passed || r.tests.failed ? `tests ${r.tests.passed} passed, ${r.tests.failed} failed` : '', r.failures ? `${r.failures} failed calls` : ''].filter(Boolean);
    L.push(r.index === 0 ? `### Message 0: work before the first recorded message (${meta.join('; ')})` : `### Message ${r.index} (${meta.join('; ')})`);
    L.push('<request>');
    L.push(r.text);
    L.push('</request>');
    if (r.reply) {
      L.push('<agent_last_reply>');
      L.push(r.reply);
      L.push('</agent_last_reply>');
    }
  }
  if (d.omitted.requestChars) L.push(`(${d.omitted.requestChars} characters of message text were cut to fit.)`);
  if (d.plan.length) {
    L.push('');
    L.push('## The agent’s latest plan');
    for (const p of d.plan) L.push(`- ${p}`);
  }
  if (d.files.length) {
    L.push('');
    L.push('## Files changed (kind, lines)');
    for (const x of d.files) L.push(`- ${x.path} [${x.kind}]${x.added != null ? ` +${x.added} −${x.removed ?? 0}` : ''}${x.created ? ' created' : ''}${x.deleted ? ' deleted' : ''}`);
    if (d.omitted.files) L.push(`- … and ${d.omitted.files} more`);
  }
  if (d.errors.length) {
    L.push('');
    L.push('## Errors seen (first line of each distinct one)');
    for (const e of d.errors) L.push(`- ${e}`);
  }
  L.push('');
  const ag = d.agentSteps;
  L.push(`## Timeline (condensed; sN is the step number. ${ag.length} agent steps to label, s${ag[0] ?? 0}–s${ag[ag.length - 1] ?? 0}; your messages and system steps need no label)`);
  L.push(...d.timeline);
  L.push('</session_digest>');
  return L.join('\n');
}

// ── pieces ──────────────────────────────────────────────────────────

function timeline(steps: AtifStep[]): string[] {
  const out: string[] = [];
  let run: { from: number; to: number; titles: string[] } | null = null;
  const flush = () => {
    if (!run) return;
    const r = run;
    out.push(r.titles.length === 1 ? `s${r.from} explore: ${r.titles[0]}` : `s${r.from}–s${r.to} explore ×${r.titles.length}: ${r.titles.slice(0, 3).join('; ')}${r.titles.length > 3 ? '; …' : ''}`);
    run = null;
  };
  for (const s of steps) {
    if (s.source === 'user') {
      flush();
      out.push(`s${s.step_id} developer: ${clip(scrub(oneLine(text(s.message))), 120)}`);
      continue;
    }
    if (s.source === 'system') {
      flush();
      out.push(`s${s.step_id} system: ${clip(scrub(oneLine(text(s.message))), 100)}`);
      continue;
    }
    const said = oneLine(text(s.message));
    if (said) {
      flush();
      out.push(`s${s.step_id} agent: ${clip(firstSentence(scrub(said)), 140)}`);
    }
    for (const c of s.tool_calls || []) {
      const x = c.extra || {};
      const cat = String(x.category || 'run');
      const title = clip(scrub(oneLine(String(x.title || c.function_name))), 100);
      const res = s.observation?.results.find((r) => r.source_call_id === c.tool_call_id)?.extra || {};
      const mark = res.test_result === 'fail' ? ' ✕ failed' : res.test_result === 'pass' ? ' ✓ passed' : res.status === 'error' ? ' ✕ error' : '';
      if (cat === 'explore' && !mark) {
        if (run && run.to >= s.step_id - 1) {
          run.to = s.step_id;
          run.titles.push(title);
        } else {
          flush();
          run = { from: s.step_id, to: s.step_id, titles: [title] };
        }
        continue;
      }
      flush();
      out.push(`s${s.step_id} ${cat}: ${title}${mark}`);
    }
  }
  flush();
  return out;
}

function latestPlan(steps: AtifStep[]): string[] {
  for (let i = steps.length - 1; i >= 0; i--) {
    for (const c of steps[i].tool_calls || []) {
      if (c.extra?.category !== 'plan') continue;
      const a = c.arguments as Record<string, unknown>;
      const items = (Array.isArray(a.todos) ? a.todos : Array.isArray(a.plan) ? a.plan : []) as Record<string, unknown>[];
      const lines = items.map((it) => `${it.status ?? 'pending'}: ${scrub(String(it.content ?? it.step ?? it.text ?? ''))}`).filter((l) => l.length > 10);
      if (lines.length) return lines.slice(0, 12).map((l) => clip(l, 160));
    }
  }
  return [];
}

const NOISE = /^(chunk id|wall time|process exited|original token count|output:|exit code|\s*$|[-=_*]{3,})/i;
function errorLines(steps: AtifStep[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of steps)
    for (const r of s.observation?.results || []) {
      const x = r.extra || {};
      if (x.status !== 'error' && x.test_result !== 'fail') continue;
      const line = text(r.content ?? '')
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l && !NOISE.test(l));
      if (!line) continue;
      const key = line.replace(/\d+/g, '#').slice(0, 80);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clip(scrub(line), 160));
      if (out.length >= 6) return out;
    }
  return out;
}

function filesFromTrajectory(t: AtifTrajectory): DigestFile[] {
  const by = new Map<string, DigestFile>();
  for (const s of t.steps)
    for (const c of s.tool_calls || [])
      for (const f of files(c.extra)) {
        if (!CHANGE_OPS.has(f.op)) continue;
        const d = by.get(f.path) || { path: f.path, kind: fileKind(f.path), edits: 0 };
        d.edits = (d.edits ?? 0) + 1;
        if (f.op === 'create') d.created = true;
        if (f.op === 'delete') d.deleted = true;
        by.set(f.path, d);
      }
  return [...by.values()];
}

function files(extra: Record<string, unknown> | undefined): { path: string; op: string }[] {
  const f = extra?.files;
  return Array.isArray(f) ? (f as { path: string; op: string }[]).filter((x) => x && typeof x.path === 'string') : [];
}

const SECRETS = [/\bsk-(?:ant-|proj-|live-)?[A-Za-z0-9_-]{20,}/g, /\bgh[pousr]_[A-Za-z0-9]{30,}/g, /\bAKIA[0-9A-Z]{16}\b/g, /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, /\bAIza[0-9A-Za-z_-]{35}/g, /\bhf_[A-Za-z0-9]{30,}/g, /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, /\b(password|passwd|secret|api[_-]?key|token)(\s*[=:]\s*)["']?[^\s"']{8,}/gi];
const EMAIL = /\b[\w.+-]+@[\w-]+(\.[\w-]+)*\.[A-Za-z]{2,}\b/g;
// a pasted shell prompt: "me@my-laptop %", "root@server:/var/www#" (not "ws@8.20.0", whose host starts with a digit)
const SHELL_PROMPT = /\b[a-z_][\w.-]*@[A-Za-z][\w.-]*(?=[:\s%$#~]|$)/g;

/**
 * Remove what shouldn't leave the machine: obvious secrets, email addresses, and user@host from pasted shell
 * prompts. Home folders are already ~ (ingest redacts them before parsing).
 */
export function scrub(s: string): string {
  let t = s;
  for (const re of SECRETS) t = t.replace(re, (_m, k, sep) => (typeof k === 'string' && typeof sep === 'string' ? `${k}${sep}[redacted]` : '[redacted]'));
  return t.replace(EMAIL, '[email]').replace(SHELL_PROMPT, '[user]@[host]');
}

const text = (m: AtifStep['message'] | unknown): string => (typeof m === 'string' ? m : Array.isArray(m) ? m.map((p) => (p && typeof p === 'object' && 'text' in p ? String((p as { text?: string }).text ?? '') : '')).join('\n') : '');
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const base = (p: string) => p.split('/').pop() || p;
const firstSentence = (s: string) => (s.match(/^(.{20,}?[.!?])(\s|$)/)?.[1] ?? s);
export function clip(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}
