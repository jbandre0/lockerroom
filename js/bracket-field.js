// Who is in the tournament, and where they are seeded.
//
// The bracket page used to take the top 68 by rating and snake them into four regions, which is
// not how a field is chosen in any respect that matters. Two things were missing.
//
// AUTOMATIC BIDS. Every Division I conference sends its conference tournament champion, whatever
// its record. That is 32 of the places in 2026-27, and most of them go to teams that would never
// be picked on merit: the champion of the SWAC is in the field and the eighth-best team in the
// Big Ten is not. Taking the top N by rating produces a field with eleven Big Ten teams and no
// 16 seeds worth the name, and it answers a question nobody asked.
//
// THE PLAY-IN ROUND. Its games are not all 16 seeds. It has always been two separate things
// bolted together: the weakest automatic qualifiers play each other for the bottom seed lines,
// and the last at-large teams in play each other for a seed line much further up. Those two
// groups never meet.
//
// WHAT CHANGED FOR 2027. The men's and women's committees voted on 7 May 2026 to expand both
// tournaments from 68 to 76 teams, starting this season. The First Four becomes the March Madness
// Opening Round: 24 teams, 12 games over two days, at Dayton and Wichita, with the other 52 going
// straight into the round of 64. The split is 32 automatic bids and 44 at-large. On the automatic
// side the twelve weakest champions play six games for four 15 seeds and eight 16 seeds; on the
// other the twelve last at-large teams play six games of their own. Both formats are built here,
// because the 68-team one is what every past tournament was and what the site's history means.
//
// WHAT THIS CANNOT KNOW. An automatic bid belongs to whoever wins a conference tournament in
// March, and that is a different question from who is best. The default here gives each
// conference's bid to its highest-rated team, which is the single most likely winner and wrong
// more often than not across 32 conferences at once. Every bid is editable, and the page says so.

export const REGIONS = ["East", "West", "South", "Midwest"];

/** Bracket order inside a region: pair these up and the seeds meet in the right rounds. */
export const SEED_ORDER = [1, 16, 8, 9, 5, 12, 4, 13, 6, 11, 3, 14, 7, 10, 2, 15];

export const FORMATS = {
  f76: {
    key: "f76", size: 76, label: "2027 on — 76 teams",
    playInName: "Opening Round",
    note: "The format the committees voted in on 7 May 2026. 52 teams go straight to the round of "
        + "64; 24 play 12 games at Dayton and Wichita first.",
  },
  f68: {
    key: "f68", size: 68, label: "2011–2026 — 68 teams",
    playInName: "First Four",
    note: "The format every tournament from 2011 to 2026 used. 60 teams go straight to the round "
        + "of 64; 8 play 4 games at Dayton first.",
  },
};

const by = (f) => (a, b) => f(b) - f(a);

/**
 * One automatic bid per conference, to its highest-rated team unless told otherwise.
 * `overrides` maps a conference name to a team slug.
 * Returns a Map of conference -> team, in order of the champion's rating.
 */
export function autoBids(teams, overrides = {}) {
  const byConf = new Map();
  for (const t of teams) {
    const c = confOf(t);
    if (!byConf.has(c)) byConf.set(c, []);
    byConf.get(c).push(t);
  }
  const out = new Map();
  for (const [conf, list] of byConf) {
    const forced = overrides[conf] && list.find((t) => t.slug === overrides[conf]);
    out.set(conf, forced || list.slice().sort(by((t) => t.rating))[0]);
  }
  return new Map([...out].sort((a, b) => b[1].rating - a[1].rating));
}

export const confOf = (t) => t.conf || t.confShort || "Independent";

/**
 * Pick the field and seed it.
 *
 * Returns { format, regions, seedList, bids, atLarge, lastIn, firstOut, playIn, problems }.
 * `regions` is what the page edits and what slotsOf() turns into the worker's input.
 */
export function buildField(teams, { format = "f76", overrides = {}, bids: givenBids = null } = {}) {
  const F = FORMATS[format] || FORMATS.f76;
  const bidMap = givenBids || autoBids(teams, overrides);
  const bids = [...bidMap.values()];
  const bidSet = new Set(bids.map((t) => t.slug));

  const problems = [];
  if (bids.length > F.size) problems.push(`${bids.length} conferences but only ${F.size} places`);

  // At-large: the best teams that did not win their conference.
  const pool = teams.filter((t) => !bidSet.has(t.slug)).sort(by((t) => t.rating));
  const nAtLarge = Math.max(0, F.size - bids.length);
  const atLarge = pool.slice(0, nAtLarge);
  const firstOut = pool.slice(nAtLarge, nAtLarge + 4);

  // The seed list: everybody in, ordered on merit. Real committees order 1..N by their own vote;
  // this orders by rating, which is the only ranking this site has that was not fitted to taste.
  const seedList = [...bids, ...atLarge].sort(by((t) => t.rating));

  // The play-in round. Half the games are the weakest automatic qualifiers against each other and
  // half are the last at-large teams against each other, and the two halves never cross.
  const games = F.size - 64;                       // 12 for a 76-team field, 4 for a 68-team one
  const perSide = games / 2;                       // games on each side
  const worstBids = bids.slice().sort((a, b) => a.rating - b.rating).slice(0, perSide * 2);
  const worstAtLarge = atLarge.slice().sort((a, b) => a.rating - b.rating).slice(0, perSide * 2);

  // Pair from the bottom up, so the weakest pairs stay the weakest entries and sink to the lowest
  // seed lines. On a 76-team field that puts the eight worst champions in four games on the 16
  // line and the next four in two games on the 15 line, which is the published structure.
  const pairs = [];
  for (const side of [worstBids, worstAtLarge]) {
    for (let i = 0; i + 1 < side.length; i += 2) pairs.push([side[i], side[i + 1]]);
  }
  const paired = new Set(pairs.flat().map((t) => t.slug));

  // 64 entries: a single team, or a play-in pair that will send one team on. An entry is ranked by
  // its better team, because that is the seed line the committee is filling.
  const rank = new Map(seedList.map((t, i) => [t.slug, i]));
  const entries = [
    ...seedList.filter((t) => !paired.has(t.slug)).map((t) => ({ teams: [t], rank: rank.get(t.slug) })),
    ...pairs.map((p) => ({ teams: p, rank: Math.min(...p.map((t) => rank.get(t.slug))) })),
  ].sort((a, b) => a.rank - b.rank);

  if (entries.length !== 64) problems.push(`${entries.length} entries, need 64`);

  const lines = [];
  for (let i = 0; i < 16; i++) lines.push(entries.slice(i * 4, i * 4 + 4));

  // Where each team sits among its own conference's teams in the field. The bracketing principles
  // are stated in terms of a conference's first three, so the separation pass needs to know.
  const confRank = new Map();
  const confSeen = new Map();
  for (const t of seedList) {
    const c = confOf(t);
    const n = (confSeen.get(c) || 0) + 1;
    confSeen.set(c, n);
    confRank.set(t.slug, n);
  }

  const placed = assignRegions(lines, confRank);
  const regions = REGIONS.map((name, r) => ({
    name,
    seeds: placed.map((four, i) => ({ seed: i + 1, teams: four[r].teams.map((t) => t.slug) })),
  }));

  return {
    format: F, regions, seedList, bids, atLarge, playIn: pairs, problems,
    lastIn: worstAtLarge.slice().reverse(),          // best of the last at-large teams first
    firstOut,
  };
}

/**
 * Put each seed line's four entries into the four regions.
 *
 * The S-curve alone - first line left to right, second line right to left - ignores the one
 * bracketing principle a reader will notice immediately: the first three teams from a conference
 * go in different regions, and nobody should be stacked beyond that. So each line is placed by
 * trying all twenty-four arrangements and taking the one that collides least with what is already
 * in each region, with a small preference for the plain S-curve so that a line with nothing to
 * resolve lands exactly where the snake would put it.
 *
 * Two things carry extra weight, because the committee's own principles weight them. A collision
 * on the top lines counts for more, since a 1 seed and a 2 seed from one conference in one region
 * is a real complaint and two 14 seeds is not. And a conference's first three teams count for more
 * than its fourth and fifth, which is the principle stated almost literally.
 *
 * This is a greedy pass down the seed lines, not a global optimum, and it cannot always win: a
 * play-in entry carries two teams from two different conferences into one slot, so sometimes the
 * only choice is which collision to take. The real committee has the same problem and the same
 * relief valve, which is that the principles may be relaxed for a league with nine or more teams
 * in the field.
 */
function assignRegions(lines, confRank) {
  const perms = permutations([0, 1, 2, 3]);
  const seen = REGIONS.map(() => new Map());        // region -> conference -> weight already there
  const out = [];
  const tw = (t) => (confRank.get(t.slug) <= 3 ? 2 : 1);   // a conference's first three count double
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const snake = i % 2 === 0 ? [0, 1, 2, 3] : [3, 2, 1, 0];
    const weight = 1 + Math.max(0, 5 - (i + 1));    // lines 1-4 weigh 5, 4, 3, 2; the rest 1
    let best = null, bestCost = Infinity;
    for (const p of perms) {
      let cost = 0;
      for (let k = 0; k < 4; k++) {
        const region = p[k];
        for (const t of line[k].teams) {
          cost += weight * tw(t) * (seen[region].get(confOf(t)) || 0);
        }
        if (snake[k] !== region) cost += 0.01;      // stay on the S-curve when nothing is at stake
      }
      if (cost < bestCost) { bestCost = cost; best = p; }
    }
    const row = [null, null, null, null];
    for (let k = 0; k < 4; k++) {
      row[best[k]] = line[k];
      for (const t of line[k].teams) {
        const m = seen[best[k]];
        m.set(confOf(t), (m.get(confOf(t)) || 0) + tw(t));
      }
    }
    out.push(row);
  }
  return out;
}

function permutations(a) {
  if (a.length <= 1) return [a];
  const out = [];
  for (let i = 0; i < a.length; i++) {
    const rest = a.slice(0, i).concat(a.slice(i + 1));
    for (const p of permutations(rest)) out.push([a[i], ...p]);
  }
  return out;
}

/** The 64 bracket-order slots the worker wants. */
export function slotsOf(regions) {
  const slots = [];
  for (const region of regions) {
    for (const seed of SEED_ORDER) {
      const line = region.seeds[seed - 1];
      slots.push({ seed, region: region.name, teams: line.teams.slice() });
    }
  }
  return slots;
}

/** How many teams a field holds, and whether any slot is empty or doubled up. */
export function fieldProblems(regions) {
  const seen = new Map();
  let missing = 0, total = 0;
  for (const region of regions) {
    for (const line of region.seeds) {
      for (const slug of line.teams) {
        total++;
        if (!slug) { missing++; continue; }
        seen.set(slug, (seen.get(slug) || 0) + 1);
      }
    }
  }
  return { missing, total, dupes: [...seen].filter(([, n]) => n > 1).map(([s]) => s) };
}
