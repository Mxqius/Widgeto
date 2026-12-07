/**
 * Shuffling that sounds random to people: the same artist is spread out
 * through the list instead of landing twice in a row, which a fair
 * Fisher–Yates shuffle does far more often than anyone expects.
 *
 * Pure and free of app imports, so `npm run test:shuffle` can run it as is.
 */

export type Rng = () => number;

/** A plain fair shuffle, in place. */
export function fisherYates<T>(list: T[], rng: Rng = Math.random): T[] {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

/**
 * Each artist's songs are shuffled among themselves; then the list is dealt
 * one song at a time, from an artist picked at random — weighted by how many
 * songs they have left, so big artists spread across the whole list — but
 * never the artist just played while anyone else is left. An artist with
 * more than half of what remains is dealt at once, or it would have to bunch
 * up at the end. That gives the fewest repeats possible, and only one artist
 * with most of the songs ever repeats at all.
 */
export function smartShuffle<T>(items: readonly T[], groupOf: (t: T) => string, rng: Rng = Math.random): T[] {
  const groups = new Map<string, T[]>();
  for (const it of items) {
    const k = groupOf(it);
    const g = groups.get(k);
    if (g) g.push(it);
    else groups.set(k, [it]);
  }
  const lanes = [...groups.entries()].map(([k, g]) => ({ k, left: fisherYates(g, rng) }));
  const out: T[] = [];
  let last: string | null = null;
  let remaining = items.length;
  while (remaining > 0) {
    const open = lanes.filter((l) => l.left.length > 0);
    const others = open.filter((l) => l.k !== last);
    let pick: (typeof lanes)[number];
    if (others.length === 0) {
      // only the artist just played is left: a repeat can't be helped
      pick = open[0];
    } else {
      const big = others.reduce((a, b) => (b.left.length > a.left.length ? b : a));
      if (big.left.length * 2 > remaining) pick = big;
      else {
        let r = rng() * others.reduce((n, l) => n + l.left.length, 0);
        pick = others[others.length - 1];
        for (const l of others) {
          r -= l.left.length;
          if (r < 0) {
            pick = l;
            break;
          }
        }
      }
    }
    out.push(pick.left.pop()!);
    last = pick.k;
    remaining--;
  }
  return out;
}

/**
 * Several playlists made into one: every song once, in the order a smart
 * shuffle gives. `groupOf` is usually the artist.
 */
export function mixPlaylists(lists: readonly (readonly number[])[], groupOf: (id: number) => string, rng: Rng = Math.random): number[] {
  const seen = new Set<number>();
  const all: number[] = [];
  for (const list of lists) {
    for (const id of list) {
      if (seen.has(id)) continue;
      seen.add(id);
      all.push(id);
    }
  }
  return smartShuffle(all, groupOf, rng);
}

/** A small seeded generator, so a shuffle can be repeated (tests, previews). */
export function seeded(seed: number): Rng {
  let s = seed >>> 0 || 1;
  return () => {
    // mulberry32
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
