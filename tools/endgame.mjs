// Measure the one thing the engine demonstrably does not do: play the end of a close game.
//
// Real basketball does not end at a random margin. In the last minute a trailing team fouls on
// purpose and a leading team shoots free throws, which pushes final margins OUT of the one- and
// two-point band and into the three-to-five band, and pushes some of them all the way to a tie and
// into overtime. The engine runs the clock the same way at 0:12 as at 12:00, so it produces a
// smooth margin distribution with no endgame structure in it at all.
//
// This tool replays the real schedule through the engine and writes the comparison to
// data/endgame.json, so the claim on the accuracy page is a measurement anyone can reproduce
// rather than a thing somebody asserted.
//
//   node tools/endgame.mjs [season] [--sims N]

import fs from "node:fs";
import path from "node:path";
import { matchup, playTracked, makeRng } from "../js/engine-lr.js";
import { rowsFor } from "../js/model.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const season = args.find((a) => /^\d{4}$/.test(a)) || "2026";
const simsPer = Number((args.find((a) => a.startsWith("--sims=")) || "--sims=8").split("=")[1]);
const BANDS = 24;

const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8"));
const rawGames = read(`data/raw/${season}-games.json`);
const games = (Array.isArray(rawGames) ? rawGames : rawGames.games).filter((g) => g.final);
const S = read(`data/seasons/${season}.json`);
const cal = read("data/calibration.json");
const rows = rowsFor(S.teams, cal, { hfa: S.hfa });

const real = new Array(BANDS + 1).fill(0);
let realN = 0;
for (const g of games) {
  const m = Math.abs(g.home.pts - g.away.pts);
  if (!Number.isFinite(m) || m === 0) continue;         // a real final is never a tie
  realN++;
  real[Math.min(BANDS, m)]++;
}

const sim = new Array(BANDS + 1).fill(0);
let simN = 0, otN = 0, played = 0, skipped = 0;
const rand = makeRng(4);
for (const g of games) {
  const A = rows.get(g.home.id), B = rows.get(g.away.id);
  if (!A || !B) { skipped++; continue; }
  played++;
  const m = matchup(A, B, g.neutral ? "neutral" : "A_home");
  for (let i = 0; i < simsPer; i++) {
    const r = playTracked(m, rand, i % 2 ? "A" : "B", { box: false });
    const d = Math.abs(r.a - r.b);
    simN++;
    sim[Math.min(BANDS, d)]++;
    if (r.ot) otN++;
  }
}

const band = (arr, n, lo, hi) => {
  let s = 0;
  for (let m = lo; m <= hi; m++) s += arr[m] || 0;
  return s / n;
};

const out = {
  season: Number(season),
  built: new Date().toISOString(),
  realGames: realN,
  simGames: simN,
  simsPerGame: simsPer,
  skippedGames: skipped,
  simOvertimeRate: otN / simN,
  margins: Array.from({ length: BANDS }, (_, i) => {
    const m = i + 1;
    return { margin: m, real: real[m] / realN, sim: sim[m] / simN };
  }),
  bands: [
    { name: "1 or 2 points", lo: 1, hi: 2 },
    { name: "3 to 5 points", lo: 3, hi: 5 },
    { name: "6 to 10 points", lo: 6, hi: 10 },
    { name: "11 or more", lo: 11, hi: BANDS },
  ].map((b) => ({ ...b, real: band(real, realN, b.lo, b.hi), sim: band(sim, simN, b.lo, b.hi) })),
};

fs.writeFileSync(path.join(ROOT, "data/endgame.json"), `${JSON.stringify(out, null, 1)}\n`);

console.log(`${season}: ${realN.toLocaleString()} real games, ${simN.toLocaleString()} simulated`);
console.log("margin band        real     simulated   gap");
for (const b of out.bands) {
  const g = (b.sim - b.real) * 100;
  console.log(`  ${b.name.padEnd(16)} ${(b.real * 100).toFixed(2)}%   ${(b.sim * 100).toFixed(2)}%    ${g >= 0 ? "+" : "−"}${Math.abs(g).toFixed(2)}`);
}
console.log(`\nsimulated overtime rate: ${(out.simOvertimeRate * 100).toFixed(2)}%`);
console.log("wrote data/endgame.json");
