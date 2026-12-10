// Download each team's logo once into assets/logos/ and point the data at the local copy.
//
//   node tools/fetch_logos.mjs
//
// Hotlinking ESPN's image host would mean every visitor's browser tells ESPN what they are
// looking at, and a changed URL would silently break the site. Local copies cost about 3 MB and
// remove both problems. A team without a logo falls back to a monogram badge in the UI.
//
// These are the schools' trademarks, used only to identify teams in a non-commercial project.
// Delete assets/logos/ and re-run tools/build_site_data.mjs to go back to monograms everywhere.

import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from "node:fs";
import { getJson, pool } from "./espn.mjs";

const DIR = "assets/logos";
mkdirSync(DIR, { recursive: true });

const teams = JSON.parse(readFileSync("data/raw/teams.json", "utf8"));
const force = process.argv.includes("--force");

let got = 0, kept = 0, missing = 0;
await pool(teams, 8, async (t) => {
  const file = `${DIR}/${t.slug}.png`;
  if (!force && existsSync(file) && statSync(file).size > 300) { kept++; t.logoLocal = `${DIR}/${t.slug}.png`; return; }
  if (!t.logo) { missing++; return; }
  try {
    const res = await fetch(t.logo, { headers: { "User-Agent": "lockerroom-sim/1.0 (static site data build)" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 300) throw new Error("too small to be a logo");
    writeFileSync(file, buf);
    t.logoLocal = `${DIR}/${t.slug}.png`;
    got++;
  } catch (e) {
    missing++;
  }
});

// rewrite the team list so every build from here on points at the local file
for (const t of teams) {
  const file = `${DIR}/${t.slug}.png`;
  t.logoLocal = existsSync(file) && statSync(file).size > 300 ? file : null;
}
writeFileSync("data/raw/teams.json", JSON.stringify(teams));

console.log(`logos: ${got} downloaded, ${kept} already on file, ${missing} unavailable (those teams show a monogram)`);
console.log("re-run tools/aggregate.mjs and tools/build_site_data.mjs so the season files pick up the local paths");
