// A squarified treemap of files nested by folder (ported from codebase-map/src/treemap.js). Pure layout, no drawing:
// the Merge view turns the rectangles into SVG. Each file's area is a value the caller picks (its length in lines).
//
// Squarified layout (Bruls, Huizing & van Wijk): lay items out in rows along the shorter side, adding to a row while
// that keeps its rectangles closer to square.

export interface TreeRect<T> {
  kind: 'dir' | 'file';
  x: number;
  y: number;
  w: number;
  h: number;
  depth: number;
  name: string; // the folder's (possibly collapsed) name, or the file's base name
  path: string; // folder path, or the file's display path
  file?: T;
}

export const TREEMAP = { header: 18, pad: 3, minValue: 12 };

interface Node<T> {
  name: string;
  path: string;
  dirs: Map<string, Node<T>>;
  files: { name: string; file: T; value: number }[];
  value: number;
}

interface Item {
  value: number;
  area?: number;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

export function squarify<I extends Item>(items: I[], x: number, y: number, w: number, h: number): (I & { x: number; y: number; w: number; h: number })[] {
  const out: (I & { x: number; y: number; w: number; h: number })[] = [];
  const total = items.reduce((n, it) => n + it.value, 0);
  if (!total || w <= 0 || h <= 0) return out;
  const scale = (w * h) / total;
  let rest = items.map((it) => ({ ...it, area: it.value * scale }));
  const worst = (row: typeof rest, side: number) => {
    const s = row.reduce((n, r) => n + r.area, 0);
    let max = 0;
    for (const r of row) max = Math.max(max, (side * side * r.area) / (s * s), (s * s) / (side * side * r.area));
    return max;
  };
  while (rest.length) {
    const side = Math.min(w, h);
    const row = [rest[0]];
    let i = 1;
    while (i < rest.length && worst([...row, rest[i]], side) <= worst(row, side)) row.push(rest[i++]);
    const area = row.reduce((n, r) => n + r.area, 0);
    if (w >= h) {
      const cw = area / h;
      let yy = y;
      for (const r of row) {
        const rh = r.area / cw;
        out.push({ ...r, x, y: yy, w: cw, h: rh });
        yy += rh;
      }
      x += cw;
      w -= cw;
    } else {
      const rh = area / w;
      let xx = x;
      for (const r of row) {
        const rw = r.area / rh;
        out.push({ ...r, x: xx, y, w: rw, h: rh });
        xx += rw;
      }
      y += rh;
      h -= rh;
    }
    rest = rest.slice(i);
  }
  return out;
}

/** Folder tree from display paths. A chain of folders with one child and no files folds into one ("src/app/ui"). */
function buildTree<T>(files: T[], pathOf: (f: T) => string, valueOf: (f: T) => number): Node<T> {
  const root: Node<T> = { name: '', path: '', dirs: new Map(), files: [], value: 0 };
  for (const f of files) {
    const parts = pathOf(f).split(/[\\/]/).filter(Boolean); // Windows logs use \
    const name = parts.pop() || pathOf(f);
    let node = root;
    for (const p of parts) {
      let next = node.dirs.get(p);
      if (!next) {
        next = { name: p, path: node.path ? `${node.path}/${p}` : p, dirs: new Map(), files: [], value: 0 };
        node.dirs.set(p, next);
      }
      node = next;
    }
    node.files.push({ name, file: f, value: Math.max(TREEMAP.minValue, valueOf(f) || 0) });
  }
  const fold = (n: Node<T>): Node<T> => {
    for (const [k, d] of n.dirs) n.dirs.set(k, fold(d));
    if (n !== root && n.dirs.size === 1 && !n.files.length) {
      const only = [...n.dirs.values()][0];
      return { ...only, name: `${n.name}/${only.name}` };
    }
    return n;
  };
  const sum = (n: Node<T>): number => (n.value = n.files.reduce((x, f) => x + f.value, 0) + [...n.dirs.values()].reduce((x, d) => x + sum(d), 0));
  const r = fold(root);
  sum(r);
  return r;
}

/**
 * Lay files out in a w × h box. Folders are boxes with a name strip along the top when there is room for one.
 * Rectangles come back parents first, so drawing them in order puts files on top of their folders.
 */
export function layoutTreemap<T>(files: T[], pathOf: (f: T) => string, valueOf: (f: T) => number, width: number, height: number): TreeRect<T>[] {
  const rects: TreeRect<T>[] = [];
  const { header, pad } = TREEMAP;
  const place = (node: Node<T>, x: number, y: number, w: number, h: number, depth: number) => {
    const items: (Item & { dir?: Node<T>; name?: string; file?: T })[] = [
      ...[...node.dirs.values()].map((d) => ({ value: d.value, dir: d })),
      ...node.files.map((f) => ({ value: f.value, name: f.name, file: f.file })),
    ].sort((a, b) => b.value - a.value);
    for (const r of squarify(items, x, y, w, h)) {
      if (r.dir) {
        rects.push({ kind: 'dir', x: r.x, y: r.y, w: r.w, h: r.h, depth, name: r.dir.name, path: r.dir.path });
        const roomy = r.w > 40 && r.h > header + 14;
        const top = roomy ? header : pad;
        place(r.dir, r.x + pad, r.y + top, Math.max(0, r.w - pad * 2), Math.max(0, r.h - top - pad), depth + 1);
      } else rects.push({ kind: 'file', x: r.x, y: r.y, w: r.w, h: r.h, depth, name: r.name!, path: pathOf(r.file!), file: r.file });
    }
  };
  place(buildTree(files, pathOf, valueOf), 0, 0, width, height, 0);
  return rects;
}
