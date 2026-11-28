> **Note (this copy):** imported from release `v0.1.0-build.20261123.1`. The release's `.env` (API key) and `fixtures/example-logs/` session logs were left out of this repo; `web/dist` is git-ignored and rebuilt by `npm start`. Add your own key via `.env.example`.

# Agent Trace Viz: the MVP

A local web app that reads an AI coding agent's session log (Claude Code or Codex) and shows what the agent did for
each kind of software engineering work in it, with evidence from the log. This is the product; the prototypes under
`../experiments/` are frozen code, and the main source of its visualization designs. It was built to
[`../docs/MVP_PLAN.md`](../docs/MVP_PLAN.md).

**Where it is heading** (the root `CLAUDE.md` has the full statement). The app is being reorganized around SWE
tasks: classify the session's work into tasks, then drill down from a task to visualizations built for it, to the
agent's actions, to the actual edits, tool calls and stated reasoning. Three things this README still describes
are on the way out as the organizing frame:

- **Question-titled tabs.** The task is the entry point; a view is named for what it shows within a task.
- **The Evidence Card as the shared unit of every view.** It made the views rigid and text-heavy. A view may still
  use one where it is the best form for a detail.
- **"Ideas"** (inferred clusters of what the agent was trying to do). Work is grouped by SWE task and request.

The first tasks to get purpose-built visualizations are debug, feature and test. The Overview introduces the
trace (the whole-session timeline, coloured by task), and Costs (universal) stays a cross-task view. The task classifier is to become always on, which means the
app will need an Anthropic API key; today it is still off by default, as described below.

The sections below describe the code as it is today.

Everything runs on your machine. No GPU, API key or outside service. Logs are read in place, and by default the app
makes no network calls at all. One feature can use Claude, and only when you turn it on: labelling the kind of SWE work
in a session, so the views that fit it are suggested (see [The LLM pass](#the-llm-pass-claude)).

## Run it

Needs Node 23.6 or newer (TypeScript runs natively, without a build step, in the packages, scripts and tests).

```sh
cd app
npm install
npm run dev          # http://127.0.0.1:4325 with the API mounted as Vite middleware
npm start            # build, then serve web/dist from server/start.mjs and open a browser
```

It lists sessions from `~/.claude/projects`, `~/.codex/sessions` and `fixtures/example-logs`. Add folders with
`ATV_LOGS=/path/a:/path/b` (`;` on Windows). You can also open a `.jsonl` file or drop one on the start screen.

| Command | What it does |
|---|---|
| `npm test` | Unit and golden tests (`node --test`): ingest, evidence, server, routing |
| `npm run test:a11y` | Builds, then runs axe (WCAG 2.1 AA) over every view in light and dark mode at two widths, plus keyboard checks. Needs Chrome or Chromium; set `CHROME_PATH` if it isn't found |
| `npm run typecheck` | `tsc` over every package (strict) |
| `npm run check-logs -- <folders…> [--verbose]` | Parse every log in the folders and print what the views would show: a regression check over your own logs |
| `npm run new-view -- <id> "<Question?>"` | Scaffold a new view (see [Adding a view](#adding-a-view)) |
| `npm run update-golden` | Rewrite `fixtures/golden/` after an intended change. Review the diff |

## Releases

`.github/workflows/release.yml` runs the typecheck, tests and accessibility check, builds the app and publishes a GitHub
Release with `agent-trace-viz-<tag>.zip` and `.tar.gz`. It runs:

- **Manually**: Actions → Release → Run workflow. Give a version (`v0.2.0`) or leave it empty for
  `v<package version>-build.<date>.<run>`.
- **Weekly**, Friday 11:59 PM Eastern, as `v<package version>-weekly.<date>`. Skipped if nothing changed since the
  last release.
- **On a tag**: bump `version` in `package.json`, then `git tag v0.2.0 && git push origin v0.2.0`.

The repo secret `ANTHROPIC_API_KEY` (Settings → Secrets and variables → Actions) is written into the archive's `.env`
with `ATV_CLAUDE=1`, so task labelling works with no setup. **Anyone holding a release archive holds that key**: give it
a spend limit, and rotating it turns labelling off in older archives. Build an archive locally with
`npm run build && scripts/package-release.sh <version>` (writes to `../release/`; set `ANTHROPIC_API_KEY` to include one).

A recipient needs only Node 23.6+: unpack, then `./run.sh` (macOS, Linux) or `run.cmd` (Windows). The first start runs
`npm ci --omit=dev`; the app then opens at http://127.0.0.1:4325.

## Layout

```
app/
  packages/
    model/      canonical types and the shared vocabulary (certainty, claim and outcome labels)
    ingest/     vendor adapters (claude-code/, codex/) → model; format detection, redaction, skip report
    evidence/   pure functions over the model: file versions, chapters, ideas, findings, claims, suspects, cost, box score
    profile/    the LLM pass's pure half: session facts, the digest sent to Claude, the prompt and schema, the answer
                check, and the task tags it becomes
  server/       Node, localhost only: log library, projects, project files, prices, the opt-in Claude call
  web/          React 19 + Vite: shell, start screen, step drawer, views (one folder each, found automatically)
  fixtures/     example logs (home directories redacted) and golden outputs
  scripts/      check-logs, new-view
```

Dependencies only flow down: `web → profile → evidence → ingest → model`. **Only `ingest` reads vendor formats**; `evidence`
and `web` see the canonical model and nothing else. `model`, `ingest` and `evidence` are platform-neutral, so a
browser, Electron or VS Code client can reuse them.

The model follows the blueprint's OpenTelemetry GenAI spans (`experiments/prototypes/mvps/docs/BLUEPRINT.md` §3):
every step (`TraceEvent`) carries `agentId` / `parentAgentId`, a kind (`category`), pre/post content hashes for the
files it changed (`hashes`), and `raw: { file, line, resultLine }` pointing back to the record it came from.

## The views

Each tab is titled for what it shows (Changes, Tests, Issues, Costs); its pain point and SE task stay in its
`view.ts` for the team and aren't shown. Keys `1`–`n` switch between the tabs listed. Which tabs a session lists is decided per session (see
[Dynamic Views](#dynamic-views)); a view with nothing to show for a session is folded away. Counts and status strips are kept only where they
serve the view's task (the issue tracker, the severity filter); the session stats bar (`boxScore` in
`@atv/evidence`) is shown only on the Overview, folded under "About this log". The last column is the SWE task
tags that suggest each view today; views are being regrouped under those tasks.

| Key | Tab | Pain point | Owner | SWE tasks |
|---|---|---|---|---|
| 1 | Changes | Not knowing which changes need human review | Donovan | feature, refactor, migration, ui, security, performance |
| 2 | Tests | An agent "fixing" tests by weakening them | Rahul | test; debug when test files were edited |
| 3 | Issues | A fix that hides the symptom | Lawson | debug |
| 4 | Costs | Not knowing what the work cost or bought | Diego | Any session with token usage (not yet tied to a task) |
| 5 | Knowledge | Not knowing what the agent is told and remembers about the project, or whether it still holds | Broc | Cross-task: any session with a project folder or loaded instructions |
| 6 | Memory edits | Not knowing what the agent wrote into its memory and instruction files | Broc | docs, when the agent changed one of them |

**The timeline** (`web/src/timeline/`) is the head of the Overview and of every task page; it replaced the Story view
and the step ribbon. It shows what changed as a chain of marks rather than words. File changes,
test runs and git steps are shown in order, grouped into runs of one request and one SWE task, each group tinted with its
task's colour beside the task's icon (`taskChain.ts`; each mark takes the task most of its steps carry, Inferred); reads
and searches are left out. On a task page only that task's marks stay, with ⋯ where other work came in between, and the
detail starts at the lowest level that shows any of them. Two layouts share
one model: the **Icon chain**, and **Tracks**, which puts the marks on lanes (Tried, Code, Tests, Git) joined by one line,
with a "Tried" mark for each attempt and how it ended. The **Detail** control (or + and −) has four levels:

| Level | Adds |
|---|---|
| 1 Changes | file changes (edits in a row to the same file are one mark), test runs, commits, pushes, pull requests |
| 2 Every edit | each edit on its own, edits that didn't apply, builds and other git changes |
| 3 Commands | commands, plan updates and sub-agents |
| 4 Everything | reads and searches |

Picking a mark pulls the **step panel** out from the right (`ChainPanel.tsx`): what the agent said before it, the
request it served, the attempt it was part of, the test run that checked it, the marks on either side, and the diff or
test output; ← → move between marks, Esc closes, and "Open the full step" opens the step drawer on top. On the Overview, **Worth
checking** (`Notes.tsx`) names the last run failing, weakened tests, changes no test run came after, and undone work; hovering one
lights up its marks, and picking it opens the page that answers it. The session stats bar and the log notes are folded
under "About this log" at the bottom of the Overview; this is the only place the stats bar is shown. The model is `changeChain`
(`packages/evidence/src/chain.ts`), grouped by `requestLanes` (`lanes.ts`): with Claude on, the groups are the requests
Claude split your messages into (Inferred); with it off, one per message you typed. Changes, runs and git are Recorded;
undone, weakened and untested are Derived. "Ideas" are no longer shown anywhere: a group of code changes is named by its
kind of work from Claude's labels on the steps that made it, or a guess from its files and wording with Claude off
(`useChangeKinds`, `views/shared/work.tsx`).

**Looking at a period.** A very large session can be narrowed to a period, and every other page then reads just that period:
the log is read again and only those steps are analyzed (`scopeLog` in `@atv/evidence`, `loadPeriod` in
`web/src/lib/load.ts`), so every page and the sidebar's suggestions describe the period. No page has a control to pick a period since
the clock and the outline were replaced by the chain; the loader and the banner that clears a period still work. Inside a period, steps are numbered
from its start; the banner and the step drawer give the step's number in the whole session too. Claude's labels carry
over (nothing new is sent), and the harness's recorded cost is left out because it covers the whole session.

**Changes** is built (`web/src/views/merge/`). Review first: the main column is *What to review*, every risk grouped by severity, with no summary strip above it. A kind of risk raised by several requests is one dropdown, with each request's instance under it. Claims the log disproves or can't confirm are risks here, with their count; the claims it backs fold under their request in *What the agent worked on*, where the cards are grouped by request. Each risk zooms in: its wording and where it lands ("In 31 files: …"), then *Where*, one row per file, claim or step with why that one is on the list and the steps behind it, then the shared `<EvidenceCard>` (`web/src/components/`) for its request. Severity is a band of the fixed signal weights (80+ / 60+ / 35+ / below). Besides the Evidence signals, the review adds two everyday risks: files that reach past the code (dependency manifests, CI, deploy config, secrets, migrations, auth code) and files with 300+ lines changed. It also adds the test risks only the run-by-run results show (`buildTestMap`): the summary says tests pass after some were weakened (90), tests that passed only after their own test changed (75), a later run with fewer tests or more skips (70), a mock over the code under test (65), and changed code no test checks (60). Each is one item per request, with a row per test or file; the other test risks are already Evidence signals (check failed, tests weakened, unread edit, no check after the change). Beside the queue: *Where the risk is*, the codebase as a squarified treemap tinted by each file's worst severity (written on the box; a Change toggle shows the kind of change and the idea's outcome instead, and a List view has the same facts), and *Work by SWE task*, the agent's ideas grouped by the SWE task they served (feature, debug, test, refactor…; from their files and the request's words, Inferred, overridden by the LLM pass's task tags when present), each with the request it answered. Clicking a file opens the **file drawer** (`?file=` in the URL): every version, its diff, what the agent said before it, the idea it served and the next check. Its model is `buildMergeReview`, `severityOf`, `sweTaskOf` and `layoutTreemap` in `@atv/evidence`. When the project folder is on this machine, the server's import scan fills in "files that import it"; otherwise that row says Unknown.

**Tests** is built (`web/src/views/tests/`). It opens on a **run timeline**: one column per test run, in order. Above each run are the edits made since the run before (a pencil and a count for code; one glyph per test edit, red when it weakens a test); the run is a ✓ or ✕ dot that opens its step; under it, a pass / fail / skip bar on one scale for every run, so a shrinking suite shows; and under that, only the tests that moved in that run: started failing, now passing (with a warning mark when it passed right after its own test changed), new, skipped, or missing from a later run of the same command. Tests that failed or passed again unchanged are counted in the bar, not listed; the Detailed view lists them too. Edits after the last run get a column of their own, since nothing checked them. Picking a test shows how it ended, the run where it turned and what changed just before. There is no list of test edits: an edit opens where it is clicked (a run's edit glyphs, the picked test, a file's panel) to its changed lines, what the agent said, whether it read the file first, the next run and the tests that passed right after it; runs that printed only totals mark per-test detail Unknown. There is no verdict bar or count tiles; Summary | Detailed sits beside the page title. Its model is `buildTestReview` (`packages/evidence/src/testreview.ts`), the runner-output parser `parseTestOutput` (pytest -v, jest, vitest, node --test, go test -v, cargo, mocha, unittest; `testruns.ts`) and the test-edit classifier `classifyTestChange` (`testedits.ts`: skip added, assertion removed or loosened, expected value changed, mock added, test deleted, new test, assertion added). The Merge view's "tests weaker" signal reads the same classifier. A changed expectation alone reads "Look closer"; it reads "Weaker" when the test passed right after it. Deleting a test file the agent created in the same session is not a weakening. `fixtures/synthetic/tests-weakened.jsonl` (from `tracescope-views`) exercises every row label; it is listed on the start screen as "Synthetic fixtures". Below the runs, **Files** lays the session's files out by how they import each other (`importGraph`, `importgraph.ts`): test files on the left, then code by import depth, ending with code that imports nothing in the map, with a line from each file to what it imports (for a test, to the code it checks: imports, mock targets, names, and the server's scan when the project folder is on this machine). Each file's left edge says what the session did to it (added, changed, deleted, only read); glyphs say how its tests ended (pass, fail, no test), a ⚠ marks a weakened test, a clock marks code changed after the last run, and a count says how many files import it. Picking a file lights its lines, opens its tests and edits under it, and narrows the runs to those tests. The summary keeps changed files, tests that ran or changed, and anything one import away from a change; Detailed keeps every file. Imports are Derived from what the log shows of each file. Test risks are not listed on this page: they are in the Changes risk queue (see below). Its model is `buildTestMap` (`testmap.ts`). The view opens in **Summary**, which hides tests that passed again unchanged, files far from any change and edits that touched no check; **Detailed** shows everything. Neither has count tiles or per-kind edit counts.

**Issues** is built (`web/src/views/cause/`). It narrows down from the error, not from the agent's ideas, so it works however many ideas the agent had. On the left, every problem `buildErrors` traces (a check that failed, the project's code crashing when run, a bug you reported), least settled first. For the picked one: its answer (Symptom / Look closer / Likely / Not fixed / Went away / Unproven / No code fix / By your word) and the signals behind it, each with a Supports / Caution / Against word; the suspects (every change since the last good point, ranked with weighted reason chips), which you can rule out (kept per session in this browser); the Evidence Card for the picked suspect or for the fix; the proof chain (failing before → earlier changes that didn't fix it → the fix → passing after → what you said next); and at most three of the agent's theories in its own words, the rest folded. The agent's own missteps fold away at the bottom. Its model is `buildCauseReview` (`packages/evidence/src/cause.ts`). The fix signals are deterministic: the fix changed only tests, weakened a test (the Tests view's classifier), added code that silences errors (empty catch, `@ts-ignore`, `|| true`…), hit or missed the top suspects and the files the error names. Theories are grouped from hedged cause phrasing, with no model. A fix that only changed the test reads "Look closer"; one that weakened it reads "Symptom". Keys: `j` / `k` move through suspects, `x` rules one out.

**Costs** is built (`web/src/views/costs/`). It leads with what the money bought, not a generic dashboard. The verdict (Mostly checked / Mostly unchecked / Much undone / Failing work / No code / Mixed) and one bar split spend by outcome: ideas a check passed, ideas nothing checked, ideas whose check failed, work it undid, and answers or looking around that changed no code; what the log can't show about the money is always listed. Below, every idea and every request that changed no code, most expensive first, each with its outcome; the bar splits the idea's own steps (Derived) from the looking around just before or after it in the same request, which is filed under it but marked Inferred. A row opens to its split, the request it served and its costliest steps. A running-cost chart has a strip beneath it showing which row each call went to (opening a row lights its calls), with every call as a table for the keyboard. On the right: where the effort went (new work / fixing bugs / answering / abandoned, from backtrack), what each bug cost to fix and which request likely caused it, tokens against cost by kind, the harness's own recorded cost beside our estimate, plan limits and the prices used. Its model is `buildCostReview` (`packages/evidence/src/costs.ts`) over `sessionCost` and `buildEfficiency`; every call is filed under exactly one row, so the rows add up to the total (check-logs asserts it). With no price list, rows rank by tokens. Keys: `j` / `k` move through the rows.

Below the rows, **What each kind of artifact cost** shares out every call's tokens by what caused them: what the agent wrote (its words, tool calls, code and hidden reasoning), what came in (your prompts, file reads, command and test output, searches, images, subagent reports, other tool results), and all of it read again on each later call until a compaction, from cache or sent again in full when the cache had expired. Within a call, tokens are shared by each artifact's size (about 4 characters per token; images by pixel size), and what the counted artifacts don't explain is the harness's own context (system prompt, tool definitions, project files, reminders). Reasoning is Recorded when the log counts it (Codex, and newer Claude Code); otherwise it is the output left after the visible blocks, labelled Derived. Each kind is one row with its cost, share and a bar split into written / came in / read again, then the costliest single artifacts, each opening its step. Its model is `costByArtifact` (`packages/evidence/src/artifacts.ts`); every token lands in one kind, so the kinds add up to the session's tokens and cost (check-logs asserts it).

At the top of the view, **Money savers** lists where the session spent money it didn't need to, biggest saving first. Eight checks, all computed in code: the cache expiring during your pause or a long-running step (using each call's recorded cache lifetime, 5 minutes or 1 hour), a request on other files that still re-read the earlier conversation (Inferred: that it was unrelated is a reading), large tool results kept in context, the same failing command failing the same way again with no edit, install, build or git command in between (checks on a command still running don't count), an unchanged file read again by the same agent (images compared by bytes), work later undone, a run of read-only calls on a model with a cheaper sibling (repriced at its list price; Inferred, since it assumes the cheaper model reads as well), and a context over 80% full. Each finding names its steps, an estimated saving with how it was worked out, a certainty label and one suggestion; no saving exceeds the session's cost, and because they can overlap they are never added up. Checks that found nothing, or couldn't run, are listed. Its model is `moneySavers` (`packages/evidence/src/savers.ts`). `fixtures/synthetic/money-savers.jsonl` trips six of the checks once each; it is written by `packages/evidence/test/money-savers-log.ts` (`UPDATE_FIXTURES=1 node --test packages/evidence/test/savers.test.ts`).

**Knowledge** and **Memory edits** read the files that tell an agent about a project (CLAUDE.md, CLAUDE.local.md, AGENTS.md) and the ones it keeps about it (Claude Code's memory folder, `<config dir>/projects/<slug>/memory/`, with its `MEMORY.md` index). Where those live and how a memory file is laid out is read in `packages/ingest/src/knowledge.ts`; the analysis is `packages/evidence/src/knowledge.ts`. What the harness loaded at the start is Recorded from Claude Code's `instructions` attachment (newer versions) and Codex's AGENTS.md turn; an older log that doesn't record it says Unknown. Memory files keep a file history even though they live under `~/.claude` (`KEEP` in `files.ts`), so their changes also show on Changes and the timeline.

**Knowledge** (cross-task, `web/src/views/knowledge/`) opens on *Context at start*: one bar, a segment per file loaded, width by size (about four characters a token). Below, *History* is a grid of the project's knowledge files × its sessions (only sessions that loaded or touched one get a column, oldest first; the open one is "This"): + created, ✎ changed, × deleted, ● loaded at start, ○ read, and a ? over a session whose log doesn't record what it loaded. Sessions sit under a band per day, each named at an angle above its column by Claude's one-sentence summary of it (the classifier's `goal`, in italics and labelled Inferred in the key), else its title, else your first request without its greeting, with its time trailing. The server finds a session's summary by building its classifier digest exactly as the page does and reading the classifier's cache; for sessions Claude hasn't read, *Summarize N sessions* asks it (`POST /api/knowledge/summarize`, one classifier call each, cached as if the session had been opened, so opening one later costs nothing). Every column number, file, mark and context segment has the timeline's styled tooltip on hover and keyboard focus (`components/FloatTip.tsx`, shared with the timeline). Picking a column number opens a *Session* card: when, how long, the agent and model, what it loaded, wrote and read (each opening that file), your first request, and a link to open the session. Picking a file shows where it came from (the session that created it, the last that changed it, how many sessions used it) and its flags, all Derived: not on disk now, a memory MEMORY.md doesn't list (so no session sees it unless it opens the file), files it names that aren't in the project now (`missingFiles`), and a diff when it changed after this session loaded it; then its text. The files on disk and the other sessions come from `GET /api/knowledge` (`server/knowledge.mjs`), which reads each of the folder's logs through `@atv/ingest` and caches them by mtime.

**Memory edits** (docs, `web/src/views/memory/`) is this session alone: the shared timeline cut to the steps that changed or read a knowledge file (`steps` on `Timeline`, `cutToSteps` in `timeline/taskChain.ts`; a ⋯ stands for the other work between, and picking a mark also picks its file), the changed files grouped by kind (created / changed / deleted, lines in and out), and for the picked one its change over the session as a diff, whether MEMORY.md lists a new memory, the steps that changed or later read it, then your request and what the agent said before it. "Not asked" marks a change made under a request that doesn't mention memory, CLAUDE.md or AGENTS.md (Derived from the request's words). Its model is `knowledgeEdits`. `fixtures/synthetic/memory-edits.jsonl` exercises both views (written by `packages/evidence/test/knowledge-log.ts`; `UPDATE_FIXTURES=1 node --test packages/evidence/test/knowledge.test.ts`).

*Later:* a tooltip when hovering a session's angled label. It was tried (anchored at the label, then at the cursor) and dropped for now: the labels overlap their neighbours' header cells, and the tip kept covering the label being read. The column number's tooltip says the same.

*Scope, for now: this project only.* Both views leave out the person's own files for every project (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, a home-folder CLAUDE.md) and other projects' memories. Widening the scope later means adding those files in `knowledgeFiles` (`server/knowledge.mjs`) and relaxing `projectKnowledge` in `packages/evidence/src/knowledge.ts`; `knowledgeFileOf` already tells user files from project files.

To change a view, edit its folder in `web/src/views/` and read everything from `useSession()`.

## Prototype task pages (#119)

Four task pages, each of which opens on one picture. Picking a mark opens a side panel, and each pick inside the panel goes one layer deeper: mark → item → evidence → the step record. Back (or Esc) goes up one layer. The pages sit behind **Show prototype pages** at the foot of the sidebar. While that is off, the Overview, the task pages and the sidebar are unchanged, and a prototype link falls back to the Overview. The code is in `web/src/proto/`. The models are in `packages/evidence/src/taskpages.ts`.

| Page | Picture | Built from |
|---|---|---|
| Feature | One row per request that changed files, against **Built**, **Wired in**, **Tested**, **Passing** and **Agent's claim**. A loosened test makes Tested and Passing *weak*. A new function no file the session saw uses makes Wired in *not checked* (Unknown). | `requirementGrid`: evidence, test edits, claim receipts |
| Debugging | **Bug lifelines** for the problems the code may still have at the end of the session: a check still failing, one that passes only after a test edit, and a bug you reported that nothing later confirms is fixed. Failures the agent fixed in code while it worked are hidden behind one button. Each line is labelled by its request (Claude's split of your words, or your prompt) and what the agent said it was doing; the failing command is one layer down. The line's style shows the bug's state, and its marks show what each agent action did to it. A prompt counts as a bug report only when Claude labels its request as debugging or, without labels, when it pastes an error. | `bugLines`: error threads, test edits, claims, request rows |
| Code review | The changed files as a treemap, sized by lines changed and tinted by their worst risk, with the risk also written as a word. Files that import a change but were never opened sit beside it. | the merge review's files and queue |
| Cost | The total, then one bar per request. The part spent on steps whose changes were all undone later is dashed. | `requestSpend`: the priced model calls |

## Dynamic Views

A view is a folder, `web/src/views/<id>/`, and nothing else lists it:

```
views/<id>/view.ts         manifest: id, sidebar order, icon, title, pain point, SE task, component, relevance
views/<id>/<Id>View.tsx    the component; opens with <ViewFrame id="<id>">
views/<id>/<id>.css        its styles
views/shared/              what more than one view uses (review data, glyphs, panels.css). Views never import
                           from each other's folders.
```

`views/registry.ts` finds every `view.ts` at build time. `views/ViewHost.tsx` mounts the page the URL names inside an
error boundary, so one broken view can't take the shell down. The router doesn't know which views exist.

**Tasks first.** When Claude has labelled the session, the sidebar (`shell/TaskNav.tsx`, from `useNav()` in
`views/nav.ts`) lists its SWE tasks, largest share of steps first, each with its share, requests and step count
(Inferred). The open task unfolds the views whose manifest `tasks` include it; Costs sits under "Whole
session"; a view no listed task carries is under "Other views", and the SWE tasks the session doesn't have fold under "Not
in this session". A session opens on the **overview** (`tasks/Overview.tsx`, `#/…/s/<session>`): the timeline of the whole
session (`timeline/Timeline.tsx`, its groups coloured by SWE task; marks open the step panel), Worth checking, and one card
per task with its cost and views. A **task page** (`tasks/TaskPage.tsx`, `#/…/t/<task>`) shows only
that task's marks on the timeline, with ⋯ where other work came in between, then
shows its views as cards (folded ones with their reason), the requests it served and its actions by family, each family
opening to its steps. A view opened from a task is at `#/…/t/<task>/<view>`; it isn't filtered to the task yet (step 4
of [`../docs/TASK_NAV_PLAN.md`](../docs/TASK_NAV_PLAN.md)). Keys: `0` the overview, `1`–`9` the tasks. When Claude has
no answer (off, failed, or no labels), the sidebar says Tasks: Unknown with the reason and lists every view flat under the
overview, keys `1`–`9` picking views; the session still opens on the overview, with a grey timeline.

**Which views a session gets.** On load, `sessionSignals()` (`@atv/evidence`) computes cheap facts about the session:
test runs, edits to test files, failures, usage, and the LLM's SWE task tags once there are any. Each manifest's
optional `relevance(signals)` returns `suggested`, `available` or `empty` with a one-line reason. Suggested views get a
"Suggested" label; with `HIDE_EMPTY_VIEWS` on (`views/registry.ts`), empty views fold into "Not needed for this
session" instead of opening to an empty shell. Merge, Tests, Cause and Costs have predicates: log counts say when a
view is empty (Derived), and only the LLM's task tags make one suggested (Inferred), so with Claude off nothing is
suggested. A tag suggests a view only when it covers at least 10% of the labelled steps (`suggestedByTags`). A view
can also fold because Claude labelled no step with its kinds of work (`notThisWork`, Inferred): Tests folds when no
test file changed and nothing was testing or debugging. A view folded that way opens to its reason and a "Show it
anyway" button. The contract is documented in `views/define.ts`; the plan is
[`../docs/DYNAMIC_VIEWS_PLAN.md`](../docs/DYNAMIC_VIEWS_PLAN.md).

**Panels follow the kind of work too.** `views/shared/work.tsx` gives every view the same reading of Claude's labels:
`useWork()` (each step's kind and request, runs, shares; from `workMap` in `@atv/evidence`), the kind colours
(`--w-*` in `tokens.css`, always beside the kind's name) and `<ForWork kinds={…} has={…}>`, which wraps a panel:
not rendered when the log has no data for it, shown when Claude is off or labelled one of its kinds, otherwise
folded to one line with the reason and "Show anyway". What uses the labels today: the task colours and groups on the timeline (Overview, task pages, Story), the sidebar's task rows, the kind on each Merge card (from the steps that made the change),
"Cost by kind of
work" (Costs) and the bug-cost panel (Costs, debugging or testing only).

**LLM integration** plugs in at two places marked `LLM-HOOK` (`grep -rn LLM-HOOK`): `loadAnnotations()` in
`web/src/lib/load.ts` (annotations in) and `relevance` in each `view.ts` (views decide). Start with
[`../docs/LLM_INTEGRATION.md`](../docs/LLM_INTEGRATION.md).

### Adding a view

```sh
npm run new-view -- refactor "Refactors"
```

This writes `web/src/views/refactor/` with a manifest, a placeholder component and a stylesheet. Fill in `pain` and
`tasks` in `view.ts` (the console reports any manifest that is missing them), then build the component. Name the view
for what it shows within its SWE task (not a question), list the `SWE_TASKS` keys it sits under in `tasks` (or
`'cross'` for a view offered under every task, like Costs), set `relevance` (it is told which task the view
is being listed under), and start from a prototype visualization for that task, not from a list of Evidence Cards. It is listed,
routed and covered by `npm run test:a11y` with no other edits. To remove a view, delete its folder.

Shared pieces every view should use:

- `useSession()` (`web/src/lib/load.ts`): the analyzed `Session`, `Story` and cost. Never parse in a view.
- `<StepChip e={event} />`: every reference to a step. It opens the **step drawer** (around this step, Agent said,
  diff or output, raw JSONL; `←`/`→` or `j`/`k` walk, `Esc` closes).
- `<CertaintyLabel c="Derived" />`: the certainty of anything you show.
- `useUi()` / `ui.set()` (`web/src/lib/store.ts`): the shared playhead and the "you left here" marker.
- Routes are `#/p/<project>/s/<session>/<view>?step=<id>` (`web/src/lib/router.ts`). Hash routing works from the
  Node server, `file://` and Electron alike.

## Evidence vocabulary

These are the only words views use for certainty and status (`packages/model/src/vocabulary.ts`). Status is always
written as a word; colour only reinforces it.

**Certainty**

| Label | Meaning | Examples |
|---|---|---|
| Recorded | Straight from the log | edits, reads, commands, exit codes, test output, token counts, the agent's own words quoted |
| Derived | Deterministic analysis of recorded facts | diffs, content hashes, reversions, file counts, cost from list prices |
| Inferred | A heuristic or model reading of the agent's text. Never shown as fact | chapter titles built from actions, links from a claim to a requirement |
| Unknown | The log doesn't say. Say so; never guess silently | no token usage recorded, no visible text before a call |

"Heuristic", "Detected" and "Agent's words" are retired. Quoting the agent is Recorded: the words are in the log.
The "Agent said" row and its quote style mark them as the agent's claim, not ours. Internally the analysis tags titles
with a `Provenance`; views turn it into a certainty with `certaintyOf()`.

**Claims** (checking the agent's summary against the log): Verified · Partly true · Unverified · Contradicted · Stale.
Always show how many claims are left unchecked. Never give a clean bill of health.

**Outcomes** (of a chapter or idea): Verified · Failed check · Undone · Not verified · Investigation.

**Inferred layer.** The only model call is the opt-in LLM pass below; everything it produces is labelled Inferred.
It enters as `InferredAnnotation`s through `loadAnnotations()` (LLM-HOOK 1), and its SWE task tags (`SWE_TASKS`)
become `signals.tasks`. See [`../docs/LLM_INTEGRATION.md`](../docs/LLM_INTEGRATION.md).

## The LLM pass (Claude)

Off by default. To turn it on, copy the template and fill in your key:

```sh
cp .env.example .env            # app/.env is git-ignored; set ATV_CLAUDE=1 and ANTHROPIC_API_KEY=…
npm run dev
```

The server reads `app/.env` at startup (Node's own parser, no dependency); a variable already set in your shell wins,
so `ATV_CLAUDE=0 npm run dev` turns it off for one run. The key never reaches the browser, and
`/api/profile/status` says whether one is set, never what it is. Share a filled-in `.env` only through a private
channel such as a password manager. An `ant auth login` profile works instead of a key.

| Setting | Default | |
|---|---|---|
| `ATV_CLAUDE=1` | off | Having `ANTHROPIC_API_KEY` set is not enough; many developers keep one for other tools |
| `ATV_CLAUDE_MODEL` | `claude-haiku-5-5` | A cheap model for labelling (CLAUDE.md) |
| `ATV_CACHE_DIR` | `~/.cache/agent-trace-viz` | Answers are cached in `profiles/`, keyed by prompt version, model and digest |

On load, the browser builds a **digest** of the session (`buildDigest`, `packages/profile/src/digest.ts`) and posts it
to `POST /api/profile`, which makes one Messages API call with the Anthropic SDK (`server/profile.mjs`): a static,
cached system prompt that defines every SWE task, low effort, and structured output (the JSON schema limits the
answer to `SWE_TASKS` keys). Claude splits your messages into the separate requests in them ("build this and change
the tests" is two), labels every agent step with its kind of work and the request it serves, groups the requests
into goals (a new goal where you pivot) and says in a few words what was done for each request and goal.
`parseProfile` checks the answer (real message and step numbers, each step labelled once, every request in exactly
one goal) and counts how many steps it covers, then
`profileAnnotations` turns each labelled step into a `task` tag and a `request` tag. A refusal, a failed check or a 45-second timeout leaves the
session with no tags, as if the pass were off. A typical session costs about a tenth of a cent; reopening it costs
nothing.

The digest holds each message in your words (capped), the agent's last reply to each, its latest plan, the changed
files with kind and line counts, the first line of each distinct error, Derived facts, and a timeline with a line for
every agent step: about 11K tokens at most. Long messages (pasted logs) are cut before the timeline, so steps keep
their labels. It leaves out file contents, diffs, command output and reasoning; home folders are already
`~`, and secrets, email addresses and `user@host` from pasted shell prompts are scrubbed. The Overview page
shows Claude's answer (the goal, each task's summary, goals and requests) and, folded at the bottom, the exact digest
sent. For each kind of work Claude also returns findings: plain sentences in order, each with the steps it rests on in
separate fields, never in the text (`parseProfile` cuts any "s12"-style references Claude writes anyway, and drops
steps the session doesn't have). A task page shows the summary under its title and lists every finding under the
views; each finding opens to its steps. Change the prompt, schema
or digest, and bump `PROMPT_VERSION` or `DIGEST_VERSION` so cached answers aren't reused.

**Asking again.** A saved answer is reused whenever the same session opens. "Refresh insights" (sidebar foot) posts `{ digest, refresh: true }`: the server skips the saved answer, makes a new
call and overwrites it. The session stays on screen meanwhile, with a spinner and a seconds count in the sidebar, and
every view follows the new labels when they arrive. While a session first opens, the loading screen lists each stage
and counts the seconds Claude takes.

**Fixture.** `fixtures/annotations/tests-weakened.json` is Claude Haiku 5.5's real answer (prompt version 8) for the
synthetic red-CI session, as annotations, so the work model and the view rules are tested without a network
(`packages/evidence/test/work.test.ts`, `web/test/work-gates.test.ts`). Regenerate it when the prompt or the
adapter's event ids change.

**ATIF.** The digest is built from an [ATIF](https://github.com/harbor-framework/harbor/blob/main/rfcs/0001-trajectory-format.md)
trajectory (Harbor's normalized trajectory format), so a trajectory from any agent Harbor supports can be labelled the
same way. `toTrajectory(session)` in `@atv/ingest` exports a session following Harbor's own Claude Code converter (one
agent step per model call, tool results as observations, usage as metrics, subagents tagged, compaction as a system
step), and `validateTrajectory` applies Harbor's rules. Views still read the canonical model.

## Imperfect logs

Nothing stops a load. Lines that aren't JSON, records cut off at the end of the file, and record types an adapter
doesn't know are all **skipped and counted**. `skipReport(health)` turns them into one sentence, for example
"12 lines skipped: 3 cut off, 9 unknown record types (lines 4, 9, …)". It is shown at the top of every view and on
the start screen's "Reopen" card. Other gaps that change how to read the log, like commands cut short, are listed as notes.

**Redaction.** Before parsing, `ingest` replaces home directories (`/home/<user>`, `/Users/<user>`, `C:\Users\<user>`,
and Claude's dashed project names) with `~`. This covers the raw-record panel too. The server shows project folders the
same way. GitHub handles and other names inside the log are *not* redacted, so check before committing a real trace.

## Adding an adapter

Supporting a new agent means adding one folder to `packages/ingest/src/`:

1. Create `packages/ingest/src/<agent>/parse.ts` that turns records into a `ParsedLog`. At the top of the record loop,
   call `atRecord(line, agentId?, parentAgentId?)` so that every `makeEvent` points back to its raw line. Give every
   tool call a category with `describeTool` (it reads input shapes, not tool names), and record results with
   `applyResult`. Count unknown record types with `unknownRecord(health, type, line)` and skip them. Never throw.
   Images in prompts and tool results read as "[image]" in text, so record them with `imagesIn(content)` on the event's
   `images` (pass the size the harness logged, if it logs one): the Costs view prices them by pixel size.
2. Create `packages/ingest/src/<agent>/index.ts` exporting an `Adapter`: `id`, `version`, `label`,
   `score(records)` (how strongly the first 400 records look like your format) and `parse`.
3. Add it to `ADAPTERS` in `packages/ingest/src/ingest.ts`.
4. Put a small redacted log in `fixtures/example-logs/` and run `npm run update-golden`, then `npm test`.

Bump the adapter's `version` whenever its output changes. Formats change between agent versions: when a new version
of a format appears, branch inside the adapter on what the records contain, not on version strings.

## What the scaffold does not do yet

- One of the five views is a placeholder (see above).
- Subagent transcripts are not merged into the parent session. Sidechain records get `agentId`/`parentAgentId`, but
  the per-version subagent adapters from `swarm-lens/` still need porting.
- There is no `⌘K` search, no virtualised lists (the starter lists show the first 40 items) and no Lighthouse CI yet.
- Only Rahul's tests fixture and the money-savers fixture are in `fixtures/synthetic/`; the other synthetic fixtures from Rahul's and Diego's prototypes are not.
- No Electron or VS Code client. `model`, `ingest` and `evidence` are ready for one.
- ATIF is exported but not imported: an ATIF adapter in `ingest/` would open trajectories from every agent Harbor
  supports.

## Where it came from

The parser and analysis are ported from `backtrack/` (whose parser is identical to `tally/`'s). The server comes from
`backtrack/server`, the shell and tokens from Lawson's `tracescope-v3/`, the step drawer from Rahul's views, and the
a11y check from `tracescope-v3/handoff/browser-checks/`. Clean-up applied while porting:

- The `FileVersion.kind` unions are reconciled to the superset, and `Category` matched across forks.
- Leftover "Tally" and "Backtrack" text is removed, and so is the dead `../tracescope/data` path.
- The library endpoint gets the same localhost Host/Origin check as the rest of the API, which blocks DNS rebinding.
- Claude project names with hyphens are no longer cut at the last hyphen: the label comes from the log's cwd.
- The price refresh (LiteLLM and OpenRouter) is opt-in with `ATV_PRICE_REFRESH=1`. Otherwise costs use the bundled
  snapshot and the app makes no network calls.
- The fonts (DM Sans and Manrope, OFL) are self-hosted in place of the Google Fonts import, every colour is a CSS
  variable, and there is a dark theme.
