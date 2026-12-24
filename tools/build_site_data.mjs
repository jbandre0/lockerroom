// Write the small files the site reads that are not the season dumps themselves:
//   data/index.json              which seasons exist, which is current
//   data/seasons/<s>-schedule.json  upcoming and recent games, so the home page has something to show
//   data/seasons/<s>-light.json  teams without the per-game detail, for pages that only list them
//
//   node tools/build_site_data.mjs

import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";

const seasonFiles = readdirSync("data/seasons").filter((f) => /^\d{4}\.json$/.test(f));
const seasons = seasonFiles.map((f) => Number(f.slice(0, 4))).sort((a, b) => b - a);
if (!seasons.length) { console.error("no built seasons in data/seasons/"); process.exit(1); }

const label = (s) => `${s - 1}-${String(s).slice(2)}`;
const meta = [];

for (const s of seasons) {
  const S = JSON.parse(readFileSync(`data/seasons/${s}.json`, "utf8"));
  const gamesPath = `data/raw/${s}-games.json`;
  let upcoming = [], recent = [], lastDate = null;

  if (existsSync(gamesPath)) {
    const { games } = JSON.parse(readFileSync(gamesPath, "utf8"));
    const known = new Set(S.teams.map((t) => t.id));
    const ok = (g) => known.has(g.home.id) && known.has(g.away.id);

    // WHAT COUNTS AS PLAYED. ESPN flags cancelled and postponed games `final` with a 0-0 score and
    // no box score: there are seven in the 2026-27 feed. A filter of `pts != null` lets all seven
    // through, because 0 is not null. One of them was dated 16 days past the last real game, so it
    // became `lastDate` and the home page announced a season running through a date on which
    // nothing had been played, with the 0-0 itself shown in the recent-results table complete with
    // a tick or a cross (0 > 0 is false, so it scored as an away win).
    //
    // So "played" here is the same join tools/lib/season.mjs uses for the ratings: a game needs a
    // box score. The site and the ratings now disagree about nothing. The score check is the
    // fallback for a season whose box file has not been pulled yet.
    const boxPath = `data/raw/${s}-box.json`;
    const box = existsSync(boxPath) ? JSON.parse(readFileSync(boxPath, "utf8")) : null;
    const played = (g) => (box ? !!box[g.id] : (g.home.pts ?? 0) + (g.away.pts ?? 0) > 0);
    const finals = games.filter((g) => g.final && ok(g) && g.home.pts != null && played(g));

    // By date, not by array position: the raw feed happens to arrive sorted and nothing guarantees
    // it stays that way, and a single out-of-order row would move the season's headline date.
    lastDate = finals.reduce((m, g) => (m === null || g.date > m ? g.date : m), null);

    // Both lists are "the N nearest the present", so both are taken in date order rather than in
    // whatever order the feed arrived in.
    const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

    // games with no result yet are the schedule ahead
    upcoming = games
      .filter((g) => !g.final && ok(g))
      .sort(byDate)
      .slice(0, 400)
      .map((g) => ({ id: g.id, date: g.date, h: g.home.id, a: g.away.id, n: g.neutral ? 1 : 0 }));
    recent = finals.slice().sort(byDate).slice(-180).reverse()
      .map((g) => ({ id: g.id, date: g.date, h: g.home.id, a: g.away.id, n: g.neutral ? 1 : 0, hp: g.home.pts, ap: g.away.pts }));
  }

  writeFileSync(`data/seasons/${s}-schedule.json`, JSON.stringify({ season: s, upcoming, recent }));
  console.log(`  data/seasons/${s}-schedule.json: ${upcoming.length} upcoming, ${recent.length} recent`);

  // a light team list: everything a table needs, nothing a table does not
  const light = {
    season: s, hfa: S.hfa, hfaSource: S.hfaSource ?? "fitted", built: S.built, games: S.games,
    teams: S.teams.map((t) => ({
      id: t.id, slug: t.slug, name: t.name, short: t.short, abbrev: t.abbrev, conf: t.conf,
      confShort: t.confShort, logo: t.logo, rank: t.rank, rating: t.rating, sos: t.sos,
      G: t.G, W: t.W, L: t.L, margin: t.margin,
      adj: {
        tempo: t.adj.tempo, ppp: t.adj.ppp, oppp: t.adj.oppp, efg: t.adj.efg, oefg: t.adj.oefg,
        p2: t.adj.p2, p3: t.adj.p3, tpr: t.adj.tpr, ftr: t.adj.ftr, tov: t.adj.tov, otov: t.adj.otov,
        orb: t.adj.orb, drb: t.adj.drb, orpg: t.adj.orpg,
      },
    })),
  };
  writeFileSync(`data/seasons/${s}-light.json`, JSON.stringify(light));

  meta.push({
    id: String(s), season: s, label: label(s), teams: S.teams.length, games: S.games,
    hfa: S.hfa, hfaSource: S.hfaSource ?? "fitted",
    reliabilityFrom: S.reliabilityFrom ?? null, built: S.built, lastDate,
    complete: upcoming.length === 0 && S.games > 4000,
  });
}

const current = meta[0];
writeFileSync("data/index.json", JSON.stringify({
  built: new Date().toISOString(),
  current: String(current.season),
  seasons: meta,
}, null, 1));
console.log(`  data/index.json: current season ${current.label} (${current.games} games through ${current.lastDate})`);
