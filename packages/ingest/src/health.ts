// The skip-and-count report. Imperfect logs never stop a load: unreadable lines and unknown record types are
// skipped, counted, and listed here so the start screen and box score can say exactly what was left out.
import type { LogHealth } from '@atv/model';

export interface SkipReport {
  total: number; // lines skipped
  cutOff: number; // the file ends mid-record
  invalid: number; // not JSON, or not a JSON object
  unknown: number; // valid records of a type this adapter does not read
  unknownTypes: { type: string; count: number }[];
  lines: number[]; // where, ascending (first 500)
  /** One sentence for the banner, or null when nothing was skipped. */
  text: string | null;
}

export function skipReport(h: LogHealth): SkipReport {
  const cutOff = h.bad.filter((b) => /^Cut off/.test(b.reason)).length;
  const invalid = h.bad.length - cutOff;
  const unknown = Object.values(h.unknownTypes).reduce((a, b) => a + b, 0);
  const total = cutOff + invalid + unknown;
  const lines = [...h.bad.map((b) => b.line), ...h.unknownLines].sort((a, b) => a - b).slice(0, 500);
  const unknownTypes = Object.entries(h.unknownTypes)
    .map(([type, count]) => ({ type, count }))
    .sort((a, b) => b.count - a.count);
  if (!total) return { total, cutOff, invalid, unknown, unknownTypes, lines, text: null };
  const parts: string[] = [];
  if (cutOff) parts.push(`${cutOff} cut off`);
  if (invalid) parts.push(`${invalid} not valid JSON`);
  if (unknown) parts.push(`${unknown} unknown record type${unknown === 1 ? '' : 's'}`);
  const shown = lines.slice(0, 8).join(', ') + (lines.length > 8 ? ', …' : '');
  const text = `${total.toLocaleString('en-US')} line${total === 1 ? '' : 's'} skipped: ${parts.join(', ')} (line${lines.length === 1 ? '' : 's'} ${shown})`;
  return { total, cutOff, invalid, unknown, unknownTypes, lines, text };
}
