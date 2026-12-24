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
import { stamp } from "./lib/provenance.mjs";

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

// Only the games the simulation actually plays. This tool used to total the real distribution
// over every final on file and the simulated one over the subset with two rated teams, and the
// 581 games in the gap are almost all Division I against somebody else: blowouts. That flattered
// the engine. Counted like for like, real games finish eleven or more points apart 46.1% of the
// time, not 50.2%, so the engine's 53.6% is nearly twice as far out as this page used to say.
const playable = games.filter((g) => rows.get(g.home.id) && rows.get(g.away.id));
const real = new Array(BANDS + 1).fill(0);
// THE REAL OVERTIME RATE, over exactly the games the bands above are measured on. This tool spent
// a long time printing that the real rate "is not on file: ESPN's scoreboard feed here carries
// final scores, not periods". The second half was never true. Every scoreboard row carries
// status.period, and tools/espn.mjs simply did not read it. tools/fetch_periods.mjs backfills a
// season into data/raw/<season>-periods.json, and if that file is there the comparison the whole
// page is about stops being one-sided.
const periodsPath = `data/raw/${season}-periods.json`;
const periodsFile = fs.existsSync(path.join(ROOT, periodsPath)) ? read(periodsPath) : null;

let realN = 0, realOt = 0, realOtKnown = 0;
for (const g of playable) {
  const m = Math.abs(g.home.pts - g.away.pts);
  if (!Number.isFinite(m) || m === 0) continue;         // a real final is never a tie
  realN++;
  real[Math.min(BANDS, m)]++;
  const per = periodsFile?.periods?.[g.id];
  // Period 0 is ESPN's marker for a game that never tipped, the same cancellations
  // tools/build_site_data.mjs filters on a missing box score. Two is regulation.
  if (Number.isFinite(per) && per >= 2) { realOtKnown++; if (per > 2) realOt++; }
}

const sim = new Array(BANDS + 1).fill(0);
let simN = 0, otN = 0, played = 0, skipped = 0;
skipped = games.length - playable.length;
const noLate = new Array(BANDS + 1).fill(0);
let noLateN = 0, noLateOt = 0;
const rand = makeRng(4);
for (const g of playable) {
  const A = rows.get(g.home.id), B = rows.get(g.away.id);
  played++;
  const m = matchup(A, B, g.neutral ? "neutral" : "A_home");
  for (let i = 0; i < simsPer; i++) {
    // the same matchup with the endgame rules switched off, so the page can show what they buy
    const q = playTracked(m, rand, i % 2 ? "A" : "B", { box: false, late: false });
    noLate[Math.min(BANDS, Math.abs(q.a - q.b))]++; noLateN++; if (q.ot) noLateOt++;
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
  simOvertimeRateNoLate: noLateOt / noLateN,
  realOvertimeRate: realOtKnown ? realOt / realOtKnown : null,
  realOvertimeGames: realOt,
  realOvertimeKnown: realOtKnown,
  margins: Array.from({ length: BANDS }, (_, i) => {
    const m = i + 1;
    return { margin: m, real: real[m] / realN, sim: sim[m] / simN, noLate: noLate[m] / noLateN };
  }),
  bands: [
    { name: "1 or 2 points", lo: 1, hi: 2 },
    { name: "3 to 5 points", lo: 3, hi: 5 },
    { name: "6 to 10 points", lo: 6, hi: 10 },
    { name: "11 or more", lo: 11, hi: BANDS },
  ].map((b) => ({ ...b, real: band(real, realN, b.lo, b.hi), sim: band(sim, simN, b.lo, b.hi),
                  noLate: band(noLate, noLateN, b.lo, b.hi) })),
};

out.sources = stamp([`data/seasons/${season}.json`, "data/calibration.json", `data/raw/${season}-games.json`, periodsPath]);
fs.writeFileSync(path.join(ROOT, "data/endgame.json"), `${JSON.stringify(out, null, 1)}\n`);

console.log(`${season}: ${realN.toLocaleString()} real games, ${simN.toLocaleString()} simulated`);
console.log(`(${skipped} games on file were left out of both sides: one team is not Division I)`);
console.log("margin band        real     core    with endgame   gap now");
for (const b of out.bands) {
  const g = (b.sim - b.real) * 100;
  console.log(`  ${b.name.padEnd(16)} ${(b.real * 100).toFixed(2)}%  ${(b.noLate * 100).toFixed(2)}%     ${(b.sim * 100).toFixed(2)}%        ${g >= 0 ? "+" : "\u2212"}${Math.abs(g).toFixed(2)}`);
}
const r = (b) => b[1] / b[0];
console.log(`\nthe shape the endgame makes: 3-5 against 1-2 is ${r([out.bands[0].real, out.bands[1].real]).toFixed(2)} in reality,`
  + ` ${r([out.bands[0].noLate, out.bands[1].noLate]).toFixed(2)} from the core, ${r([out.bands[0].sim, out.bands[1].sim]).toFixed(2)} with the endgame rules`);
console.log(`simulated overtime rate: ${(out.simOvertimeRateNoLate * 100).toFixed(2)}% from the core, ${(out.simOvertimeRate * 100).toFixed(2)}% with the endgame rules`);
if (out.realOvertimeRate === null) {
  console.log(`  (the real rate needs data/raw/${season}-periods.json: run tools/fetch_periods.mjs ${season})`);
} else {
  console.log(`  real overtime rate: ${(out.realOvertimeRate * 100).toFixed(2)}% (${out.realOvertimeGames.toLocaleString()} of ${out.realOvertimeKnown.toLocaleString()} games with a period count)`);
  console.log(`  the engine reaches overtime ${(out.realOvertimeRate / out.simOvertimeRate).toFixed(2)}x less often than the real game does`);
}
console.log("wrote data/endgame.json");
