// The page's request rows (requestLanes in @atv/evidence): one per ask Claude split out, or one per prompt without it.
// The chain groups its marks by these. Built once per session and per answer from Claude.
import { useMemo } from 'react';
import { requestLanes, type Lane } from '@atv/evidence';
import { useSession } from '../lib/load.ts';
import { useWork } from '../views/shared/work.tsx';

const cache = new WeakMap<object, Lane[]>();

export function useLanes(): Lane[] {
  const { session: s, story, claude } = useSession();
  const work = useWork();
  return useMemo(() => {
    const hit = cache.get(work);
    if (hit) return hit;
    const lanes = requestLanes(s, story, work, claude.state === 'done' ? claude.profile.asks : []);
    cache.set(work, lanes);
    return lanes;
  }, [s, story, work, claude]);
}
