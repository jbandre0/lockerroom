// Fit the engine's inputs to reality, then write data/calibration.json.
//
//   node tools/calibrate.mjs 2026 [--iters 5] [--sims 24]
//
// THE PROBLEM. The engine turns an input line into games, and that map is not the identity. Give
// it a team that shoots 36% from three and the simulated team shoots something else, because the
// branch structure also routes rebounds, fouls and pace through the same possessions. So the input
// that makes the engine behave like the real team has to be solved for, not read off a stat sheet.
//
// THE METHOD. Replay the real season inside the engine: every real game, real venue, both teams
// built from their adjusted lines. Total the simulated box lines and compare them to the real
// ones. Where the simulated league shoots 1.2% worse than the real league, push that input up by
// 1.2% over the slope that tools/jacobian.mjs measured. Repeat until it settles.
//
// ONLY THE EIGHT KNOBS ARE TUNED (js/model.js KNOBS). Points, efficiency, eFG% and rebound share
// are emergent: nothing tunes them, and the report below says plainly how far off they land. That
// is the honest reading of how well this possession model fits real basketball.
//
// WHY LEAGUE-LEVEL AND NOT PER TEAM. A per-team correction would fit each team's 30-odd games
// including their noise, and would flatter the season it was fitted to. One correction per stat,
// shared by all 364 teams, cannot launder noise: it can only remove a systematic bias in the
// engine's transfer function. Per-team accuracy is then measured on games the fit never saw
// (tools/backtest.mjs).

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { matchup, playTracked, makeRng, IX } from "../js/engine-lr.js";
import { rowFor, rowsFor, KNOBS, EMERGENT } from "../js/model.js";

const args = process.argv.slice(2);
const season = Number(args.find((a) => /^\d{4}$/.test(a)) || 2026);
const flag = (n, d) => { const i = args.indexOf(`--${n}`); return i < 0 ? d : Number(args[i + 1]); };
const ITERS = flag("iters", 5);
const SIMS = flag("sims", 24);

const S = JSON.parse(readFileSync(`data/seasons/${season}.json`, "utf8"));
const byId = new Map(S.teams.map((t) => [t.id, t]));
const { games } = JSON.parse(readFileSync(`data/raw/${season}-games.json`, "utf8"));
const box = JSON.parse(readFileSync(`data/raw/${season}-box.json`, "utf8"));
const F = Object.fromEntries(["PTS", "FGM", "FGA", "TPM", "TPA", "FTM", "FTA", "OR", "DR", "TO", "ST", "BL", "PF"].map((k, i) => [k, i]));

const sched = [];
for (const g of games) {
  const b = box[g.id];
  if (!b || !g.final || !byId.has(g.home.id) || !byId.has(g.away.id)) continue;
  sched.push({ home: g.home.id, away: g.away.id, neutral: g.neutral, h: b.h, a: b.a });
}
console.log(`calibrating on ${sched.length} games of season ${season}, ${SIMS} sims each, ${ITERS} passes\n`);

const poss = (l) => (l[F.FGA] - l[F.OR]) + l[F.TO] + 0.437 * l[F.FTA];
const blank = () => ({ G: 0, PTS: 0, FGA: 0, FGM: 0, TPA: 0, TPM: 0, FTA: 0, FTM: 0, OR: 0, DR: 0, TO: 0, ST: 0, POSS: 0 });
const add = (t, pts, b) => {
  t.G++; t.PTS += pts; t.FGA += b.FGA; t.FGM += b.FGM; t.TPA += b.TPA; t.TPM += b.TPM;
  t.FTA += b.FTA; t.FTM += b.FTM; t.OR += b.OR; t.DR += b.DR; t.TO += b.TO; t.ST += b.ST; t.POSS += b.POSS;
};
const summary = (t) => ({
  pts: t.PTS / t.G, tempo: t.POSS / t.G, ppp: t.PTS / t.POSS,
  p2: ((t.FGM - t.TPM) / (t.FGA - t.TPA)) * 100, p3: (t.TPM / t.TPA) * 100, ft: (t.FTM / t.FTA) * 100,
  efg: ((t.FGM + 0.5 * t.TPM) / t.FGA) * 100, tpr: t.TPA / t.FGA, ftr: t.FTA / t.FGA,
  orb: t.OR / (t.OR + t.DR), to: t.TO / t.G, st: t.ST / t.G, fga: t.FGA / t.G, dr: t.DR / t.G,
  or: t.OR / t.G,
});

// ---- the real league, and every real team -------------------------------------------------------
const realLeague = blank();
const realTeam = new Map(S.teams.map((t) => [t.id, blank()]));
for (const g of sched) {
  add(realLeague, g.h[F.PTS], lineOf(g.h)); add(realLeague, g.a[F.PTS], lineOf(g.a));
  add(realTeam.get(g.home), g.h[F.PTS], lineOf(g.h));
  add(realTeam.get(g.away), g.a[F.PTS], lineOf(g.a));
}
function lineOf(l) {
  return { FGA: l[F.FGA], FGM: l[F.FGM], TPA: l[F.TPA], TPM: l[F.TPM], FTA: l[F.FTA], FTM: l[F.FTM], OR: l[F.OR], DR: l[F.DR], TO: l[F.TO], ST: l[F.ST], POSS: poss(l) };
}
const REAL = summary(realLeague);

/** Replay the season. Returns the league summary and, optionally, per-team totals. */
function replay(cal, { sims = SIMS, seed = 12345, perTeam = false } = {}) {
  const rows = rowsFor(S.teams, cal, { hfa: S.hfa });
  const league = blank();
  const team = perTeam ? new Map(S.teams.map((t) => [t.id, blank()])) : null;
  const rand = makeRng(seed);
  for (const g of sched) {
    const m = matchup(rows.get(g.home), rows.get(g.away), g.neutral ? "neutral" : "A_home");
    for (let s = 0; s < sims; s++) {
      const r = playTracked(m, rand, s % 2 ? "A" : "B");
      add(league, r.a, r.boxA); add(league, r.b, r.boxB);
      if (team) { add(team.get(g.home), r.a, r.boxA); add(team.get(g.away), r.b, r.boxB); }
    }
  }
  return { league: summary(league), team };
}

// ---- step 1: the three-point threshold line -----------------------------------------------------
console.log("measuring the three-point threshold...");
const slice = sched.filter((_, i) => i % 7 === 0);
function tprAt(z3) {
  const rows = new Map(S.teams.map((t) => { const r = rowFor(t, null, { hfa: S.hfa }); r[IX.Z3] = z3; return [t.id, r]; }));
  let TPA = 0, FGA = 0;
  const rand = makeRng(999);
  for (const g of slice) {
    const m = matchup(rows.get(g.home), rows.get(g.away), g.neutral ? "neutral" : "A_home");
    for (let s = 0; s < 8; s++) {
      const r = playTracked(m, rand, s % 2 ? "A" : "B");
      TPA += r.boxA.TPA + r.boxB.TPA; FGA += r.boxA.FGA + r.boxB.FGA;
    }
  }
  return TPA / FGA;
}
const probes = [2600, 3600, 4600, 5600, 6400].map((z) => ({ z, tpr: tprAt(z) }));
for (const p of probes) console.log(`  z3 ${p.z} -> 3PA/FGA ${p.tpr.toFixed(4)}`);
const mx = probes.reduce((s, p) => s + p.tpr, 0) / probes.length, my = probes.reduce((s, p) => s + p.z, 0) / probes.length;
let sxy = 0, sxx = 0;
for (const p of probes) { sxy += (p.tpr - mx) * (p.z - my); sxx += (p.tpr - mx) ** 2; }
const z3a = sxy / sxx, z3b = my - z3a * mx;
const z3 = { a: z3a, b: z3b, rms: Math.sqrt(probes.reduce((s, p) => s + (z3a * p.tpr + z3b - p.z) ** 2, 0) / probes.length), probes };
console.log(`  z3 = ${z3a.toFixed(0)} * (3PA/FGA) ${z3b < 0 ? "-" : "+"} ${Math.abs(z3b).toFixed(0)}   (rms ${z3.rms.toFixed(0)})\n`);

// ---- step 2: slopes for the eight knobs ----------------------------------------------------------
const NUDGE = { tempo: 2.5, p2: 2.5, p3: 2.5, ft: 2.5, tov: 1, stl: 1, ftr: 0.04, tpr: 0.05, orpg: 1.5 };
console.log("measuring knob slopes...");
const base = replay({ corr: {}, z3 }, { sims: 10, seed: 777 }).league;
const slope = {};
for (const knob of Object.keys(KNOBS)) {
  const d = NUDGE[knob], out = KNOBS[knob];
  const up = replay({ corr: { [knob]: d }, z3 }, { sims: 10, seed: 777 }).league;
  const s = (up[out] - base[out]) / d;
  slope[knob] = Math.abs(s) < 0.05 ? 1 : s;
  console.log(`  ${knob.padEnd(6)} +${String(d).padEnd(5)} -> ${out.padEnd(6)} ${(up[out] - base[out] >= 0 ? "+" : "")}${(up[out] - base[out]).toFixed(4)}   slope ${slope[knob].toFixed(3)}`);
}

// ---- step 3: the fixed point ---------------------------------------------------------------------
console.log("\nclosing the loop...");
const corr = {};
const DAMP = 0.75;
for (let it = 1; it <= ITERS; it++) {
  const sim = replay({ corr, z3 }).league;
  let worst = 0, worstKey = "";
  for (const knob of Object.keys(KNOBS)) {
    const out = KNOBS[knob], err = REAL[out] - sim[out];
    corr[knob] = (corr[knob] || 0) + DAMP * err / slope[knob];
    const rel = Math.abs(err / Math.max(1e-9, REAL[out]));
    if (rel > worst) { worst = rel; worstKey = out; }
  }
  console.log(`  pass ${it}: tempo ${sim.tempo.toFixed(2)}/${REAL.tempo.toFixed(2)}  2P% ${sim.p2.toFixed(2)}/${REAL.p2.toFixed(2)}  3P% ${sim.p3.toFixed(2)}/${REAL.p3.toFixed(2)}  FT% ${sim.ft.toFixed(2)}/${REAL.ft.toFixed(2)}  TO ${sim.to.toFixed(2)}/${REAL.to.toFixed(2)}  ST ${sim.st.toFixed(2)}/${REAL.st.toFixed(2)}  FTr ${sim.ftr.toFixed(3)}/${REAL.ftr.toFixed(3)}  3PAr ${sim.tpr.toFixed(3)}/${REAL.tpr.toFixed(3)}   worst ${worstKey} ${(worst * 100).toFixed(2)}%`);
}

// ---- the report ----------------------------------------------------------------------------------
const fin = replay({ corr, z3 }, { sims: Math.max(SIMS, 32), seed: 4242, perTeam: true });
const final = fin.league;

console.log("\nKNOBS (tuned) - simulated league vs real:");
const check = {};
for (const knob of Object.keys(KNOBS)) {
  const out = KNOBS[knob];
  const pct = 100 * (final[out] - REAL[out]) / REAL[out];
  check[out] = { real: REAL[out], sim: final[out], pctErr: pct, tuned: true };
  console.log(`  ${out.padEnd(6)} real ${REAL[out].toFixed(4).padStart(9)}  sim ${final[out].toFixed(4).padStart(9)}  ${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`);
}
console.log("\nEMERGENT (never tuned) - what the possession model produces by itself:");
for (const out of EMERGENT) {
  const pct = 100 * (final[out] - REAL[out]) / REAL[out];
  check[out] = { real: REAL[out], sim: final[out], pctErr: pct, tuned: false };
  console.log(`  ${out.padEnd(6)} real ${REAL[out].toFixed(4).padStart(9)}  sim ${final[out].toFixed(4).padStart(9)}  ${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`);
}

// per-team spread: does the model tell teams apart, not just hit the league average?
console.log("\nper-team agreement (does it tell the 364 teams apart?):");
const spread = {};
for (const out of ["pts", "tempo", "p3", "p2", "ft", "to", "st", "tpr", "ftr", "efg", "ppp"]) {
  const xs = [], ys = [];
  for (const t of S.teams) {
    const r = realTeam.get(t.id), s = fin.team.get(t.id);
    if (!r?.G || !s?.G) continue;
    xs.push(summary(r)[out]); ys.push(summary(s)[out]);
  }
  const c = corrOf(xs, ys), sdR = sd(xs), sdS = sd(ys);
  spread[out] = { r: c, sdReal: sdR, sdSim: sdS };
  console.log(`  ${out.padEnd(6)} correlation ${c.toFixed(3)}   spread real ${sdR.toFixed(3)} vs sim ${sdS.toFixed(3)} (${(100 * sdS / sdR - 100 >= 0 ? "+" : "")}${(100 * sdS / sdR - 100).toFixed(0)}%)`);
}

// CARRY THE SPREAD CORRECTIONS FORWARD. This tool fits `corr`, the level correction, and used to
// write a brand new object, which silently dropped `gain` and `mu` - the SPREAD corrections, which
// tools/dispersion.mjs --write fits separately and which js/model.js reads from the same file.
// Following the rebuild order in README.md therefore removed the steal gain and left the accuracy
// page claiming a correction that was no longer applied. It failed loudly, because
// tests/engine-lr.test.mjs asserts the gain is on file, but a rebuild should not need a second
// tool run to get back to a passing suite.
//
// They are two different fits of two different things, so a refit of one must not clear the other.
// To change a gain, run tools/dispersion.mjs --write; it owns these two keys and is the only
// thing that writes them.
const prev = existsSync("data/calibration.json")
  ? JSON.parse(readFileSync("data/calibration.json", "utf8")) : {};
const gain = prev.gain || {}, mu = prev.mu || {};
const kept = Object.keys(gain);
console.log(kept.length
  ? `\ncarrying forward the spread corrections from tools/dispersion.mjs: ${kept.map((k) => `${k} ${gain[k].toFixed(3)}`).join(", ")}`
  : "\nno spread corrections on file to carry forward (tools/dispersion.mjs --write writes them)");

const cal = { season, built: new Date().toISOString(), iters: ITERS, sims: SIMS, damp: DAMP, hfa: S.hfa, corr, slope, z3, gain, mu, league: REAL, check, spread };
writeFileSync("data/calibration.json", JSON.stringify(cal, null, 1));
console.log("wrote data/calibration.json");

function sd(a) { const m = a.reduce((s, v) => s + v, 0) / a.length; return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length); }
function corrOf(a, b) {
  const ma = a.reduce((s, v) => s + v, 0) / a.length, mb = b.reduce((s, v) => s + v, 0) / b.length;
  let n = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) { n += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
  return n / Math.sqrt(da * db);
}
