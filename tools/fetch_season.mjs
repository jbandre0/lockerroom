// Pull one season from ESPN into data/raw/: team list, conferences, season stat totals, every result.
//
//   node tools/fetch_season.mjs 2026              # completed 2025-26 season
//   node tools/fetch_season.mjs 2027 --to today   # the live season, up to today
//
// Writes data/raw/teams.json, data/raw/<season>-stats.json, data/raw/<season>-games.json.
// Re-running is safe: files are replaced whole.

import { writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import { fetchTeams, fetchConferences, fetchTeamStats, fetchScoreboard, dateRange, seasonWindow, pool } from "./espn.mjs";

const args = process.argv.slice(2);
const season = Number(args.find((a) => /^\d{4}$/.test(a)) || 2026);
const flag = (name) => { const i = args.indexOf(`--${name}`); return i < 0 ? null : args[i + 1]; };
const today = new Date().toISOString().slice(0, 10);
const win = seasonWindow(season);
const from = flag("from") || win.from;
const toRaw = flag("to") || win.to;
const to = toRaw === "today" ? today : toRaw;

const RAW = "data/raw";
mkdirSync(RAW, { recursive: true });
const write = (f, o) => { writeFileSync(`${RAW}/${f}`, JSON.stringify(o)); console.log(`  wrote ${RAW}/${f} (${(JSON.stringify(o).length / 1024).toFixed(0)} KB)`); };

console.log(`Locker Room: fetching season ${season} (${from} .. ${to})`);

// ---- teams -------------------------------------------------------------------------------------
console.log("teams...");
const teams = await fetchTeams();
console.log(`  ${teams.length} Division I teams`);

console.log("conferences...");
let confByTeam = new Map();
try {
  confByTeam = await fetchConferences(season);
  console.log(`  ${new Set([...confByTeam.values()].map((c) => c.id)).size} conferences, ${confByTeam.size} teams placed`);
} catch (e) {
  console.log(`  conference tree unavailable (${e.message}); keeping any previous mapping`);
}
// keep a conference already on file if this season's tree is missing a team
if (existsSync(`${RAW}/teams.json`)) {
  const prev = new Map(JSON.parse(readFileSync(`${RAW}/teams.json`, "utf8")).map((t) => [t.id, t]));
  for (const t of teams) if (!confByTeam.has(t.id) && prev.get(t.id)?.conf) t.conf = prev.get(t.id).conf, t.confShort = prev.get(t.id).confShort;
}
for (const t of teams) {
  const c = confByTeam.get(t.id);
  if (c) { t.conf = c.name; t.confShort = c.short; t.confId = c.id; }
  t.conf ||= "Independent";
  t.confShort ||= t.conf;
}
write("teams.json", teams);

// ---- season stat totals ------------------------------------------------------------------------
console.log(`stat totals for ${season}...`);
const stats = await fetchTeamStats(season);
const diOnly = Object.fromEntries(teams.map((t) => [t.id, stats.get(t.id) || null]));
const have = Object.values(diOnly).filter((s) => s && s.gamesPlayed > 0).length;
console.log(`  stats for ${have}/${teams.length} teams`);
write(`${season}-stats.json`, diOnly);

// ---- results -----------------------------------------------------------------------------------
const dates = dateRange(from, to);
console.log(`results across ${dates.length} dates...`);
let done = 0;
const perDate = await pool(dates, 5, async (d) => {
  const g = await fetchScoreboard(d);
  if (++done % 25 === 0) process.stdout.write(`  ${done}/${dates.length}\r`);
  return g;
});
const seen = new Set();
const games = [];
for (const day of perDate) for (const g of day) if (!seen.has(g.id)) { seen.add(g.id); games.push(g); }
games.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : Number(a.id) - Number(b.id)));
const finals = games.filter((g) => g.final && g.home.pts != null && g.away.pts != null);
console.log(`\n  ${games.length} games, ${finals.length} final`);
write(`${season}-games.json`, { season, from, to, fetched: new Date().toISOString(), games });

console.log("done.");
