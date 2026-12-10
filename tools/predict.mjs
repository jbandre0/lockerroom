// Pre-simulate the games on the schedule, so the home page does not have to.
//
//   node tools/predict.mjs 2027 [--sims 6000]
//
// Writes data/seasons/<season>-predictions.json: one entry per upcoming game and per recent
// result. The recent ones carry what the model said BEFORE the game is known to the reader, which
// is what the home page scores itself on. These use fewer simulations than the matchup page
// (6,000 rather than 40,000, so about +/-1.3 points of win probability) because they are a glance,
// not an analysis; open any game in the matchup page for the full run.

import { readFileSync, writeFileSync } from "node:fs";
import { matchup, playTracked, makeRng } from "../js/engine-lr.js";
import { rowFor } from "../js/model.js";

const args = process.argv.slice(2);
const season = Number(args.find((a) => /^\d{4}$/.test(a)) || 2027);
const flag = (n, d) => { const i = args.indexOf(`--${n}`); return i < 0 ? d : Number(args[i + 1]); };
const SIMS = flag("sims", 6000);

const S = JSON.parse(readFileSync(`data/seasons/${season}.json`, "utf8"));
const cal = JSON.parse(readFileSync("data/calibration.json", "utf8"));
const sched = JSON.parse(readFileSync(`data/seasons/${season}-schedule.json`, "utf8"));
const byId = new Map(S.teams.map((t) => [t.id, t]));
const rows = new Map(S.teams.map((t) => [t.id, rowFor(t, cal, { hfa: S.hfa })]));

function predict(homeId, awayId, neutral, seed) {
  const H = byId.get(homeId), A = byId.get(awayId);
  if (!H || !A) return null;
  const m = matchup(rows.get(homeId), rows.get(awayId), neutral ? "neutral" : "A_home");
  const rand = makeRng(seed);
  let wins = 0, ties = 0, sm = 0, st = 0;
  for (let i = 0; i < SIMS; i++) {
    const r = playTracked(m, rand, i % 2 ? "A" : "B", { box: false });
    if (r.a > r.b) wins++; else if (r.a === r.b) ties++;
    sm += r.a - r.b; st += r.a + r.b;
  }
  return {
    p: Math.round(((wins + 0.5 * ties) / SIMS) * 1e4) / 1e4,
    m: Math.round((sm / SIMS) * 10) / 10,
    t: Math.round((st / SIMS) * 10) / 10,
  };
}

const seedOf = (id) => { let h = 2166136261; for (const c of String(id)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return (h >>> 0) || 1; };

const upcoming = [];
for (const g of sched.upcoming) {
  const p = predict(g.h, g.a, g.n, seedOf(g.id));
  if (p) upcoming.push({ ...g, ...p });
}
const recent = [];
for (const g of sched.recent) {
  const p = predict(g.h, g.a, g.n, seedOf(g.id));
  if (p) recent.push({ ...g, ...p });
}

// how the model would have called the recent games (it has seen them in its season totals, so
// this is a sanity display, not an accuracy claim; the honest number is on the Accuracy page)
let hit = 0, n = 0, mae = 0;
for (const g of recent) {
  if (g.hp == null) continue;
  n++;
  const homeWon = g.hp > g.ap;
  if ((g.p >= 0.5) === homeWon) hit++;
  mae += Math.abs(g.m - (g.hp - g.ap));
}

writeFileSync(`data/seasons/${season}-predictions.json`, JSON.stringify({
  season, built: new Date().toISOString(), sims: SIMS,
  upcoming, recent,
  recentCheck: n ? { n, acc: hit / n, marginMAE: mae / n, inSample: true } : null,
}));
console.log(`predictions: ${upcoming.length} upcoming, ${recent.length} recent (${SIMS} sims each)`);
if (n) console.log(`  on those recent games the model called ${hit}/${n} (${(100 * hit / n).toFixed(1)}%), margin MAE ${(mae / n).toFixed(2)} - in sample, so not an accuracy claim`);
console.log(`  wrote data/seasons/${season}-predictions.json`);
