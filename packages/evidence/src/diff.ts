import { diffArrays } from 'diff';

export interface DiffLine {
  t: ' ' | '+' | '-';
  text: string;
  oldNo: number | null; // 1-based line in the old text
  newNo: number | null; // 1-based line in the new text
}

export function splitLines(s: string): string[] {
  if (!s) return [];
  const L = s.split('\n');
  if (L[L.length - 1] === '') L.pop();
  return L;
}

/** Line diff that trims the common head and tail first, so big files with small edits stay fast. */
export function lineDiff(a: string | string[], b: string | string[]): DiffLine[] {
  const A = Array.isArray(a) ? a : splitLines(a);
  const B = Array.isArray(b) ? b : splitLines(b);
  let pre = 0;
  while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre++;
  let suf = 0;
  while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf++;
  const out: DiffLine[] = [];
  for (let i = 0; i < pre; i++) out.push({ t: ' ', text: A[i], oldNo: i + 1, newNo: i + 1 });
  const midA = A.slice(pre, A.length - suf);
  const midB = B.slice(pre, B.length - suf);
  let o = pre + 1;
  let n = pre + 1;
  if (midA.length || midB.length) {
    let parts: { value: string[]; added?: boolean; removed?: boolean }[] | undefined;
    if (midA.length && midB.length) parts = diffArrays(midA, midB, { maxEditLength: 6000 } as any) as any;
    if (!parts) parts = [...(midA.length ? [{ value: midA, removed: true }] : []), ...(midB.length ? [{ value: midB, added: true }] : [])];
    for (const p of parts) {
      for (const text of p.value) {
        if (p.added) out.push({ t: '+', text, oldNo: null, newNo: n++ });
        else if (p.removed) out.push({ t: '-', text, oldNo: o++, newNo: null });
        else out.push({ t: ' ', text, oldNo: o++, newNo: n++ });
      }
    }
  }
  for (let i = A.length - suf; i < A.length; i++) out.push({ t: ' ', text: A[i], oldNo: o++, newNo: n++ });
  return out;
}

export function countChanges(d: DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of d) {
    if (l.t === '+') added++;
    else if (l.t === '-') removed++;
  }
  return { added, removed };
}

/** Lines in the new text that were added, plus the new-text position where removals happened. */
export function touchedNewLines(d: DiffLine[]): number[] {
  const out: number[] = [];
  let lastNew = 0;
  for (const l of d) {
    if (l.newNo != null) lastNew = l.newNo;
    if (l.t === '+') out.push(l.newNo!);
    else if (l.t === '-') out.push(Math.max(1, lastNew + 1));
  }
  return [...new Set(out)];
}

export interface Hunk {
  lines: DiffLine[];
  oldStart: number;
  newStart: number;
}

/** Group a diff into hunks with `context` unchanged lines around each change. */
export function toHunks(d: DiffLine[], context = 3): { hunks: Hunk[]; gaps: number[] } {
  const hunks: Hunk[] = [];
  const keep = new Uint8Array(d.length);
  for (let i = 0; i < d.length; i++) {
    if (d[i].t !== ' ') for (let j = Math.max(0, i - context); j <= Math.min(d.length - 1, i + context); j++) keep[j] = 1;
  }
  const gaps: number[] = [];
  let cur: Hunk | null = null;
  let gap = 0;
  for (let i = 0; i < d.length; i++) {
    if (keep[i]) {
      if (!cur) {
        gaps.push(gap);
        gap = 0;
        cur = { lines: [], oldStart: d[i].oldNo ?? 0, newStart: d[i].newNo ?? 0 };
        hunks.push(cur);
      }
      cur.lines.push(d[i]);
    } else {
      cur = null;
      gap++;
    }
  }
  gaps.push(gap);
  return { hunks, gaps };
}
