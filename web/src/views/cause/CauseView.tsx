// Did it fix the cause? Tracks the agent's progress on each issue you raised: a bug you reported, a test that failed
// or code that crashed (docs/MVP_PLAN.md §5.4; vocabulary in terms.ts).
//
//   ┌ Issues ── one row each: reported → fix attempted → re-checked → verified fixed, and its status ───────────────┐
//   ┌ The picked issue ── what was reported (folded) and its timeline: failures, tries, the fix, your reply ─────────┐
//   ┌ Is the fix real? ── files and a review checklist ┐ ┌ Where to look next ── only while it isn't verified fixed ─┐
//
// Keys: j / k move through the files to look at, x rules the picked one out (or back in), Esc clears the pick.
import { useMemo, useState } from 'react';
import { buildCauseReview, type CauseProblem, type CauseReview } from '@atv/evidence';
import type { Session } from '@atv/model';
import { useSession } from '../../lib/load.ts';
import { useStoredSet } from '../../lib/storedSet.ts';
import { IssueTracker, ProblemPanel } from './Problem.tsx';
import { sessionErrors } from '../shared/review.ts';
import { ViewFrame } from '../ViewFrame.tsx';
import '../shared/panels.css';
import './cause.css';

const reviews = new WeakMap<Session, CauseReview>();

export function useCauseReview(): CauseReview {
  const { session: s, story } = useSession();
  return useMemo(() => {
    const hit = reviews.get(s);
    if (hit) return hit;
    const r = buildCauseReview(s, story, sessionErrors(s, story));
    reviews.set(s, r);
    return r;
  }, [s, story]);
}

export function CauseView() {
  const r = useCauseReview();
  const { sessionKey } = useSession();
  const [picked, setPicked] = useState<string | null>(null);
  const [ruledOut, toggleRuledOut] = useStoredSet('ruled-out', sessionKey);
  const p: CauseProblem | undefined = r.problems.find((x) => x.id === picked) ?? r.problems[0];

  return (
    <ViewFrame id="cause" placeholder={false}>
      {p ? (
        <>
          <IssueTracker problems={r.problems} current={p.id} onPick={setPicked} />
          <ProblemPanel key={p.id} p={p} ruledOut={ruledOut} toggleRuledOut={toggleRuledOut} />
        </>
      ) : (
        <section className="card cv-empty" aria-labelledby="cv-none">
          <h2 id="cv-none">No issues</h2>
          <p className="muted">No failing checks, crashes or bug reports in this session.</p>
        </section>
      )}
    </ViewFrame>
  );
}
