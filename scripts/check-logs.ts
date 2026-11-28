// Parse every log in the given folders, build the flow and the evidence, and print what the UI would show: a quick
// regression check over everyone's local logs. Exits non-zero if any log throws.
//   npm run check-logs -- ~/.claude/projects/<project> ~/.codex/sessions/2026/11 [--verbose]
// With no folders it checks fixtures/example-logs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bisectHint, buildCauseReview, buildCostReview, buildDecisions, buildEfficiency, buildErrors, buildEvidence, buildInfluences, buildSession, buildStory, costByArtifact, moneySavers, sessionCost, usd } from '@atv/evidence';
import { skipReport } from '@atv/ingest';
const here = path.dirname(fileURLToPath(import.meta.url));
const book = { ...JSON.parse(fs.readFileSync(path.join(here, '../server/prices-snapshot.json'), 'utf8')), bundled: true };

const args = process.argv.slice(2);
const verbose = args.includes('--verbose');
const dirs = args.filter((a) => !a.startsWith('--'));
if (!dirs.length) dirs.push(path.join(here, '../fixtures/example-logs'));

const files: string[] = [];
for (const d of dirs) {
  const st = fs.statSync(d);
  if (st.isFile()) files.push(d);
  else for (const f of fs.readdirSync(d, { recursive: true }) as string[]) if (f.endsWith('.jsonl')) files.push(path.join(d, f));
}

let worst = 0;
let failures = 0;
const totals = { savers: 0, errors: 0, missteps: 0, stuck: 0, patterns: 0, bugsCaused: 0, abandoned: 0, leftovers: 0, usd: 0, unpricedLogs: 0, claims: 0, verified: 0, contradicted: 0, events: 0, chapters: 0, ideas: 0, edits: 0, versionsFull: 0, versionsFragment: 0, unapplied: 0, deadEnds: 0, loops: 0 };
for (const f of files) {
  const text = fs.readFileSync(f, 'utf8');
  const t0 = performance.now();
  try {
    const s = buildSession(text, { name: path.basename(f), size: text.length }, f);
    const story = buildStory(s);
    const tree = buildDecisions(s, story);
    const ev = buildEvidence(s, story, null, tree);
    totals.abandoned += tree.abandoned.length;
    totals.leftovers += tree.leftovers;
    const cost = sessionCost(s, story, book);
    const errs = buildErrors(s, story, tree);
    const why = buildInfluences(s, story, tree, errs);
    const eff = buildEfficiency(s, story, tree, errs, cost);
    // the Costs view's model: every call filed under one row, and the rows add up to the total
    const spend = buildCostReview(s, story, cost, eff);
    const filed = spend.rows.reduce((n, r) => n + r.total.cost, 0);
    if (spend.total.calls !== cost.calls.length || Math.abs(filed - cost.cost.total) > 1e-6) throw new Error(`cost rows add up to ${filed}, not ${cost.cost.total}`);
    // ... and by artifact: every token filed under one kind, the kinds adding up to the session's tokens and cost
    const art = costByArtifact(s, cost);
    if (Math.abs(art.total.tokens - cost.tokens.total) > 1e-6 * Math.max(1, cost.tokens.total) || Math.abs(art.total.cost - cost.cost.total) > 1e-6) throw new Error(`artifact rows add up to ${art.total.tokens} tokens / ${art.total.cost}, not ${cost.tokens.total} / ${cost.cost.total}`);
    // ... and the money savers: every check runs, and no saving claims more than the session cost
    const savers = moneySavers(s, cost, art, { story, review: spend, book });
    for (const x of savers.savers) if (x.saving.cost > cost.cost.total + 1e-9) throw new Error(`saver ${x.kind} claims ${x.saving.cost}, more than the session's ${cost.cost.total}`);
    totals.savers += savers.savers.length;
    // the Cause view's model, with the "test here next" hint for each problem
    const cause = buildCauseReview(s, story, errs);
    for (const p of cause.problems) bisectHint(p, new Set());
    totals.errors += errs.threads.length;
    totals.missteps += errs.missteps.length;
    totals.stuck += errs.missteps.filter((m) => m.blocking).length;
    if (process.env.DUMP_ERRORS) for (const t of errs.threads) console.log('  P', t.kind.padEnd(8), t.status.padEnd(6), t.title.slice(0, 100), '‖', (s.byId.get(t.occurrences[0].eventId)?.subtitle || s.byId.get(t.occurrences[0].eventId)?.title || '').slice(0, 110));
    if (process.env.DUMP_ERRORS) for (const m of errs.missteps) console.log('  M', m.kind.padEnd(11), m.blocking ? 'STUCK ' : 'ok    ', m.what.slice(0, 70), '|', m.message.slice(0, 60));
    totals.patterns += [...why.values()].filter((w) => w.influences.some((i) => i.kind === 'pattern')).length;
    totals.bugsCaused += eff.bugs.filter((b) => b.causedIn).length;
    totals.usd += cost.cost.total;
    if (cost.models.some((m) => m.how === 'none')) totals.unpricedLogs++;
    const ms = performance.now() - t0;
    totals.claims += ev.totals.claims;
    totals.contradicted += ev.totals.contradicted;
    totals.verified += ev.totals.verified;
    worst = Math.max(worst, ms);
    const vers = s.files.flatMap((x) => x.versions.filter((v) => v.kind !== 'baseline'));
    totals.events += s.events.length;
    totals.chapters += s.chapters.length;
    totals.ideas += s.ideas.length;
    totals.edits += vers.length;
    totals.versionsFull += vers.filter((v) => v.content != null).length;
    totals.versionsFragment += vers.filter((v) => v.content == null).length;
    totals.unapplied += s.events.filter((e) => e.flags.includes('unapplied')).length;
    totals.deadEnds += s.stats.deadEnds;
    totals.loops += s.stats.loops;
    console.log(
      `${path.basename(f).slice(0, 70).padEnd(70)} ${s.agent.padEnd(11)} ev=${String(s.events.length).padStart(5)} ch=${String(s.chapters.length).padStart(3)} ideas=${String(s.ideas.length).padStart(2)} goals=${String(s.goals.length).padStart(2)} files=${String(s.stats.filesChanged).padStart(2)} +${s.stats.added}/-${s.stats.removed} tests ${s.stats.testsPassed}✓ ${s.stats.testsFailed}✗ dead=${s.stats.deadEnds} loops=${s.stats.loops} skipped=${skipReport(s.health).total} · ${errs.threads.length} errors ${errs.missteps.length} missteps ${eff.bugs.filter((b) => b.causedIn).length} caused · ${tree.byId.size} decisions ${tree.abandoned.length} abandoned · claims ${ev.totals.verified}/${ev.totals.claims} ✓ ${ev.totals.contradicted} ✕ · ${usd(cost.cost.total)}${cost.recorded ? ` (recorded ${usd(cost.recorded.totalUSD)})` : ''}${cost.models.some((m) => m.how === 'none') ? ' unpriced:' + cost.models.filter((m) => m.how === 'none').map((m) => m.model).join(',') : ''} · ${ms.toFixed(0)}ms`,
    );
    if (verbose) {
      for (const i of s.ideas) console.log(`   💡${i.index} [${i.outcome}] ${i.title}  (${i.chapterIds.length} chapters · ${i.files.map((x) => x.display).join(', ')} · ${i.keywords.join(',')})`);
      for (const x of s.findings) console.log(`   ! ${x.kind}: ${x.title} — ${x.detail}`);
      for (const n of s.health.notes) console.log(`   ⓘ ${n}`);
      if (s.health.redactions) console.log(`   ⓘ ${s.health.redactions} home-directory paths replaced by ~`);
      if (s.health.encryptedReasoning) console.log(`   ⓘ ${s.health.encryptedReasoning} reasoning blocks empty or encrypted`);
      const sk = skipReport(s.health).text;
      if (sk) console.log(`   ⓘ ${sk}`);
      for (const d of tree.abandoned) console.log(`   ✕ ${d.title.slice(0, 70)} — ${d.abandoned!.how}, ${d.abandoned!.status}${d.abandoned!.said ? ` "${d.abandoned!.said.slice(0, 80)}"` : ''}`);
      for (const te of ev.ranked) for (const c of te.claims.filter((c) => c.status === 'contradicted')) console.log(`   ✕ R${te.task.index}: ${c.text.slice(0, 100)} — ${c.why}`);
    }
  } catch (e) {
    failures++;
    console.log(`${path.basename(f)} FAILED: ${(e as Error).stack}`);
  }
}
console.log('\n', files.length, 'logs;', failures, 'failures; slowest', worst.toFixed(0), 'ms;', JSON.stringify(totals));
process.exit(failures ? 1 : 0);
