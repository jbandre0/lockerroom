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
  const pairs = [...pairUp(worstBids), ...pairUp(worstAtLarge)];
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

  const confSize = new Map();
  for (const t of seedList) confSize.set(confOf(t), (confSize.get(confOf(t)) || 0) + 1);

  const placed = assignRegions(lines, confRank, confSize);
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
 * Pair a side of the play-in round off, weakest first, without putting two teams from one
 * conference in the same game.
 *
 * Adjacent pairing alone is wrong, and a test caught it on a day's fresh data rather than in
 * review. Georgia and Kentucky came out eleventh and twelfth among the last at-large teams in, so
 * they were paired against each other, and that is two things at once. A conference's teams are
 * not supposed to meet that early under anybody's bracketing principles. And a pair is one entry
 * that goes into one region as a unit, so an all-SEC game forced two more SEC teams into a region
 * that already had three, giving five of twelve in one quarter of the bracket.
 *
 * So each team takes the nearest partner by rating that is not from its own conference. The
 * search almost always stops at the first candidate, which keeps the pairs as close in strength
 * as adjacent pairing made them. The automatic-bid side cannot hit this at all, since there is
 * exactly one bid per conference, but it runs through the same function so there is only one
 * pairing rule to reason about.
 *
 * Taking the nearest legal partner each time is not enough on its own, because it can paint the
 * last pair into a corner: on this season's numbers it worked down to Oklahoma State with only
 * Cincinnati left, both Big 12. So a second pass swaps a stranded pair against its nearest
 * neighbour, which fixes it whenever any arrangement can, and an arrangement exists unless more
 * than half the side comes from one conference.
 */
function pairUp(side) {
  const pool = side.slice();                    // ascending by rating
  const pairs = [];
  while (pool.length >= 2) {
    const a = pool.shift();
    let j = pool.findIndex((b) => confOf(b) !== confOf(a));
    if (j < 0) j = 0;                           // nothing legal left; the repair pass gets it
    pairs.push([a, pool.splice(j, 1)[0]]);
  }

  const clash = (p) => confOf(p[0]) === confOf(p[1]);
  for (let i = 0; i < pairs.length; i++) {
    if (!clash(pairs[i])) continue;
    // Nearest pairs first, so a swap moves a team as little as possible in the seed order.
    const others = pairs.map((_, k) => k).filter((k) => k !== i)
      .sort((x, y) => Math.abs(x - i) - Math.abs(y - i));
    for (const k of others) {
      let fixed = false;
      for (const a of [0, 1]) {
        for (const b of [0, 1]) {
          const p = pairs[i].slice(), q = pairs[k].slice();
          [p[a], q[b]] = [q[b], p[a]];
          if (!clash(p) && !clash(q)) { pairs[i] = p; pairs[k] = q; fixed = true; break; }
        }
        if (fixed) break;
      }
      if (fixed) break;
    }
  }
  return pairs;
}

/**
 * Put each seed line's four entries into the four regions.
 *
 * The S-curve alone - first line left to right, second line right to left - ignores the one
 * bracketing principle a reader will notice immediately: the first three teams from a conference
 * go in different regions, and nobody should be stacked beyond that.
 *
 * The first version of this walked down the seed lines choosing the best arrangement for each
 * given the lines above it, and that is not good enough. A greedy pass cannot undo a choice that
 * only turns out badly later, and across 500 fields built on jittered ratings it left a stacking
 * violation about one time in sixty. One time in sixty is a broken nightly build every couple of
 * months, which is worse than it sounds: the failure lands in a data refresh, where it looks like
 * the data is bad rather than the bracket.
 *
 * So the greedy pass is now only the starting point, and coordinate descent finishes the job:
 * each line is re-placed against the whole of the rest of the bracket rather than against the
 * lines above it, and that repeats until a sweep changes nothing. Each step can only lower the
 * cost and the cost is bounded below, so it always terminates; the loop is capped anyway, because
 * a bracket page should not be able to hang on a pathological season.
 *
 * Descending from the S-curve alone still got stuck about four times in five hundred, always the
 * same shape: separating two of a conference's top three needs two lines to move together, and a
 * search that moves one line at a time cannot see it. So when a descent finishes with a
 * separation violation still standing, it restarts from shuffled positions and keeps the best
 * answer. The restarts are seeded from the field itself, so the same field always produces the
 * same bracket, and they only run in the rare seasons that need them.
 */
function assignRegions(lines, confRank, confSize) {
  const perms = permutations([0, 1, 2, 3]);

  // What the cost counts, in the order it cares about them. The first two are the assertions in
  // tests/bracket.test.mjs; the third is a gentle pull towards balance below the cap, so the
  // search prefers 3/3/3/3 to 4/4/2/2 even though both are legal; the fourth keeps a line that
  // has nothing to resolve exactly where the plain snake would put it.
  const SPLIT_TOP_THREE = 1000, CAP = 100, BALANCE = 1, SNAKE = 0.01;
  const cap = (c) => Math.ceil(confSize.get(c) / 4) + 1;
  const ideal = (c) => Math.ceil(confSize.get(c) / 4);

  function cost(rows) {
    let total = 0;
    for (let r = 0; r < 4; r++) {
      const count = new Map(), topThree = new Map();
      for (const row of rows) {
        for (const t of row[r].teams) {
          const c = confOf(t);
          count.set(c, (count.get(c) || 0) + 1);
          if (confRank.get(t.slug) <= 3) topThree.set(c, (topThree.get(c) || 0) + 1);
        }
      }
      for (const [c, n] of topThree) total += SPLIT_TOP_THREE * Math.max(0, n - 1);
      for (const [c, n] of count) {
        total += CAP * Math.max(0, n - cap(c));
        total += BALANCE * Math.max(0, n - ideal(c));
      }
    }
    for (let i = 0; i < rows.length; i++) {
      const snake = i % 2 === 0 ? [0, 1, 2, 3] : [3, 2, 1, 0];
      for (let k = 0; k < 4; k++) if (rows[i][snake[k]] !== lines[i][k]) total += SNAKE;
    }
    return total;
  }

  function place(order) {                      // one permutation index per line
    return lines.map((line, i) => {
      const p = perms[order[i]];
      const row = [null, null, null, null];
      for (let k = 0; k < 4; k++) row[p[k]] = line[k];
      return row;
    });
  }

  function descend(rows) {
    for (let sweep = 0; sweep < 40; sweep++) {
      let moved = false;
      for (let i = 0; i < rows.length; i++) {
        let best = rows[i], bestCost = cost(rows);
        for (const p of perms) {
          const row = [null, null, null, null];
          for (let k = 0; k < 4; k++) row[p[k]] = lines[i][k];
          const was = rows[i];
          rows[i] = row;
          const c = cost(rows);
          rows[i] = was;
          if (c < bestCost - 1e-9) { bestCost = c; best = row; }
        }
        if (best !== rows[i]) { rows[i] = best; moved = true; }
      }
      if (!moved) break;
    }
    return rows;
  }

  // The S-curve itself, which is already right whenever nothing is in conflict.
  const snakeOrder = lines.map((_, i) => perms.findIndex(
    (p) => p.join() === (i % 2 === 0 ? [0, 1, 2, 3] : [3, 2, 1, 0]).join()));
  let best = descend(place(snakeOrder));
  let bestCost = cost(best);

  // Only the separation term justifies the extra work; a bracket that is merely a little
  // lopsided is not worth restarting a search over.
  if (bestCost >= SPLIT_TOP_THREE) {
    // Seeded from the field so the same input always gives the same bracket.
    let x = lines.length * 2654435761 + Math.round(Math.abs(bestCost) * 1000);
    const rnd = () => ((x = (x * 1103515245 + 12345) & 0x7fffffff) / 0x80000000);
    for (let attempt = 0; attempt < 24 && bestCost >= SPLIT_TOP_THREE; attempt++) {
      const rows = descend(place(lines.map(() => Math.floor(rnd() * perms.length))));
      const c = cost(rows);
      if (c < bestCost) { bestCost = c; best = rows; }
    }
  }
  return best;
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
