// Pull the team box score for every final game of a season into data/raw/<season>-box.json.
//
//   node tools/fetch_boxscores.mjs 2026
//
// Incremental: games already on file are skipped, so this is cheap to re-run during a live
// season and survives being interrupted (progress is flushed every 250 games).
//
// Box scores are what make the model possible: a team's own line AND what it allowed come
// from the same source, so opponent-adjusted inputs need no second dataset.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { getJson, HOSTS, pool } from "./espn.mjs";

const season = Number(process.argv.slice(2).find((a) => /^\d{4}$/.test(a)) || 2026);
const force = process.argv.includes("--force");
const GAMES = `data/raw/${season}-games.json`;
const OUT = `data/raw/${season}-box.json`;

// the box fields the model uses, in stored order
export const BOX_FIELDS = ["PTS", "FGM", "FGA", "TPM", "TPA", "FTM", "FTA", "OR", "DR", "TO", "ST", "BL", "PF"];

const pair = (s) => { const m = /^(-?\d+)-(-?\d+)$/.exec(String(s || "").trim()); return m ? [Number(m[1]), Number(m[2])] : [null, null]; };
const int = (s) => { const n = parseInt(String(s ?? "").replace(/,/g, ""), 10); return Number.isFinite(n) ? n : null; };

/** One team's box line out of a summary payload's statistics array. */
export function lineFrom(statistics, pts) {
  const g = {};
  for (const s of statistics || []) g[s.name] = s.displayValue;
  const [FGM, FGA] = pair(g["fieldGoalsMade-fieldGoalsAttempted"]);
  const [TPM, TPA] = pair(g["threePointFieldGoalsMade-threePointFieldGoalsAttempted"]);
  const [FTM, FTA] = pair(g["freeThrowsMade-freeThrowsAttempted"]);
  const line = {
    PTS: pts, FGM, FGA, TPM, TPA, FTM, FTA,
    OR: int(g.offensiveRebounds), DR: int(g.defensiveRebounds),
    TO: int(g.totalTurnovers ?? g.turnovers), ST: int(g.steals), BL: int(g.blocks), PF: int(g.fouls),
  };
  // a line missing any shooting or rebounding field cannot be used
  for (const k of ["FGM", "FGA", "TPM", "TPA", "FTM", "FTA", "OR", "DR", "TO"]) if (line[k] == null) return null;
  return BOX_FIELDS.map((k) => line[k]);
}

if (!existsSync(GAMES)) { console.error(`missing ${GAMES}: run tools/fetch_season.mjs ${season} first`); process.exit(1); }
const { games } = JSON.parse(readFileSync(GAMES, "utf8"));
const finals = games.filter((g) => g.final && g.home.pts != null && g.away.pts != null);

const have = !force && existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : {};
const todo = finals.filter((g) => !have[g.id]);
console.log(`season ${season}: ${finals.length} final games, ${finals.length - todo.length} already on file, ${todo.length} to fetch`);

let done = 0, failed = 0, flushed = 0;
const flush = () => { writeFileSync(OUT, JSON.stringify(have)); flushed = Object.keys(have).length; };

await pool(todo, 10, async (g) => {
  const d = await getJson(`${HOSTS.site}/summary?event=${g.id}`, { tries: 3 }).catch(() => null);
  const teams = d?.boxscore?.teams;
  if (teams?.length === 2) {
    const byId = new Map(teams.map((t) => [String(t.team.id), t]));
    const h = byId.get(g.home.id), a = byId.get(g.away.id);
    const hl = h && lineFrom(h.statistics, g.home.pts), al = a && lineFrom(a.statistics, g.away.pts);
    if (hl && al) have[g.id] = { h: hl, a: al };
    else failed++;
  } else failed++;
  if (++done % 250 === 0) { flush(); process.stdout.write(`  ${done}/${todo.length} (${failed} without a usable box)\r`); }
});

flush();
const n = Object.keys(have).length;
console.log(`\n  ${n} box scores on file (${failed} of this run's games had none usable)`);
console.log(`  wrote ${OUT} (${(JSON.stringify(have).length / 1024 / 1024).toFixed(1)} MB)`);
