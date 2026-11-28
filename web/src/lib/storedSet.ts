// A set of ids kept per session in localStorage: notes to yourself (reviewed items, ruled-out suspects). Storage can be
// blocked (private window, previews), so every read and write is guarded and the set still works until reload.
import { useEffect, useState } from 'react';

export function useStoredSet(prefix: string, sessionKey: string): [Set<string>, (id: string) => void] {
  const key = `atv:${prefix}:${sessionKey}`;
  const [set, setSet] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(key) || '[]'));
    } catch {
      return new Set();
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify([...set]));
    } catch {
      /* blocked storage: the marks last until reload */
    }
  }, [set, key]);
  const toggle = (id: string) =>
    setSet((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  return [set, toggle];
}
