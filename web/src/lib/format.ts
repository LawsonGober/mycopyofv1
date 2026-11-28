import type { Category } from '@atv/model';

export const CATEGORY: Record<Category, { label: string }> = {
  prompt: { label: 'Prompt' },
  explore: { label: 'Explore' },
  edit: { label: 'Edit' },
  run: { label: 'Run' },
  test: { label: 'Test' },
  plan: { label: 'Plan' },
  delegate: { label: 'Sub-agent' },
  message: { label: 'Message' },
  thinking: { label: 'Reasoning' },
  system: { label: 'System' },
};

export const catColor = (c: Category) => `var(--c-${c})`;

export function duration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

export const offset = (ts: number | null | undefined, start: number | null | undefined) => (ts == null || start == null ? '' : '+' + duration(ts - start));

export function dateTime(ts: number | null | undefined): string {
  return ts == null ? '' : new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function relative(ts: number | null | undefined): string {
  if (ts == null) return '';
  const d = Date.now() - ts;
  if (d < 60000) return 'just now';
  if (d < 3600000) return `${Math.round(d / 60000)}m ago`;
  if (d < 86400000) return `${Math.round(d / 3600000)}h ago`;
  if (d < 7 * 86400000) return `${Math.round(d / 86400000)}d ago`;
  return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const cx = (...xs: (string | false | null | undefined)[]) => xs.filter(Boolean).join(' ');

/** A step's one-line title: prose steps use their text, actions their title. */
export function headline(e: { category: Category; text?: string; title: string }, n = 140): string {
  if (e.category === 'prompt' || e.category === 'message' || e.category === 'thinking') {
    const t = (e.text || '').replace(/\s+/g, ' ').trim();
    return t.length > n ? t.slice(0, n - 1) + '…' : t || e.title;
  }
  return e.title;
}

/** Is focus somewhere typing goes, so single-key shortcuts must stay quiet? */
export function typingIn(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el) return false;
  // checkboxes, radios and buttons take no text, so shortcuts still work while they have focus
  if (el.tagName === 'INPUT') return !/^(checkbox|radio|button|submit|reset|range|color)$/i.test((el as HTMLInputElement).type);
  return el.isContentEditable || /^(TEXTAREA|SELECT)$/.test(el.tagName);
}
