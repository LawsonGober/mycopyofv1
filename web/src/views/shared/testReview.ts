// The session's test review, built once per session and shared by every view that reads it.
import { useMemo } from 'react';
import { buildTestReview, type TestReview } from '@atv/evidence';
import { useSession } from '../../lib/load.ts';

const reviews = new WeakMap<object, TestReview>();

/** The session's test review, built once and shared by every view that needs it. */
export function useSharedTestReview(): TestReview {
  const { session: s } = useSession();
  return useMemo(() => {
    const hit = reviews.get(s);
    if (hit) return hit;
    const r = buildTestReview(s);
    reviews.set(s, r);
    return r;
  }, [s]);
}
