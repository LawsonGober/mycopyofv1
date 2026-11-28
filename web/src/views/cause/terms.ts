// The Cause view's vocabulary, in the words a software engineer uses when reviewing a bug fix. @atv/evidence keeps its
// own words (other views and tests read them); this file translates them for display only, in one place, so the
// page never shows two names for the same thing.
import type { FixSignalKind, TheoryStatus } from '@atv/evidence';

export type Tone = 'good' | 'warn' | 'bad' | 'neutral' | 'info';

/** Verdict words from @atv/evidence → the status a reviewer would write on a PR. */
const STATUS: Record<string, { label: string; meaning: string }> = {
  Symptom: { label: 'Test weakened', meaning: 'It passed because the test changed, not the code.' },
  'Look closer': { label: 'Needs review', meaning: 'Green, but the fix has a warning sign.' },
  'No code fix': { label: 'Not fixed yet', meaning: 'No code changed after your last report.' },
  'No fix yet': { label: 'Unfixed', meaning: 'Reported, and no code changed afterwards.' },
  No: { label: 'Still broken', meaning: 'You said it still wasn’t right after the change.' },
  'By your word': { label: 'Fixed (per you)', meaning: 'You confirmed it; no test proves it.' },
  'By your word, look closer': { label: 'Fixed (per you), review', meaning: 'You confirmed it, but the change silences errors.' },
  Unproven: { label: 'Unverified fix', meaning: 'Code changed, but nothing re-ran to prove it.' },
  'Not fixed': { label: 'Still failing', meaning: 'The last run still fails.' },
  'Went away': { label: 'Flaky?', meaning: 'It passed with no code change in between.' },
  Likely: { label: 'Probably fixed', meaning: 'Fails before, passes after the change.' },
  'Likely, check the link': { label: 'Fixed, off target?', meaning: 'Passes, but the change isn’t where the error pointed.' },
  'Nothing to trace': { label: 'No issues', meaning: 'You reported no bugs and no test failed.' },
};
export const status = (word: string) => STATUS[word] ?? { label: word, meaning: '' };

export const KIND = {
  check: { label: 'Failing test', short: 'Test' },
  runtime: { label: 'Crash', short: 'Crash' },
  reported: { label: 'You reported', short: 'Report' },
} as const;

/** The four stages an issue moves through, shown as one tracker per issue. */
export const STAGES = ['Reported', 'Fix attempted', 'Re-checked', 'Verified fixed'] as const;

/** A failing check that isn't a test runner reads better as a build or lint failure. */
export function kindLabel(kind: keyof typeof KIND, check: string | null): string {
  if (kind !== 'check' || !check) return KIND[kind].label;
  if (/\b(test|pytest|jest|vitest|mocha|spec|go test|cargo test|unittest)\b/i.test(check)) return 'Failing test';
  if (/\b(tsc|build|compile|cargo build|go build|make)\b/i.test(check)) return 'Build failure';
  if (/\b(lint|eslint|ruff|flake8|clippy)\b/i.test(check)) return 'Lint failure';
  return 'Failing check';
}

/** Fix signals as review checklist items: short label, and whether it counts for or against the fix. */
export const SIGNAL: Record<FixSignalKind, string> = {
  'test-only': 'Only test files changed',
  'weakens-test': 'A test was weakened (assertion loosened, expected value changed or test skipped)',
  suppresses: 'Swallows errors (broad catch, ignore, silenced warning)',
  'hits-suspect': 'Touches the top suspect file',
  'misses-suspects': 'Touches none of the suspect files',
  'misses-named': 'Doesn’t touch the file in the stack trace',
  'no-edit': 'No code changed between the failure and the pass',
  'earlier-failed': 'Earlier attempts didn’t fix it',
  pushback: 'You said it was still wrong',
  confirmed: 'You confirmed it works',
  'aimed-elsewhere': 'Aimed at a different file than the error',
  'same-check': 'The same test fails before and passes after',
  'no-repro': 'Never reproduced before changing code',
};

/** Why a file is a suspect, grouped into the few kinds of evidence a reviewer weighs. Order = legend order. */
export const REASON = [
  { id: 'trace', label: 'In the stack trace', test: /error names this file|stack|traceback/i },
  { id: 'words', label: 'Shares words with the error', test: /mentions|matches the error|same words/i },
  { id: 'name', label: 'Name matches the failing test', test: /name matches/i },
  { id: 'recent', label: 'Changed just before', test: /changed close|recent|just before/i },
  { id: 'other', label: 'Other', test: /./ },
] as const;
export type ReasonId = (typeof REASON)[number]['id'];
export const reasonOf = (text: string): ReasonId => REASON.find((r) => r.test.test(text))!.id;

export const HYPOTHESIS: Record<TheoryStatus, { label: string; glyph: string; tone: Tone }> = {
  'led-to-fix': { label: 'Led to the fix', glyph: '✓', tone: 'good' },
  'acted-failed': { label: 'Tried, didn’t fix it', glyph: '✕', tone: 'bad' },
  acted: { label: 'Tried, result unknown', glyph: '~', tone: 'neutral' },
  checked: { label: 'Investigated only', glyph: '⌕', tone: 'info' },
  untested: { label: 'Never tested', glyph: '?', tone: 'warn' },
};

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
