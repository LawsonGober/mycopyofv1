// One test edit, opened where it was clicked (a run's edits, a picked test, a file in the map): the changed lines, then
// short labelled rows: what the agent said, whether it read the file first, the next run, and the tests that passed
// right after it. `at` drops what the place it opened from already shows: under a run, the run and its ⚠ chips; in a
// picked test's panel, its kind (the pressed badge), its file, the run it turned at and the tests that passed. Kinds come from rules over the changed lines (skip markers, assertions, declarations, mocks); the
// lines are always shown, since a rule can miss an unusual style.
import { AlertTriangle, Check, Minus, X } from "lucide-react";
import { TEST_EDIT, type TestEdit, type TestReview } from "@atv/evidence";
import { basename } from "@atv/ingest";
import { Diff } from "../../components/Diff.tsx";
import { StepChip } from "../../components/StepChip.tsx";
import { useSession } from "../../lib/load.ts";

export type EditPick = { id: string; at: "runs" | "row" | "map" } | null;

export function EditDetail({
  r,
  e,
  at,
}: {
  r: TestReview;
  e: TestEdit;
  at: "runs" | "row" | "map";
}) {
  const { session: s } = useSession();
  const ev = s.byId.get(e.eventId)!;
  const reason = ev.reasonIds
    .map((id) => s.byId.get(id))
    .find((x) => x?.category === "message");
  const said = (ev.purpose || reason?.text || "").replace(/\s+/g, " ").trim();
  const read = s.events.find(
    (x) =>
      x.seq < e.seq &&
      x.touches.some((t) => t.op === "read" && t.path === e.path),
  );
  const next = r.runs.find((x) => x.seq > e.seq);
  const same = (f: string | null | undefined) =>
    !!f && (e.display.endsWith(f) || f.endsWith(e.display));
  const here = next
    ? Object.entries(next.tests).filter(([id]) =>
        same(r.rows.find((x) => x.id === id)?.file),
      )
    : [];
  const count = (k: string) => here.filter(([, st]) => st === k).length;
  const greened = r.rows.filter(
    (x) => x.outcome === "green-by-test" && x.cause.includes(e.id),
  );
  return (
    <section
      className="tv-edit"
      aria-label={`${TEST_EDIT[e.kind].label} in ${e.display}`}
    >
      <div className="tv-edit-head">
        {at !== "row" && (
          <span
            className={`badge tone-${TEST_EDIT[e.kind].tone}`}
            title={TEST_EDIT[e.kind].help}
          >
            {e.weakens && <AlertTriangle size={12} aria-hidden />}{" "}
            {TEST_EDIT[e.kind].label}
          </span>
        )}
        {at === "runs" && (
          <span className="mono small">{basename(e.display)}</span>
        )}
        <StepChip e={ev} label="Edit" />
      </div>
      {e.lines.length > 0 && (
        <div className="diff tv-hits">
          <Diff lines={e.lines} context={0} maxRows={24} />
        </div>
      )}
      {e.all.length > e.lines.length && (
        <details className="tv-edit-all">
          <summary>Whole change</summary>
          <div className="diff">
            <Diff lines={e.all} maxRows={80} />
          </div>
        </details>
      )}
      <dl className="tv-d">
        {said && (
          <>
            <dt>Said</dt>
            <dd>
              <q className="said-inline">
                {said.length > 200 ? said.slice(0, 197) + "…" : said}
              </q>
            </dd>
          </>
        )}
        <dt>Read first</dt>
        <dd>
          {e.kind === "new-test" && !read ? (
            <span className="muted">new file</span>
          ) : read ? (
            <StepChip e={read} label="Read" />
          ) : (
            <span className="badge tone-warn">no</span>
          )}
        </dd>
        {at === "map" && (
          <>
            <dt>Next run</dt>
            <dd>
              {next ? (
                <>
                  <StepChip
                    e={s.byId.get(next.eventId)!}
                    label={`Run ${next.index + 1}`}
                  />
                  {count("pass") > 0 && (
                    <span className="tv-n good" title="passed">
                      <Check size={12} strokeWidth={3} aria-hidden />{" "}
                      {count("pass")}
                      <span className="sr-only"> passed</span>
                    </span>
                  )}
                  {count("fail") > 0 && (
                    <span className="tv-n bad" title="failed">
                      <X size={12} strokeWidth={3} aria-hidden />{" "}
                      {count("fail")}
                      <span className="sr-only"> failed</span>
                    </span>
                  )}
                  {count("skip") > 0 && (
                    <span className="tv-n warn" title="skipped">
                      <Minus size={12} strokeWidth={3} aria-hidden />{" "}
                      {count("skip")}
                      <span className="sr-only"> skipped</span>
                    </span>
                  )}
                </>
              ) : (
                <span className="badge tone-warn">none</span>
              )}
            </dd>
          </>
        )}
        {at === "map" && greened.length > 0 && (
          <>
            <dt>Then passed</dt>
            <dd>
              {greened.map((x) => (
                <span key={x.id} className="badge tone-bad mono" title={x.id}>
                  {x.name}
                </span>
              ))}
            </dd>
          </>
        )}
        {e.reason && (
          <>
            <dt>Reason in code</dt>
            <dd>
              <q>{e.reason}</q>
            </dd>
          </>
        )}
      </dl>
    </section>
  );
}
