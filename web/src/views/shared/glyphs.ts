// Glyphs shared by more than one view. Status never rests on colour alone, so every outcome also has a glyph.
import type { Outcome } from '@atv/model';

/** A word and a glyph for every outcome, so status never rests on colour. */
export const OUTCOME_GLYPH: Record<Outcome, string> = { verified: '✓', failed: '✕', reverted: '↺', unverified: '?', exploration: '·' };
