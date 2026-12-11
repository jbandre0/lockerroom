// Does the engine put the right amount of randomness in a game?
//
// "It produces too many blowouts" is a symptom, and on its own it does not say whether the engine
// thinks teams are further apart than they are, or whether it thinks any one game is more of a
// coin toss than it is. Those are different defects with different fixes, and they are separable.
//
// Replay the real schedule. For each game take the engine's mean margin over N simulations as its
// prediction, and regress the real margin on it:
//
//   slope      1.00 means the engine places teams exactly the right distance apart. Below one it
//              over-separates them, above one it is too timid.
//   residual   the real spread of results around the engine's prediction. This is how random
//              basketball actually is, given everything the model knows.
//   engine sd  the spread of the engine's OWN simulations around its own prediction. This is how
//              random the engine thinks basketball is.
//
// If the engine's sd is bigger than the residual, the engine invents randomness, and that alone
// produces too many blowouts and too few single-digit games while leaving the predictions sound.
//
// Writes data/separation.json.
//
//   node tools/separation.mjs [season] [--sims N] [--late off]

import fs from "node:fs";
import path from "node:path";
import { matchup, playTracked, makeRng } from "../js/engine-lr.js";
import { rowsFor } from "../js/model.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const season = args.find((a) => /^\d{4}$/.test(a)) || "2026";
const SIMS = Number((args.find((a) => a.startsWith("--sims=")) || "--sims=16").split("=")[1]);
const LATE = args.includes("--late=off") ? false : undefined;

const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8"));
const S = read(`data/seasons/${season}.json`);
const cal = read("data/calibration.json");
const games = read(`data/raw/${season}-games.json`).games.filter((g) => g.final);
const rows = rowsFor(S.teams, cal, { hfa: S.hfa });

const pred = [], act = [], within = [];
const rand = makeRng(11);
for (const g of games) {
  const A = rows.get(g.home.id), B = rows.get(g.away.id);
  if (!A || !B) continue;                                   // not a D-I v D-I game the model knows
  const m = matchup(A, B, g.neutral ? "neutral" : "A_home");
  let s = 0, s2 = 0;
  for (let i = 0; i < SIMS; i++) {
    const r = playTracked(m, rand, i % 2 ? "A" : "B", { box: false, late: LATE });
    const d = r.a - r.b; s += d; s2 += d * d;
  }
  const mu = s / SIMS;
  pred.push(mu); act.push(g.home.pts - g.away.pts);
  within.push(Math.max(0, s2 / SIMS - mu * mu) * (SIMS / Math.max(1, SIMS - 1)));
}

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const sd = (a) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))); };
const mp = mean(pred), ma = mean(act);
const slope = mean(pred.map((p, i) => (p - mp) * (act[i] - ma))) / sd(pred) ** 2;
const residSd = sd(act.map((a, i) => a - pred[i]));
const engineSd = Math.sqrt(mean(within));

const out = {
  season, built: new Date().toISOString(), sims: SIMS, games: pred.length, late: LATE !== false,
  slope, residSd, engineSd, excessNoise: engineSd / residSd - 1,
  predSd: sd(pred), actSd: sd(act),
  meanAbsReal: mean(act.map(Math.abs)), meanAbsPred: mean(pred.map(Math.abs)),
};
fs.writeFileSync(path.join(ROOT, "data/separation.json"), JSON.stringify(out, null, 1));

console.log(`separation ${season}: ${pred.length} games, ${SIMS} sims each, endgame rules ${out.late ? "on" : "off"}\n`);
console.log(`  slope of real on predicted   ${slope.toFixed(3)}   (1.000 = teams placed the right distance apart)`);
console.log(`  real spread around prediction${residSd.toFixed(2).padStart(7)} points`);
console.log(`  engine's own spread          ${engineSd.toFixed(2).padStart(7)} points`);
console.log(`  the engine invents           ${(100 * out.excessNoise).toFixed(1)}% more randomness than the game has`);
console.log(`\n  mean final margin: real ${out.meanAbsReal.toFixed(2)}, engine's expectation ${out.meanAbsPred.toFixed(2)}`);
console.log("\nwrote data/separation.json");
