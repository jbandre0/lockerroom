// Backfill how many periods each game took, for a season already on file.
//
//   node tools/fetch_periods.mjs 2026
//
// WHY THIS IS A SEPARATE FILE AND A SEPARATE TOOL. The accuracy page used to say that the real
// overtime rate is "not measurable from the data on file", because "ESPN's scoreboard feed carries
// final scores, not periods". The second half of that is false. Every scoreboard row carries
// `status.period`, and two is regulation. tools/espn.mjs simply never read it.
//
// The fix is not to soften the sentence, it is to go and get the number. But re-running
// tools/fetch_season.mjs would rewrite data/raw/<season>-games.json, and for 2025-26 that is the
// completed season the whole model is calibrated, backtested and measured against: a single score
// ESPN has revised since the original pull would move the ratings, the calibration and every
// published accuracy figure at once, for the sake of one new field. So this writes a side file
// keyed by game id and touches nothing else. Seasons fetched from now on carry `periods` in the
// games file directly, because fetchScoreboard now reads it.
//
// Writes data/raw/<season>-periods.json: { season, fetched, periods: { <gameId>: <n> } }

import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { fetchScoreboard, dateRange, seasonWindow, pool } from "./espn.mjs";

const args = process.argv.slice(2);
const season = Number(args.find((a) => /^\d{4}$/.test(a)) || 2026);
const gamesPath = `data/raw/${season}-games.json`;
if (!existsSync(gamesPath)) {
  console.error(`no ${gamesPath}; run tools/fetch_season.mjs ${season} first`);
  process.exit(1);
}

// Only the dates the season actually has games on, so this is a fraction of a full season pull.
const { games } = JSON.parse(readFileSync(gamesPath, "utf8"));
const want = new Set(games.filter((g) => g.final).map((g) => g.id));
const dates = [...new Set(games.map((g) => g.date))].sort()
  .map((d) => d.replace(/-/g, ""));

console.log(`periods ${season}: ${want.size.toLocaleString()} finals across ${dates.length} dates`);

const periods = {};
let done = 0, missing = 0;
await pool(dates, 4, async (d) => {
  const rows = await fetchScoreboard(d);
  for (const r of rows) {
    if (!want.has(r.id)) continue;
    if (Number.isFinite(r.periods)) periods[r.id] = r.periods;
  }
  if (++done % 25 === 0 || done === dates.length) {
    process.stdout.write(`\r  ${done}/${dates.length} dates, ${Object.keys(periods).length.toLocaleString()} games`);
  }
});
process.stdout.write("\n");

for (const id of want) if (periods[id] === undefined) missing++;

const n = Object.keys(periods).length;
const ot = Object.values(periods).filter((p) => p > 2).length;
const hist = {};
for (const p of Object.values(periods)) hist[p] = (hist[p] || 0) + 1;

writeFileSync(`data/raw/${season}-periods.json`,
  JSON.stringify({ season, fetched: new Date().toISOString(), periods }));
console.log(`  ${n.toLocaleString()} games with a period count, ${missing.toLocaleString()} without`);
console.log(`  overtime: ${ot.toLocaleString()} games, ${((100 * ot) / Math.max(1, n)).toFixed(2)}%`);
console.log(`  periods played: ${Object.keys(hist).sort().map((k) => `${k}:${hist[k]}`).join("  ")}`);
console.log(`  wrote data/raw/${season}-periods.json`);
