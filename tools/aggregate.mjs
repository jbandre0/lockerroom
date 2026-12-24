// Turn raw ESPN box scores into the model's per-team inputs.
//
//   node tools/aggregate.mjs 2026
//   node tools/aggregate.mjs 2027 --prior 2026 --reliability 2026   # thin live season
//
// Writes data/seasons/<season>.json: for every D-I team, its record, its raw season line, its
// opponent-adjusted line, its rating and its strength of schedule. The work is in
// tools/lib/season.mjs, which tools/backtest.mjs reuses with a cutoff date.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { buildSeason, teamGames } from "./lib/season.mjs";
import { stamp } from "./lib/provenance.mjs";

const args = process.argv.slice(2);
const season = Number(args.find((a) => /^\d{4}$/.test(a)) || 2026);
const flag = (n) => { const i = args.indexOf(`--${n}`); return i < 0 ? null : args[i + 1]; };

const teams = JSON.parse(readFileSync("data/raw/teams.json", "utf8"));
const byId = new Map(teams.map((t) => [t.id, t]));
const { games } = JSON.parse(readFileSync(`data/raw/${season}-games.json`, "utf8"));
const box = JSON.parse(readFileSync(`data/raw/${season}-box.json`, "utf8"));

const load = (s) => (s && existsSync(`data/seasons/${s}.json`) ? JSON.parse(readFileSync(`data/seasons/${s}.json`, "utf8")) : null);
const prior = load(flag("prior"));
const relFrom = load(flag("reliability"));
if (flag("prior") && !prior) console.log(`  (no season ${flag("prior")} on file: no prior blend)`);
if (relFrom) console.log(`  borrowing per-stat reliability from season ${relFrom.season}`);

const rows = teamGames({ games, box, byId });
console.log(`season ${season}: ${rows.length / 2} D-I vs D-I games with a box`);

const sourceFiles = [`data/raw/${season}-games.json`, `data/raw/${season}-box.json`];
if (prior) sourceFiles.push(`data/seasons/${prior.season}.json`);
if (relFrom) sourceFiles.push(`data/seasons/${relFrom.season}.json`);
// teams.json supplies names, abbreviations and logo urls, never a number, so it is stamped as an
// identity input: a refetched logo is reported and does not make this season file stale.
const identityFiles = ["data/raw/teams.json"];

const payload = buildSeason({
  teams, rows, season,
  reliability: relFrom?.reliability || null,
  reliabilityFrom: relFrom?.season ?? null,
  prior,
  ridge: Number(flag("ridge") ?? 4),
  ramp: Number(flag("ramp") ?? 12),
});
if (!payload) { console.error("no usable games"); process.exit(1); }

mkdirSync("data/seasons", { recursive: true });
payload.sources = stamp(sourceFiles, { identity: identityFiles });
writeFileSync(`data/seasons/${season}.json`, JSON.stringify(payload));
console.log(`  ${payload.teams.length} teams, home-court advantage ${payload.hfa.toFixed(2)} points`
  + (payload.hfaSource === "fitted" ? " (fitted on this season)"
    : ` (carried over from ${payload.hfaSource}: this season is too thin to separate home court from schedule)`));
if (!relFrom) {
  for (const [k, v] of Object.entries(payload.reliability)) {
    if (v.rel) console.log(`    ${k.padEnd(6)} signal in a half: off ${(v.rel.off * 100).toFixed(0)}%  def ${(v.rel.def * 100).toFixed(0)}%`);
  }
}
console.log(`  wrote data/seasons/${season}.json (${(JSON.stringify(payload).length / 1024).toFixed(0)} KB)`);
console.log(`  top 10: ${payload.teams.slice(0, 10).map((t) => `${t.rank}. ${t.short} ${t.rating.toFixed(1)}`).join("  ")}`);
const lg = payload.league;
console.log(`  league: tempo ${lg.tempo.league.toFixed(1)}  eFG% ${(lg.efg.league * 100).toFixed(1)}  3PA/FGA ${lg.tpr.league.toFixed(3)}  PPP ${lg.ppp.league.toFixed(3)}`);
