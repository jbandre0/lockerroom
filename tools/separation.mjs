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
// WITH --variants IT ALSO MEASURES THE ROADS NOT TAKEN. Two numbers were quoted in the README, on
// the accuracy page and in two tool headers with nothing on file behind them: that a reversion
// rule strong enough to fix the margin histogram drags the slope to 1.39, and that correcting the
// turnover spread moves it from 0.99 to 1.05. Both are the justification for a deliberate refusal,
// which makes them exactly the claims this project is not allowed to assert from memory. --variants
// replays the season under each alternative and writes what it finds into data/separation.json,
// including a sweep of the reversion strength against the blowout band it is supposed to fix, so
// "strong enough to fix the histogram" is a measured setting rather than a recollection.
//
//   node tools/separation.mjs [season] [--sims N] [--late off] [--variants]

import fs from "node:fs";
import path from "node:path";
import { matchup, playTracked, makeRng } from "../js/engine-lr.js";
import { rowsFor } from "../js/model.js";
import { stamp } from "./lib/provenance.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const season = args.find((a) => /^\d{4}$/.test(a)) || "2026";
const SIMS = Number((args.find((a) => a.startsWith("--sims=")) || "--sims=16").split("=")[1]);
const LATE = args.includes("--late=off") ? false : undefined;
const VARIANTS = args.includes("--variants");

const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8"));
const S = read(`data/seasons/${season}.json`);
const cal = read("data/calibration.json");
const games = read(`data/raw/${season}-games.json`).games.filter((g) => g.final);
const rows = rowsFor(S.teams, cal, { hfa: S.hfa });

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const sd = (a) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))); };

/**
 * Replay the season once and read the separation off it.
 *
 * `rowsOf` is the row map to run (a variant may feed the engine a different calibration) and
 * `late` is the endgame/reversion options, exactly as js/engine-lr.js takes them. `blowout` comes
 * back alongside the slope because the reversion sweep needs both at once: the whole question is
 * what the slope costs at the strength that fixes the blowout band.
 */
function replay(rowsOf, late) {
  const pred = [], act = [], within = [];
  const rand = makeRng(11);
  let simBig = 0, simN = 0, realBig = 0, realN = 0;
  for (const g of games) {
    const A = rowsOf.get(g.home.id), B = rowsOf.get(g.away.id);
    if (!A || !B) continue;                                 // not a D-I v D-I game the model knows
    const m = matchup(A, B, g.neutral ? "neutral" : "A_home");
    let s = 0, s2 = 0;
    for (let i = 0; i < SIMS; i++) {
      const r = playTracked(m, rand, i % 2 ? "A" : "B", { box: false, late });
      const d = r.a - r.b; s += d; s2 += d * d;
      simN++; if (Math.abs(d) >= 11) simBig++;
    }
    const mu = s / SIMS;
    pred.push(mu); act.push(g.home.pts - g.away.pts);
    within.push(Math.max(0, s2 / SIMS - mu * mu) * (SIMS / Math.max(1, SIMS - 1)));
    const rd = Math.abs(g.home.pts - g.away.pts);
    if (rd > 0) { realN++; if (rd >= 11) realBig++; }
  }
  const mp = mean(pred), ma = mean(act);
  const slope = mean(pred.map((p, i) => (p - mp) * (act[i] - ma))) / sd(pred) ** 2;
  const residSd = sd(act.map((a, i) => a - pred[i]));
  const engineSd = Math.sqrt(mean(within));
  return {
    games: pred.length, slope, residSd, engineSd, excessNoise: engineSd / residSd - 1,
    predSd: sd(pred), actSd: sd(act),
    meanAbsReal: mean(act.map(Math.abs)), meanAbsPred: mean(pred.map(Math.abs)),
    blowoutSim: simBig / Math.max(1, simN), blowoutReal: realBig / Math.max(1, realN),
  };
}

const base = replay(rows, LATE);
const { slope, residSd, engineSd } = base;

const out = {
  season, built: new Date().toISOString(), sims: SIMS, games: base.games, late: LATE !== false,
  ...base,
};
delete out.blowoutSim; delete out.blowoutReal;
out.blowout = { sim: base.blowoutSim, real: base.blowoutReal };

console.log(`separation ${season}: ${base.games} games, ${SIMS} sims each, endgame rules ${out.late ? "on" : "off"}\n`);
console.log(`  slope of real on predicted   ${slope.toFixed(3)}   (1.000 = teams placed the right distance apart)`);
console.log(`  real spread around prediction${residSd.toFixed(2).padStart(7)} points`);
console.log(`  engine's own spread          ${engineSd.toFixed(2).padStart(7)} points`);
console.log(`  the engine invents           ${(100 * out.excessNoise).toFixed(1)}% more randomness than the game has`);
console.log(`\n  mean final margin: real ${out.meanAbsReal.toFixed(2)}, engine's expectation ${out.meanAbsPred.toFixed(2)}`);
console.log(`  games finishing 11+ apart: real ${(100 * base.blowoutReal).toFixed(1)}%, simulated ${(100 * base.blowoutSim).toFixed(1)}%`);

// ---- the roads not taken ------------------------------------------------------------------------
if (VARIANTS) {
  out.variants = {};
  const show = (key, label, why, r) => {
    out.variants[key] = { label, why, slope: r.slope, residSd: r.residSd, engineSd: r.engineSd,
      excessNoise: r.excessNoise, blowoutSim: r.blowoutSim };
    console.log(`  ${label.padEnd(34)} slope ${r.slope.toFixed(3)}   11+ ${(100 * r.blowoutSim).toFixed(1)}%   excess noise ${(100 * r.excessNoise).toFixed(0)}%`);
  };

  console.log(`\nvariants (real 11+ band is ${(100 * base.blowoutReal).toFixed(1)}%)\n`);
  show("baseline", "as shipped", "what the site runs", base);
  show("lateOff", "endgame and reversion off", "the pinned core alone", replay(rows, false));

  // THE REVERSION SWEEP. "Strong enough to fix the margin histogram" was never a setting anybody
  // wrote down, so sweep it: at each strength, what does the blowout band do and what does the
  // slope cost. revertMax is the share of the way each side is pulled toward the midpoint of the
  // pair at the widest margin; the shipped value is 0.55.
  for (const revertMax of [0.55, 0.70, 0.85, 0.95]) {
    show(`revert${String(Math.round(revertMax * 100))}`, `reversion at ${revertMax.toFixed(2)}`,
      "how far the two sides are pulled together once the game is decided",
      replay(rows, { revertMax }));
  }

  // THE TURNOVER CORRECTION tools/dispersion.mjs refuses by name. Its reason is a slope cost, so
  // the cost has to be on file. The gain is the one that tool would write, read from its own
  // output rather than typed in here.
  const D = fs.existsSync(path.join(ROOT, "data/dispersion.json")) ? read("data/dispersion.json") : null;
  const tov = D?.knobs?.tov;
  if (tov) {
    const gain = (cal.gain?.tov ?? 1) / tov.netRatio;
    const fixed = rowsFor(S.teams, { ...cal, gain: { ...cal.gain, tov: gain }, mu: { ...cal.mu, tov: tov.mu } },
      { hfa: S.hfa });
    show("tovCorrected", `turnover spread corrected (${gain.toFixed(3)})`,
      "the correction MARGIN_CRITICAL in tools/dispersion.mjs refuses, and what it would cost",
      replay(fixed, LATE));
  }
}

out.sources = stamp([`data/seasons/${season}.json`, "data/calibration.json", `data/raw/${season}-games.json`]);
fs.writeFileSync(path.join(ROOT, "data/separation.json"), JSON.stringify(out, null, 1));
console.log("\nwrote data/separation.json");
