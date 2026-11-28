// Each issue's progress, and the evidence for the one you pick. An issue is something you reported, a test that
// failed or code that crashed. The tracker shows where each one got to (reported → fix attempted → re-checked →
// verified); the panel below shows how, on one timeline, plus whether the fix is real and where to look if it isn't.
// Every status is said once, in the tracker. Words come from ./terms.ts.
import { useEffect, useState } from 'react';
import type { CauseProblem, FixSignal } from '@atv/evidence';
import { CertaintyLabel } from '../../components/Certainty.tsx';
import { StepChip } from '../../components/StepChip.tsx';
import { cx, dateTime, offset, typingIn } from '../../lib/format.ts';
import { useSession } from '../../lib/load.ts';
import { useRoute } from '../../lib/router.ts';
import { FailureTimeline } from './FailureTimeline.tsx';
import { ruleKey, suspectDomId, Suspects } from './Suspects.tsx';
import { stagesOf } from './stages.ts';
import { KIND, kindLabel, plural, SIGNAL, STAGES } from './terms.ts';

const GLYPH = { done: '✓', failed: '✕', todo: '' } as const;

export function IssueTracker({ problems, current, onPick }: { problems: CauseProblem[]; current: string; onPick: (id: string) => void }) {
  const { session: s } = useSession();
  return (
    <section className="card cv-tracker" aria-labelledby="cp-h">
      <div className="mg-head">
        <h2 id="cp-h">{plural(problems.length, 'issue')}</h2>
      </div>
      <div className="cv-trow cv-thead" aria-hidden="true">
        <span>Issue</span>
        {STAGES.map((st) => (
          <span key={st}>{st}</span>
        ))}
      </div>
      <ol className="cv-plist">
        {problems.map((p) => {
          const stages = stagesOf(p);
          return (
            <li key={p.id}>
              <button className="cv-pitem cv-trow" aria-pressed={p.id === current} onClick={() => onPick(p.id)}>
                <span className="cv-issue">
                  <span className="cv-pkind">
                    {kindLabel(p.thread.kind, p.check)}
                    <When ts={p.thread.occurrences[0]?.ts ?? null} start={s.startedAt} />
                  </span>
                  <span className="cv-ptitle">{p.thread.title}</span>
                </span>
                {stages.map((g, i) => (
                  <span key={STAGES[i]} className={cx('cv-stage', g.state, i === stages.length - 1 && `last tone-${p.answer.tone}`)}>
                    <span className="cv-dot" aria-hidden="true">
                      {GLYPH[g.state]}
                    </span>
                    <span className="cv-snote">
                      <span className="sr-only">{STAGES[i]}: </span>
                      {g.note}
                    </span>
                  </span>
                ))}
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** When an issue was first reported or first failed: clock time, and how far into the session. */
function When({ ts, start }: { ts: number | null; start: number | null | undefined }) {
  if (ts == null) return null;
  const into = offset(ts, start);
  return (
    <time className="cv-when" dateTime={new Date(ts).toISOString()} title={new Date(ts).toLocaleString()}>
      {' · '}
      {dateTime(ts)}
      {into && <span className="cv-into"> ({into} in)</span>}
    </time>
  );
}

type Sel = { kind: 'suspect'; path: string } | null;

export function ProblemPanel({ p, ruledOut, toggleRuledOut }: { p: CauseProblem; ruledOut: Set<string>; toggleRuledOut: (id: string) => void }) {
  const { session: s } = useSession();
  const route = useRoute();
  const drawerOpen = route.page === 'session' && (!!route.step || !!route.file);
  const [sel, setSel] = useState<Sel>(p.suspects[0] ? { kind: 'suspect', path: p.suspects[0].path } : null);
  const t = p.thread;
  const pickedPath = sel?.path ?? null;
  // "Where to look next" is for issues that aren't verified fixed.
  const showSuspects = p.answer.tone !== 'good' && p.suspects.length > 0;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!showSuspects || drawerOpen || typingIn(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      const xs = p.suspects;
      if (e.key === 'j' || e.key === 'k') {
        const i = pickedPath ? xs.findIndex((x) => x.path === pickedPath) : -1;
        const next = xs[Math.max(0, Math.min(xs.length - 1, i + (e.key === 'j' ? 1 : -1)))] ?? xs[0];
        setSel({ kind: 'suspect', path: next.path });
        requestAnimationFrame(() => document.getElementById(suspectDomId(p, next.path))?.focus());
      } else if (e.key === 'x' && pickedPath) toggleRuledOut(ruleKey(p, pickedPath));
      else if (e.key === 'Escape' && sel) setSel(null);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // The folded detail under the tracker: the error's output, or your message when the row's title cuts it short.
  const excerpt = t.excerpt.join('\n');
  const titled = t.title.replace(/\s+/g, ' ').trim() === t.message.replace(/\s+/g, ' ').trim(); // the row shows all of it
  const showMsg = !!t.message && !excerpt.includes(t.message.trim()) && !titled;
  const showDetail = !!excerpt || showMsg;
  return (
    <div className="cv-main">
      <section className="card cv-tl" aria-labelledby={`ca-h-${p.id}`}>
        {/* The highlighted tracker row already names the issue; the heading is for screen readers only. */}
        <h2 id={`ca-h-${p.id}`} className="sr-only">
          Timeline: {KIND[t.kind].label}, {t.title}
        </h2>
        {showDetail && (
          <details className="cv-error">
            <summary>{t.kind === 'reported' ? 'What you wrote' : 'Error output'}</summary>
            {showMsg && <p className="mono small cv-msg">{t.message}</p>}
            {excerpt && <pre className="cv-excerpt">{excerpt}</pre>}
          </details>
        )}
        <FailureTimeline p={p} s={s} />
      </section>

      {(p.fix || showSuspects) && (
        <div className={cx('cv-grid', !(p.fix && showSuspects) && 'single')}>
          {p.fix && <FixCheck p={p} />}
          {showSuspects && <Suspects p={p} ruledOut={ruledOut} toggleRuledOut={toggleRuledOut} picked={pickedPath} onPick={(path) => setSel(pickedPath === path ? null : { kind: 'suspect', path })} />}
        </div>
      )}
    </div>
  );
}

/** Is the fix real? The files it changed, and a review checklist from the fix signals. Only shown when there is a fix. */
function FixCheck({ p }: { p: CauseProblem }) {
  const f = p.fix!;
  const maxLines = Math.max(1, ...f.files.map((x) => x.added + x.removed));
  const order = { bad: 0, warn: 1, neutral: 2, info: 3, good: 4 } as const;
  // "A test was weakened" already says the fix was in the tests: don't also say "Only test files changed"
  const weakened = p.answer.signals.some((g) => g.kind === 'weakens-test');
  const signals = [...p.answer.signals].filter((g) => g.kind !== 'earlier-failed' && !(weakened && g.kind === 'test-only')).sort((x, y) => (order[x.tone as keyof typeof order] ?? 2) - (order[y.tone as keyof typeof order] ?? 2));
  return (
    <section className="card cv-fix" aria-labelledby={`cf-h-${p.id}`}>
      <div className="mg-head">
        <h2 id={`cf-h-${p.id}`}>Is the fix real?</h2>
        <CertaintyLabel c="Derived" />
      </div>
      <ul className="cv-fix-files" aria-label="Files the fix changed">
        {f.files.map((x) => (
          <li key={x.path}>
            <span className={cx('cv-tag', x.isTest ? 'test' : 'code')}>{x.isTest ? 'TEST' : 'CODE'}</span>
            <span className="mono cv-fix-name" title={x.display}>
              {x.display}
            </span>
            <span className="cv-diffbar" aria-hidden="true">
              <i className="add" style={{ width: `${(x.added / maxLines) * 100}%` }} />
              <i className="del" style={{ width: `${(x.removed / maxLines) * 100}%` }} />
            </span>
            <span className="mono small">
              <span className="delta-add">+{x.added}</span> <span className="delta-del">−{x.removed}</span>
            </span>
          </li>
        ))}
      </ul>
      {signals.length > 0 && (
        <ul className="cv-checklist" aria-label="Review checklist">
          {signals.map((g) => (
            <Check key={g.kind} g={g} />
          ))}
        </ul>
      )}
    </section>
  );
}

function Check({ g }: { g: FixSignal }) {
  const { session: s } = useSession();
  const first = g.eventIds.map((id) => s.byId.get(id)).find((e) => !!e);
  const glyph = g.tone === 'good' ? '✓' : g.tone === 'bad' ? '✕' : '!';
  return (
    <li className={`cv-check tone-${g.tone}`}>
      <span className="cv-check-icon" aria-hidden="true">
        {glyph}
      </span>
      <span className="cv-check-text" title={g.text}>
        {SIGNAL[g.kind] ?? g.text}
        <span className="sr-only"> ({g.tone === 'bad' ? 'against the fix' : g.tone === 'good' ? 'supports the fix' : 'caution'})</span>
      </span>
      {first && <StepChip e={first} label={`step ${first.seq + 1}`} />}
    </li>
  );
}
