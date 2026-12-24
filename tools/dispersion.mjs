// Does the engine put teams the right distance apart?
//
// The calibration already checks that the simulated league average matches the real one, and it
// does, to a tenth of a per cent on every knob. That says nothing about spread. A model can hit
// the league average perfectly while making every team identical, or while making them twice as
// different from each other as real teams are.
//
// The obvious check - compare the spread of simulated team seasons against the spread of real
// team seasons - is the wrong one, and the accuracy page made that mistake for a while. A real
// team's season average is its skill plus a year of luck, so its spread is wider than skill. The
// right target is the real spread scaled down by how much of it is signal, which the season file
// already measures by splitting each team's games in half. Spearman-Brown turns the half-season
// reliability into the full-season one.
//
// With that target, the spread is three numbers, not two, and the difference matters:
//
//   input  / true   is the shrinkage in tools/aggregate.mjs. Too small and the model has thrown
//                   away real differences; too big and it has kept luck and called it skill.
//                   Measured on the column BEFORE any gain this tool wrote, or the measurement
//                   becomes a measurement of its own last answer. It did, and it oscillated.
//   sim    / input  is the ENGINE's gain. One means a knob arrives at the other end unchanged.
//                   Measured on the column AS FED, gain included, because that is what produced
//                   sim. These two denominators are different on purpose.
//   sim    / true   is what a reader of the site actually sees, and the product of the other two.
//
// Writes data/dispersion.json, and with --write puts the engine-gain corrections into
// data/calibration.json so js/model.js can undo them. Only knobs whose input spread is already
// right get a correction: a gain cannot fix an input that was too narrow before the engine saw it.
//
// And one knob that qualified is refused anyway. Narrowing the turnover spread fixed the turnover
// column and pushed tools/separation.mjs's slope from 0.99 to 1.05, because turnovers decide how
// many possessions each side gets and so how far apart the final scores land. A better box score
// is not worth a worse prediction, so MARGIN_CRITICAL below holds it out, by name and with that
// reason, rather than somebody quietly editing the number out of the calibration file.
//
//   node tools/dispersion.mjs [season] [--sims N] [--write]

import fs from "node:fs";
import path from "node:path";
import { matchup, playTracked, makeRng, IX } from "../js/engine-lr.js";
import { rowsFor } from "../js/model.js";
import { stamp } from "./lib/provenance.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const season = args.find((a) => /^\d{4}$/.test(a)) || "2026";
const SIMS = Number((args.find((a) => a.startsWith("--sims=")) || "--sims=8").split("=")[1]);
const WRITE = args.includes("--write");

/** Knobs that feed the final margin, where a spread correction costs more than it buys. */
const MARGIN_CRITICAL = {
  tov: "turnovers set how many possessions each side gets; correcting the spread moved the "
     + "separation slope from 0.99 to 1.05",
};

const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8"));
const S = read(`data/seasons/${season}.json`);
const cal = read("data/calibration.json");
const games = read(`data/raw/${season}-games.json`).games.filter((g) => g.final);
const rows = rowsFor(S.teams, cal, { hfa: S.hfa });
// The same rows with any gain this tool wrote previously taken back out. The engine is measured on
// `rows`, because that is what it is fed; the shrinkage in tools/aggregate.mjs is measured on
// `rowsRaw`, because that is what aggregate.mjs produced. See the note on `fed` and `raw` below.
const rowsRaw = rowsFor(S.teams, { ...cal, gain: {}, mu: {} }, { hfa: S.hfa });

// knob -> [engine row column, reliability key in the season file, how to read it off a sim box]
const KNOB = {
  tempo: ["TEMPO", "tempo", (b) => b.POSS],
  p2: ["2P%", "p2", (b) => (100 * (b.FGM - b.TPM)) / Math.max(1, b.FGA - b.TPA)],
  p3: ["3P%", "p3", (b) => (100 * b.TPM) / Math.max(1, b.TPA)],
  ft: ["FT%", "ft", (b) => (100 * b.FTM) / Math.max(1, b.FTA)],
  tov: ["TO", "tov", (b) => b.TO],
  stl: ["ST", "stl", (b) => b.ST],
  ftr: ["FTA/FGA", "ftr", (b) => b.FTA / Math.max(1, b.FGA)],
};

// ---- simulate the real schedule and total each team's box score -------------------------------
const tot = new Map(S.teams.map((t) => [t.id, { G: 0, FGM: 0, FGA: 0, TPM: 0, TPA: 0, FTM: 0, FTA: 0, TO: 0, ST: 0, POSS: 0 }]));
const rand = makeRng(17);
let played = 0;
for (const g of games) {
  const A = rows.get(g.home.id), B = rows.get(g.away.id);
  if (!A || !B) continue;
  played++;
  const m = matchup(A, B, g.neutral ? "neutral" : "A_home");
  for (let i = 0; i < SIMS; i++) {
    const r = playTracked(m, rand, i % 2 ? "A" : "B", { box: true });
    for (const [id, bx] of [[g.home.id, r.boxA], [g.away.id, r.boxB]]) {
      const t = tot.get(id); t.G++;
      for (const k of ["FGM", "FGA", "TPM", "TPA", "FTM", "FTA", "TO", "ST", "POSS"]) t[k] += bx[k];
    }
  }
}
const perGame = (t) => {
  const o = { ...t };
  for (const k of ["FGM", "FGA", "TPM", "TPA", "FTM", "FTA", "TO", "ST", "POSS"]) o[k] = t[k] / Math.max(1, t.G);
  return o;
};

const sd = (a) => { const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / a.length); };
const meanOf = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const spearmanBrown = (r) => (2 * r) / (1 + r);

// ---- the three spreads, per knob --------------------------------------------------------------
const out = {};
console.log(`dispersion ${season}: ${played} games, ${SIMS} sims each\n`);
console.log("knob    input      fed    true     sim      input/true  sim/fed  sim/true  verdict");
for (const [knob, [col, relKey, readBox]] of Object.entries(KNOB)) {
  const rel = S.reliability?.[relKey]?.rel?.off;
  const sp = cal.spread?.[{ tov: "to", stl: "st" }[knob] || knob];
  if (!(rel > 0) || !sp) { console.log(`  ${knob.padEnd(6)} (no reliability or no spread on file)`); continue; }
  // TWO INPUT SPREADS, NOT ONE, AND THE DIFFERENCE IS THE WHOLE BUG THIS FIXES.
  //
  // `fed` is the column as the engine received it on this run, gain and all, and it is the only
  // thing sdSim can be divided by to get the engine's gain. `raw` is the column as
  // tools/aggregate.mjs produced it, with any stored gain divided back out, and it is the only
  // thing that answers "is the shrinkage right", because that question is about aggregate.mjs and
  // has nothing to do with what this tool wrote last time.
  //
  // Reading both off `fed` is what made this tool disown its own work. Steals were corrected by
  // 0.57, which is exactly what the tool asked for; the narrowed column then measured at 0.61 of
  // true skill, which tripped the "input too narrow" gate, so `correctable` went false and the
  // next --write deleted the gain. Delete it and the ratio returns to 1.06, the gate passes, and
  // the gain goes back on. A tool whose verdict is a function of its own last answer oscillates
  // forever and the published state depends on how many times somebody ran it. Measured on
  // 2025-26: 1.1574 raw against 0.6612 fed, 1.062 against 0.607 of true skill.
  const fed = S.teams.map((t) => rows.get(t.id)[IX[col]]);
  const raw = S.teams.map((t) => rowsRaw.get(t.id)[IX[col]]);
  const sims = S.teams.map((t) => tot.get(t.id)).filter((t) => t.G > 0).map((t) => readBox(perGame(t)));
  const sdInput = sd(raw), sdFed = sd(fed), sdSim = sd(sims);
  const sdTrue = sp.sdReal * Math.sqrt(spearmanBrown(rel));
  const engineGain = sdSim / sdFed, inputRatio = sdInput / sdTrue;
  // A gain correction is only honest where the input spread is already right. 10% is the slack:
  // below that the input is close enough that what is left is the engine's doing.
  const correctable = Math.abs(inputRatio - 1) < 0.10 && Math.abs(engineGain - 1) >= 0.05
    && !MARGIN_CRITICAL[knob];
  out[knob] = {
    sdInput, sdFed, sdTrue, sdSim, inputRatio, fedRatio: sdFed / sdTrue,
    engineGain, netRatio: sdSim / sdTrue,
    mu: meanOf(raw), correctable,
    verdict: correctable ? (engineGain > 1 ? "engine amplifies" : "engine compresses")
      : MARGIN_CRITICAL[knob] && Math.abs(engineGain - 1) >= 0.05 ? "engine amplifies, correction refused"
        : Math.abs(inputRatio - 1) >= 0.10 ? (inputRatio < 1 ? "input too narrow" : "input too wide")
          : "within tolerance",
  };
  const o = out[knob];
  console.log(`  ${knob.padEnd(6)} ${sdInput.toFixed(3).padStart(7)} ${sdFed.toFixed(3).padStart(7)} ${sdTrue.toFixed(3).padStart(7)} ${sdSim.toFixed(3).padStart(7)}`
    + ` ${inputRatio.toFixed(2).padStart(11)} ${engineGain.toFixed(2).padStart(8)} ${o.netRatio.toFixed(2).padStart(9)}  ${o.verdict}`);
}

// Two large errors that happen to cancel are worth naming: they will not stay cancelled.
for (const [k, o] of Object.entries(out)) {
  if (MARGIN_CRITICAL[k] && Math.abs(o.engineGain - 1) >= 0.05) {
    console.log(`\n  REFUSED: ${k} would take a gain of ${(1 / o.engineGain).toFixed(2)}, but ${MARGIN_CRITICAL[k]}.`);
  }
  if (Math.abs(o.netRatio - 1) < 0.08 && (Math.abs(o.inputRatio - 1) > 0.25 || Math.abs(o.engineGain - 1) > 0.25)) {
    console.log(`\n  NOTE: ${k} looks right end to end (${o.netRatio.toFixed(2)}) only because an input spread of `
      + `${o.inputRatio.toFixed(2)} and an engine gain of ${o.engineGain.toFixed(2)} cancel. Neither is right on its own.`);
  }
}

// `out` is the per-knob map; the stamp belongs on the file, not inside knobs.
fs.writeFileSync(path.join(ROOT, "data/dispersion.json"),
  JSON.stringify({
    season, built: new Date().toISOString(), sims: SIMS, games: played, knobs: out,
    sources: stamp([`data/seasons/${season}.json`, "data/calibration.json"]),
  }, null, 1));
console.log("\nwrote data/dispersion.json");

if (WRITE) {
  cal.gain = cal.gain || {};
  cal.mu = cal.mu || {};
  const applied = [];
  for (const [knob, o] of Object.entries(out)) {
    if (!o.correctable) {
      if (cal.gain[knob] != null) console.log(`  ${knob}: gain removed (${o.verdict})`);
      delete cal.gain[knob]; delete cal.mu[knob]; continue;
    }
    // Compose with whatever gain is already on file, because sdSim was produced WITH it. Divide by
    // the END-TO-END ratio, not by the engine's gain: the target is sim == true, and sim/true is
    // the only one of the three ratios that measures the distance left to it. Dividing by
    // sim/fed assumes the column arriving at the engine was already the right width, which is true
    // on the first pass (no gain on file) and false on every pass after it, so the second run
    // overshot - steals would have gone from 0.571 to 0.264 chasing a target they were already
    // within 31% of. Inside the `correctable` gate the input spread is right to within 10%, so the
    // two divisors agree on the first pass and this one keeps converging afterwards.
    const prior = cal.gain[knob] ?? 1;
    cal.gain[knob] = prior / o.netRatio;
    cal.mu[knob] = o.mu;
    applied.push(`${knob} ${cal.gain[knob].toFixed(3)}`);
  }
  fs.writeFileSync(path.join(ROOT, "data/calibration.json"), JSON.stringify(cal, null, 1));
  console.log(`wrote gains into data/calibration.json: ${applied.join(", ") || "none"}`);
  console.log("re-run tools/build_site_data.mjs, then this tool again to check the correction landed.");
}
