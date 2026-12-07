/**
 * Checks the player's smart shuffle and playlist mixing with seeded random
 * numbers. Run with `npm run test:shuffle`; exits non-zero on a failure.
 */
import { mixPlaylists, seeded, smartShuffle } from "../src/shared/player/shuffle.ts";

let failed = 0;
const check = (what: string, ok: boolean) => {
  if (!ok) {
    failed++;
    console.log(`FAIL  ${what}`);
  }
};

const repeats = (list: string[]) => list.filter((x, i) => i > 0 && x === list[i - 1]).length;
const same = (a: unknown[], b: unknown[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

// songs as "artist:n"
const make = (counts: Record<string, number>) =>
  Object.entries(counts).flatMap(([a, n]) => Array.from({ length: n }, (_, i) => `${a}:${i}`));
const artist = (s: string) => s.split(":")[0];

const cases: [string, Record<string, number>, number][] = [
  // [name, songs per artist, repeats allowed at most]
  ["even artists", { a: 4, b: 4, c: 4 }, 0],
  ["one big artist", { a: 6, b: 3, c: 3 }, 0],
  ["many artists", { a: 2, b: 2, c: 2, d: 2, e: 2, f: 2, g: 2 }, 0],
  // more than half from one artist: some repeats can't be helped
  ["dominant artist", { a: 8, b: 2 }, 5],
  ["single artist", { a: 5 }, 4],
  ["empty", {}, 0],
];

for (const [name, counts, most] of cases) {
  const songs = make(counts);
  for (let seed = 1; seed <= 200; seed++) {
    const out = smartShuffle(songs, artist, seeded(seed));
    check(`${name} keeps every song (seed ${seed})`, same(out, songs));
    const r = repeats(out.map(artist));
    check(`${name}: ${r} repeats > ${most} (seed ${seed})`, r <= most);
  }
}

// a seeded shuffle repeats exactly
const songs = make({ a: 5, b: 5, c: 5 });
check("same seed, same order", smartShuffle(songs, artist, seeded(7)).join() === smartShuffle(songs, artist, seeded(7)).join());
check("different seeds differ", smartShuffle(songs, artist, seeded(7)).join() !== smartShuffle(songs, artist, seeded(8)).join());

// mixing: every song once, from every list
const group = (id: number) => String(id % 3);
const mixed = mixPlaylists([[1, 2, 3, 4], [3, 4, 5, 6], [6, 7]], group, seeded(3));
check("mix has each song once", same(mixed, [1, 2, 3, 4, 5, 6, 7]));
check("mix of nothing", mixPlaylists([], group).length === 0);

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log("smart shuffle: all good");
