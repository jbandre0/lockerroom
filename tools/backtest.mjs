// Measure the model against real games it was never shown.
//
//   node tools/backtest.mjs 2026 [--sims 1500] [--step 14] [--start 2026-01-01]
//
// WALK FORWARD, NEVER BACKWARD. The model is rebuilt at a series of cutoff dates using only games
// played BEFORE that date, then asked about the games in the window that follows. Nothing a
// prediction is scored on was available when it was made: no team's rating, no adjusted stat and
// no reliability estimate. Scoring a model on the season it was fitted to is the standard way to
// produce impressive and meaningless numbers, so it is not done here.
//
// TWO BASELINES, because "73% accurate" means nothing on its own:
//   home      pick the home team every time. The bar any model must clear.
//   rating    the ratings alone through a logistic, with no possession simulation at all, its
//             scale fitted on pre-cutoff games only. This is the honest question: does simulating
//             40,000 possession-by-possession games beat simply subtracting two numbers?
//
// Writes data/accuracy.json, which the site's Accuracy page reads. Everything on that page comes
// from this run, including the parts that are unflattering.

import { readFileSync, writeFileSync } from "node:fs";
import { buildSeason, teamGames, F } from "./lib/season.mjs";
import { stamp } from "./lib/provenance.mjs";
import { matchup, playTracked, makeRng } from "../js/engine-lr.js";
import { rowFor } from "../js/model.js";

const args = process.argv.slice(2);
const season = Number(args.find((a) => /^\d{4}$/.test(a)) || 2026);
const flag = (n, d) => { const i = args.indexOf(`--${n}`); return i < 0 ? d : args[i + 1]; };
const SIMS = Number(flag("sims", 1500));
const STEP = Number(flag("step", 14));
const START = flag("start", null);

const teams = JSON.parse(readFileSync("data/raw/teams.json", "utf8"));
const byId = new Map(teams.map((t) => [t.id, t]));
const { games } = JSON.parse(readFileSync(`data/raw/${season}-games.json`, "utf8"));
const box = JSON.parse(readFileSync(`data/raw/${season}-box.json`, "utf8"));
const cal = JSON.parse(readFileSync("data/calibration.json", "utf8"));

const playable = games
  .filter((g) => g.final && box[g.id] && byId.has(g.home.id) && byId.has(g.away.id) && g.home.id !== g.away.id)
  .sort((a, b) => (a.date < b.date ? -1 : 1));
const allRows = teamGames({ games, box, byId });

// cutoffs: every STEP days, from the first date where teams average 10+ games
const dates = [...new Set(playable.map((g) => g.date))].sort();
let firstCut = START;
if (!firstCut) {
  const nTeams = new Set(allRows.map((r) => r.off)).size || 364;
  for (const d of dates) {
    const perTeam = allRows.filter((r) => r.date < d).length / nTeams;   // one row per team per game
    if (perTeam >= Number(flag("minper", 8))) { firstCut = d; break; }
  }
}
const cutoffs = [];
for (let i = 0; i < dates.length; i++) {
  if (dates[i] < firstCut) continue;
  if (!cutoffs.length || daysBetween(cutoffs[cutoffs.length - 1], dates[i]) >= STEP) cutoffs.push(dates[i]);
}
console.log(`backtest ${season}: ${playable.length} games, first cutoff ${firstCut}, ${cutoffs.length} cutoffs, ${SIMS} sims per game`);

const preds = [];
for (let c = 0; c < cutoffs.length; c++) {
  const cut = cutoffs[c];
  const end = cutoffs[c + 1] || "9999-99-99";
  const window = playable.filter((g) => g.date >= cut && g.date < end);
  if (!window.length) continue;

  const past = allRows.filter((r) => r.date < cut);
  const S = buildSeason({ teams, rows: past, season, reliability: null, prior: null, minGames: 4 });
  if (!S) continue;
  const tById = new Map(S.teams.map((t) => [t.id, t]));
  const rows = new Map(S.teams.map((t) => [t.id, rowFor(t, cal, { hfa: S.hfa })]));

  // the rating-only baseline, scale fitted on pre-cutoff games alone
  const scale = fitLogisticScale(past, tById, S.hfa);

  const rand = makeRng(20260000 + c);
  let used = 0;
  for (const g of window) {
    const H = tById.get(g.home.id), A = tById.get(g.away.id);
    if (!H || !A) continue;
    const rowH = rows.get(g.home.id), rowA = rows.get(g.away.id);
    const m = matchup(rowH, rowA, g.neutral ? "neutral" : "A_home");
    let wins = 0, ties = 0, sm = 0, st = 0;
    for (let s = 0; s < SIMS; s++) {
      const r = playTracked(m, rand, s % 2 ? "A" : "B", { box: false });
      if (r.a > r.b) wins++; else if (r.a === r.b) ties++;
      sm += r.a - r.b; st += r.a + r.b;
    }
    const edge = H.rating - A.rating + (g.neutral ? 0 : S.hfa);
    preds.push({
      date: g.date, cut,
      p: (wins + 0.5 * ties) / SIMS,
      margin: sm / SIMS,
      total: st / SIMS,
      pRating: 1 / (1 + Math.exp(-edge / scale)),
      marginRating: edge,
      actMargin: g.home.pts - g.away.pts,
      actTotal: g.home.pts + g.away.pts,
      homeWon: g.home.pts > g.away.pts ? 1 : 0,
      neutral: g.neutral,
      gh: H.G, ga: A.G,
    });
    used++;
  }
  console.log(`  ${cut} -> ${end === "9999-99-99" ? "end" : end}: ${used} games predicted from ${(past.length / 2).toLocaleString()} prior games (hfa ${S.hfa.toFixed(2)}, scale ${scale.toFixed(2)})`);
}

console.log(`\n${preds.length} predictions, all out of sample\n`);

// ---- metrics -------------------------------------------------------------------------------------
const ev = (pick, pname, mname) => {
  const n = preds.length;
  let hit = 0, brier = 0, ll = 0, mae = 0, rmse = 0, bias = 0;
  for (const d of preds) {
    const p = Math.min(1 - 1e-9, Math.max(1e-9, d[pname]));
    const y = d.homeWon;
    if ((p >= 0.5 ? 1 : 0) === y) hit++;
    brier += (p - y) ** 2;
    ll += -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
    if (mname) {
      const e = d[mname] - d.actMargin;
      mae += Math.abs(e); rmse += e * e; bias += e;
    }
  }
  return { name: pick, n, acc: hit / n, brier: brier / n, logloss: ll / n, marginMAE: mname ? mae / n : null, marginRMSE: mname ? Math.sqrt(rmse / n) : null, marginBias: mname ? bias / n : null };
};
const engine = ev("engine (40k possessions)", "p", "margin");
const ratingOnly = ev("rating + logistic", "pRating", "marginRating");
const homeAlways = (() => {
  let hit = 0, brier = 0, ll = 0;
  const base = preds.filter((d) => !d.neutral);
  const rate = base.reduce((s, d) => s + d.homeWon, 0) / Math.max(1, base.length);
  for (const d of preds) {
    const p = d.neutral ? 0.5 : rate, y = d.homeWon;
    if ((p >= 0.5 ? 1 : 0) === y) hit++;
    brier += (p - y) ** 2;
    ll += -(y * Math.log(Math.max(1e-9, p)) + (1 - y) * Math.log(Math.max(1e-9, 1 - p)));
  }
  return { name: `home team always (${(rate * 100).toFixed(1)}% of home games won)`, n: preds.length, acc: hit / preds.length, brier: brier / preds.length, logloss: ll / preds.length, marginMAE: null, marginRMSE: null, marginBias: null };
})();

const pad = (s, w) => String(s).padEnd(w);
console.log(`${pad("model", 34)} ${pad("acc", 8)} ${pad("Brier", 8)} ${pad("logloss", 9)} ${pad("marginMAE", 10)} ${pad("RMSE", 8)} bias`);
for (const m of [engine, ratingOnly, homeAlways]) {
  console.log(`${pad(m.name, 34)} ${pad((m.acc * 100).toFixed(2) + "%", 8)} ${pad(m.brier.toFixed(4), 8)} ${pad(m.logloss.toFixed(4), 9)} ${pad(m.marginMAE?.toFixed(2) ?? "-", 10)} ${pad(m.marginRMSE?.toFixed(2) ?? "-", 8)} ${m.marginBias?.toFixed(2) ?? "-"}`);
}

// totals
let tMae = 0, tBias = 0, tRmse = 0;
for (const d of preds) { const e = d.total - d.actTotal; tMae += Math.abs(e); tBias += e; tRmse += e * e; }
const totals = { mae: tMae / preds.length, bias: tBias / preds.length, rmse: Math.sqrt(tRmse / preds.length) };
console.log(`\ntotal points: MAE ${totals.mae.toFixed(2)}, RMSE ${totals.rmse.toFixed(2)}, bias ${totals.bias >= 0 ? "+" : ""}${totals.bias.toFixed(2)} (positive = the model scores games too high)`);

// calibration
console.log("\ncalibration (is a stated 70% really 70%?):");
const bins = [];
for (let lo = 0; lo < 100; lo += 10) {
  const b = preds.filter((d) => { const q = Math.max(d.p, 1 - d.p) * 100; return q >= lo && q < lo + 10; });
  if (b.length < 20) continue;
  const said = b.reduce((s, d) => s + Math.max(d.p, 1 - d.p), 0) / b.length;
  const got = b.reduce((s, d) => s + ((d.p >= 0.5) === (d.homeWon === 1) ? 1 : 0), 0) / b.length;
  bins.push({ lo, hi: lo + 10, n: b.length, said, got });
  const bar = "#".repeat(Math.round(got * 40));
  console.log(`  said ${(said * 100).toFixed(1)}%  actually ${(got * 100).toFixed(1)}%  (${String(b.length).padStart(4)} games) ${bar}`);
}

// upsets: does it see them coming?
const dogs = preds.filter((d) => Math.max(d.p, 1 - d.p) >= 0.8);
const dogWins = dogs.filter((d) => (d.p >= 0.5) !== (d.homeWon === 1)).length;
// The baseline this should be read against is NOT 20%. "At least 80% sure" is a bucket whose
// average stated probability is a good deal higher than 80, so the upset rate it predicts for
// itself is 1 minus that average, not 0.20. The page compared the observed rate to 20% and called
// a near-exact match "roughly" right, which undersold it in both directions.
const dogSaid = dogs.reduce((s, d) => s + Math.max(d.p, 1 - d.p), 0) / Math.max(1, dogs.length);
console.log(`\nwhen the model was 80%+ sure: ${dogs.length} games, the underdog won ${dogWins} (${(100 * dogWins / dogs.length).toFixed(1)}%)`);
console.log(`  it said ${(100 * dogSaid).toFixed(1)}% on average across those games, so it predicted ${(100 * (1 - dogSaid)).toFixed(1)}% upsets`);

// March, and neutral floors, are the actual use case: report them on their own.
const subset = (name, keep) => {
  const s = preds.filter(keep);
  if (s.length < 25) return null;
  let hit = 0, brier = 0, mae = 0, tb = 0;
  for (const d of s) {
    if ((d.p >= 0.5 ? 1 : 0) === d.homeWon) hit++;
    brier += (d.p - d.homeWon) ** 2;
    mae += Math.abs(d.margin - d.actMargin);
    tb += d.total - d.actTotal;
  }
  return { name, n: s.length, acc: hit / s.length, brier: brier / s.length, marginMAE: mae / s.length, totalBias: tb / s.length };
};
const slices = [
  subset("neutral floor", (d) => d.neutral),
  subset("home or away", (d) => !d.neutral),
  subset("March (tournaments)", (d) => d.date >= `${season}-03-01`),
  subset("close on paper (model 40-60%)", (d) => d.p > 0.4 && d.p < 0.6),
  subset("lopsided on paper (model 85%+)", (d) => Math.max(d.p, 1 - d.p) >= 0.85),
].filter(Boolean);
console.log("\nby situation:");
for (const s of slices) {
  console.log(`  ${s.name.padEnd(32)} ${String(s.n).padStart(5)} games  acc ${(s.acc * 100).toFixed(1)}%  Brier ${s.brier.toFixed(4)}  marginMAE ${s.marginMAE.toFixed(2)}  totalBias ${s.totalBias >= 0 ? "+" : ""}${s.totalBias.toFixed(2)}`);
}

// A FINGERPRINT OF THE MODEL THIS WAS MEASURED ON. The published accuracy.json was once built
// before tools/dispersion.mjs --write put `gain.stl` into data/calibration.json, and was never
// rebuilt afterwards: the site went on quoting an out-of-sample record belonging to a model that
// no longer existed. Nothing announced it, because a stale accuracy file looks exactly like a
// fresh one. Recording what the engine was calibrated to at measurement time makes the staleness
// a test failure (tests/data.test.mjs) instead of an invisible one.
const calFingerprint = {
  built: cal.built ?? null,
  gain: Object.fromEntries(Object.entries(cal.gain || {}).map(([k, v]) => [k, Number(v.toFixed(9))])),
  mu: Object.fromEntries(Object.entries(cal.mu || {}).map(([k, v]) => [k, Number(v.toFixed(9))])),
};

const out = {
  season, built: new Date().toISOString(), sims: SIMS, step: STEP, slices,
  calibration_used: calFingerprint,
  sources: stamp([`data/seasons/${season}.json`, "data/calibration.json", `data/raw/${season}-games.json`, `data/raw/${season}-box.json`]),
  firstCutoff: firstCut, cutoffs: cutoffs.length, n: preds.length,
  models: { engine, ratingOnly, homeAlways }, totals, calibration: bins,
  highConfidence: { n: dogs.length, upsets: dogWins, rate: dogWins / Math.max(1, dogs.length),
    said: dogSaid, expected: 1 - dogSaid },
  byMonth: byMonth(),
};
writeFileSync("data/accuracy.json", JSON.stringify(out, null, 1));
console.log("\nwrote data/accuracy.json");

function byMonth() {
  const m = new Map();
  for (const d of preds) {
    const k = d.date.slice(0, 7);
    if (!m.has(k)) m.set(k, { month: k, n: 0, hit: 0, brier: 0, mae: 0 });
    const b = m.get(k);
    b.n++;
    if ((d.p >= 0.5 ? 1 : 0) === d.homeWon) b.hit++;
    b.brier += (d.p - d.homeWon) ** 2;
    b.mae += Math.abs(d.margin - d.actMargin);
  }
  return [...m.values()].map((b) => ({ month: b.month, n: b.n, acc: b.hit / b.n, brier: b.brier / b.n, marginMAE: b.mae / b.n })).sort((a, b) => (a.month < b.month ? -1 : 1));
}

/**
 * Logistic scale s in p = 1/(1+exp(-edge/s)), fitted on pre-cutoff games only, by scanning s and
 * taking the lowest log loss. A Newton solve was tried first and walked straight into the clamp,
 * which quietly crippled the baseline and flattered the engine; a scan cannot fail that way.
 */
function fitLogisticScale(past, tById, hfa) {
  const pts = [];
  for (const r of past) {
    if (r.venue === -1) continue;
    const H = tById.get(r.off), A = tById.get(r.def);
    if (!H || !A) continue;
    pts.push({ e: H.rating - A.rating + hfa * r.venue, y: r.own[F.PTS] > r.opp[F.PTS] ? 1 : 0 });
  }
  if (!pts.length) return 7;
  const loss = (s) => {
    let ll = 0;
    for (const { e, y } of pts) {
      const p = Math.min(1 - 1e-12, Math.max(1e-12, 1 / (1 + Math.exp(-e / s))));
      ll -= y * Math.log(p) + (1 - y) * Math.log(1 - p);
    }
    return ll / pts.length;
  };
  let best = 7, bestL = Infinity;
  for (let s = 2; s <= 30; s += 0.1) { const l = loss(s); if (l < bestL) { bestL = l; best = s; } }
  return best;
}

function daysBetween(a, b) { return (new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 86400000; }
