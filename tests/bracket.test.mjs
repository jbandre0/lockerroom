// Tests for js/bracket-worker.js.
//
// The bracket solver answers in two independent ways: exactly, by dynamic programming over the
// tree, and approximately, by playing tens of thousands of whole tournaments. Those two have to
// agree, and that agreement is the strongest check available on either of them. On top of that
// there are accounting identities that must hold in any single-elimination bracket, whatever the
// probabilities are: in a given round, the teams' chances of being there add up to the number of
// slots in that round.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { runBracket, buildTree } from "../js/bracket-worker.js";
import { buildField, slotsOf, fieldProblems, confOf, autoBids, REGIONS, FORMATS } from "../js/bracket-field.js";
import { rowsFor } from "../js/model.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8"));
const cal = read("data/calibration.json");
const S = read(`data/seasons/${read("data/index.json").current}.json`);
const rowMap = rowsFor(S.teams, cal, { hfa: S.hfa });
const byRating = S.teams.slice().sort((a, b) => b.rating - a.rating);

const rows = {}, ratings = {};
for (const t of S.teams) { rows[t.slug] = rowMap.get(t.id); ratings[t.slug] = t.rating; }

// The default field: 2027 rules, 76 teams, one automatic bid per conference.
const F = buildField(byRating, { format: "f76" });
const SIZE = FORMATS.f76.size;          // 76
const GAMES = SIZE - 64;                // 12 play-in games
const DIRECT = SIZE - GAMES * 2;        // 52 teams straight into the round of 64

/** The same bracket with the play-in pairs cut to one team each, so 64 teams and no round 0. */
function noPlayIn() {
  return slotsOf(F.regions).map((s) => ({ ...s, teams: s.teams.slice(0, 1) }));
}

// One shared run, because it is the expensive part. Small by site standards, big enough to test.
const slots = slotsOf(F.regions);
const R = runBracket({
  rows, ratings, slots,
  budget: 90000, minSims: 40, maxSims: 900, tournaments: 20000, seed: 12, onProgress: () => {},
});
const keys = Object.keys(R.reach);

test(`the tree has the shape a ${SIZE}-team bracket has`, () => {
  const t = buildTree(slots);
  assert.equal(t.depth, 6, "a 64-slot bracket is six rounds deep");
  assert.equal(t.hasPlayIn, true);
  assert.equal(t.nodes.filter((n) => n.round === 0).length, GAMES, `${GAMES} play-in games`);
  assert.equal(t.nodes.filter((n) => n.round === 1).length, 32, "thirty-two first-round games");
  assert.equal(t.nodes.filter((n) => n.round === 6).length, 1, "one final");
  assert.equal(t.root.occ.length, SIZE, "every team must be able to reach the final");
  assert.equal(new Set(t.root.occ).size, SIZE, "a team appears in the field once");
});

test("the two halves of the bracket cannot meet before the final", () => {
  const t = buildTree(slots);
  const semi = [t.root.left, t.root.right];
  const left = new Set(semi[0].occ), right = new Set(semi[1].occ);
  assert.equal(left.size + right.size, SIZE, "every team sits on exactly one side");
  for (const k of left) assert.ok(!right.has(k), `${k} is on both sides of the bracket`);
  // and the final's possible matchups are exactly the cross product of the two sides
  assert.equal(t.root.games.length, left.size * right.size);
});

test("each round's chances add up to the number of slots in it", () => {
  // This is the accounting identity. It holds for ANY set of win probabilities, so if it fails the
  // solver is wrong, not the engine.
  const want = { 0: GAMES * 2, 1: 64, 2: 32, 3: 16, 4: 8, 5: 4, 6: 2, 7: 1 };
  for (const [round, n] of Object.entries(want)) {
    const sum = keys.reduce((s, k) => s + (R.reach[k][round] || 0), 0);
    assert.ok(Math.abs(sum - n) < 1e-6,
      `round ${round}: chances sum to ${sum.toFixed(6)}, but ${n} teams play in it`);
  }
});

test("nobody's odds improve as the rounds go on", () => {
  for (const k of keys) {
    for (let r = 2; r <= 7; r++) {
      assert.ok(R.reach[k][r] <= R.reach[k][r - 1] + 1e-9,
        `${k} is likelier to reach round ${r} than round ${r - 1}`);
    }
    for (let r = 0; r <= 7; r++) {
      assert.ok(R.reach[k][r] >= 0 && R.reach[k][r] <= 1, `${k} round ${r} probability ${R.reach[k][r]}`);
    }
  }
});

test("play-in teams enter one round earlier than everybody else", () => {
  const playIn = keys.filter((k) => R.reach[k][0] > 0);
  assert.equal(playIn.length, GAMES * 2, `${GAMES * 2} teams should start in the play-in round`);
  for (const k of playIn) {
    assert.equal(R.reach[k][0], 1, "a play-in team plays that game for certain");
    assert.ok(R.reach[k][1] < 1, "a play-in team is not certain to reach the main bracket");
  }
  const direct = keys.filter((k) => R.reach[k][0] === 0);
  assert.equal(direct.length, DIRECT);
  for (const k of direct) assert.equal(R.reach[k][1], 1, `${k} should be certain of its first game`);
});

test("the exact solution and the whole-tournament run agree", () => {
  // Independent methods over the same probabilities. Disagreement past sampling error means one of
  // the two is broken, and this test does not care which.
  const T = R.mc.T;
  let worst = 0, worstKey = null;
  for (const k of keys) {
    const exact = R.reach[k][7], mc = R.mc.champ[k] || 0;
    const se = Math.sqrt(Math.max(exact * (1 - exact), 1e-9) / T);
    const z = Math.abs(exact - mc) / Math.max(se, 1e-6);
    if (z > worst) { worst = z; worstKey = k; }
  }
  assert.ok(worst < 5,
    `${worstKey}: exact and simulated champion odds are ${worst.toFixed(1)} standard errors apart`);

  const f4Exact = keys.reduce((s, k) => s + R.reach[k][5], 0);
  const f4Mc = keys.reduce((s, k) => s + (R.mc.f4[k] || 0), 0);
  assert.ok(Math.abs(f4Exact - 4) < 1e-6 && Math.abs(f4Mc - 4) < 0.02,
    `Final Four counts: exact ${f4Exact.toFixed(4)}, simulated ${f4Mc.toFixed(4)}, both should be 4`);
});

test("a better team is never given worse odds", () => {
  // This test used to compare the best and worst team on a seed line, on the theory that a seed
  // line faces a comparable draw. It does not. The four 7 seeds sit in four different regions
  // behind four different 2 seeds, and on the 2026-27 field Arkansas was 0.8 rating points worse
  // than Texas A&M and three times as likely to reach the Final Four, because the 2 seed in its
  // way was the weakest of the four. That is the bracket working, not the model failing, and the
  // old assertion was passing on luck. What follows holds whatever the draw is.

  // 1. Across the field, better teams have better odds. Spearman, because the relationship is
  //    strongly curved: the odds fall away far faster than the ratings do.
  const direct = keys.filter((k) => R.reach[k][0] === 0);
  const rank = (arr, val) => arr.map((x, i) => [x, i]).sort((a, b) => b[0] - a[0])
    .reduce((m, [, i], r) => (m.set(i, r), m), new Map());
  const rs = direct.map((k) => ratings[k]), f4 = direct.map((k) => R.reach[k][5]);
  const rr = rank(rs), fr = rank(f4);
  const n = direct.length;
  let d2 = 0;
  for (let i = 0; i < n; i++) d2 += (rr.get(i) - fr.get(i)) ** 2;
  const rho = 1 - (6 * d2) / (n * (n * n - 1));
  assert.ok(rho > 0.85, `rating and Final Four odds should move together across the field (rho ${rho.toFixed(3)})`);

  // 2. Inside one region the draw IS shared, so there the ordering must be strict at the top: the
  //    1 seed is the likeliest team in its own region to come out of it.
  for (const region of REGIONS) {
    const here = direct.filter((k) => R.mc.regionOf?.[k] === region);
    if (here.length < 8) continue;
    const one = here.find((k) => R.mc.seedOf[k] === 1);
    if (!one) continue;
    for (const k of here) {
      if (k === one) continue;
      assert.ok(R.reach[one][5] >= R.reach[k][5],
        `in the ${region}, the 1 seed (${one}) should be the likeliest to reach the Final Four, not ${k}`);
    }
  }

  // 3. And the overall favourite should be among the top few by rating.
  const fav = keys.slice().sort((a, b) => R.reach[b][7] - R.reach[a][7])[0];
  const fr2 = byRating.findIndex((t) => t.slug === fav);
  assert.ok(fr2 >= 0 && fr2 < 8, `the favourite (${fav}) is only the ${fr2 + 1}th best team by rating`);
});

test("the field-level numbers are self-consistent", () => {
  const mc = R.mc;
  assert.ok(mc.chalkF4 >= 0 && mc.chalkF4 <= 1);
  assert.ok(mc.topSeedChamp > mc.chalkF4, "a 1 seed winning must be likelier than all four reaching the Final Four");
  assert.ok(mc.upsetsMean > 0 && mc.upsetsMean < mc.seedable, `mean upsets ${mc.upsetsMean} of ${mc.seedable}`);
  assert.equal(mc.upsetsHist.reduce((s, v) => s + v, 0), mc.T, "the upset histogram must hold every tournament");
  const mean = mc.upsetsHist.reduce((s, v, i) => s + v * i, 0) / mc.T;
  assert.ok(Math.abs(mean - mc.upsetsMean) < 0.05, "the upset histogram and its mean disagree");
  assert.ok(mc.mostLikelyF4.teams.length === 4, "a Final Four has four teams in it");
  assert.ok(mc.mostLikelyF4.p > 0 && mc.mostLikelyF4.p < 0.2,
    `one specific Final Four at ${(mc.mostLikelyF4.p * 100).toFixed(2)}% does not look like a real tournament`);
  assert.ok(mc.distinctF4 > 500, "a healthy bracket produces thousands of different Final Fours");
});

test("the simulation budget is spent where it matters", () => {
  assert.ok(R.measured < R.matchups, "the least likely matchups should fall back, not be simulated");
  assert.ok(R.fallbackWeight < 0.005,
    `the matchups that fell back carry ${(R.fallbackWeight * 100).toFixed(3)}% of a round's probability, which is too much to hand to a rating curve`);
  assert.ok(R.simulated <= 90000 * 1.02, `the budget was overspent: ${R.simulated}`);
  assert.ok(R.simulated > 90000 * 0.8, `the budget was underspent: ${R.simulated}`);
});

test("a bracket with no play-in games still balances", () => {
  const r = runBracket({
    rows, ratings, slots: noPlayIn(),
    budget: 40000, minSims: 30, maxSims: 400, tournaments: 4000, seed: 3, onProgress: () => {},
  });
  assert.equal(r.hasPlayIn, false);
  assert.equal(r.firstRound, 1);
  const ks = Object.keys(r.reach);
  assert.equal(ks.length, 64);
  for (const [round, n] of Object.entries({ 1: 64, 4: 8, 7: 1 })) {
    const sum = ks.reduce((s, k) => s + (r.reach[k][round] || 0), 0);
    assert.ok(Math.abs(sum - n) < 1e-6, `round ${round} sums to ${sum}, not ${n}`);
  }
});

test("the same seed gives the same bracket", () => {
  const go = () => runBracket({
    rows, ratings, slots, budget: 25000, minSims: 20, maxSims: 300, tournaments: 2000, seed: 77,
    onProgress: () => {},
  });
  const a = go(), b = go();
  assert.deepEqual(a.reach, b.reach, "the exact solution must be reproducible");
  assert.deepEqual(a.mc.champ, b.mc.champ, "the tournament run must be reproducible");
});

// ---- the field itself ------------------------------------------------------------------------
//
// These test js/bracket-field.js, which is who is in the tournament rather than what happens to
// them. The page used to take the top 68 by rating, which produced a field with no automatic bids
// and four 16-seed play-in games, neither of which is how a tournament is picked.

test("every conference sends a champion, and the rest get in on merit", () => {
  const bids = autoBids(byRating);
  const confs = new Set(byRating.map(confOf));
  assert.equal(bids.size, confs.size, "one automatic bid per conference, no more and no fewer");
  for (const [conf, team] of bids) {
    assert.equal(confOf(team), conf, `${team.slug} is not in ${conf}`);
    const best = byRating.filter((t) => confOf(t) === conf)[0];
    assert.equal(team.slug, best.slug, "the default champion is the conference's best team");
  }
  // And a forced champion is honoured, which is the whole point of the pickers on the page.
  const big = [...bids.keys()].find((c) => byRating.filter((t) => confOf(t) === c).length > 3);
  const second = byRating.filter((t) => confOf(t) === big)[1];
  const forced = autoBids(byRating, { [big]: second.slug });
  assert.equal(forced.get(big).slug, second.slug, "an overridden champion must stick");
});

test("the field is the right size, with the right split, in both formats", () => {
  for (const fmt of Object.values(FORMATS)) {
    const f = buildField(byRating, { format: fmt.key });
    assert.deepEqual(f.problems, [], `${fmt.key}: ${f.problems.join("; ")}`);
    const { missing, total, dupes } = fieldProblems(f.regions);
    assert.equal(missing, 0, `${fmt.key}: every slot is filled`);
    assert.deepEqual(dupes, [], `${fmt.key}: nobody is in twice`);
    assert.equal(total, fmt.size, `${fmt.key} holds ${fmt.size} teams`);
    assert.equal(slotsOf(f.regions).length, 64, "a bracket always has 64 slots");
    assert.equal(f.bids.length + f.atLarge.length, fmt.size);
    assert.equal(f.playIn.length, fmt.size - 64, `${fmt.key}: ${fmt.size - 64} play-in games`);
    // Automatic bids are not at-large teams and the seed list is everybody, once.
    const slugs = new Set(f.seedList.map((t) => t.slug));
    assert.equal(slugs.size, fmt.size, "the seed list holds the field exactly once");
    for (const t of f.bids) assert.ok(!f.atLarge.some((x) => x.slug === t.slug));
  }
});

test("a play-in game is champion against champion or at-large against at-large, never mixed", () => {
  // This is the defect the page shipped with. The First Four was four 16-seed games, as if every
  // play-in team were a weak conference champion. It never was: half those games are the last
  // at-large teams in, and they are seeded far higher.
  for (const fmt of Object.values(FORMATS)) {
    const f = buildField(byRating, { format: fmt.key });
    const bid = new Set(f.bids.map((t) => t.slug));
    let aq = 0, al = 0;
    for (const [a, b] of f.playIn) {
      const na = bid.has(a.slug), nb = bid.has(b.slug);
      assert.equal(na, nb, `${fmt.key}: ${a.slug} and ${b.slug} are not on the same side of the field`);
      if (na) aq++; else al++;
    }
    assert.equal(aq, (fmt.size - 64) / 2, `${fmt.key}: half the play-in games are champions`);
    assert.equal(al, (fmt.size - 64) / 2, `${fmt.key}: half the play-in games are at-large teams`);
  }
});

test("the play-in games land on the seed lines the format puts them on", () => {
  // 2027: the twelve weakest champions give four 15 seeds and eight 16 seeds. That is published,
  // so it is an assertion and not a preference. The at-large half lands wherever the last teams in
  // are good enough to be seeded, which is the 11 and 12 lines in any season worth the name.
  const lineOf = (f) => {
    const n = {};
    for (const region of f.regions) {
      for (const line of region.seeds) if (line.teams.length > 1) n[line.seed] = (n[line.seed] || 0) + 1;
    }
    return n;
  };
  const a = lineOf(buildField(byRating, { format: "f76" }));
  assert.equal(a[16], 4, "four 16-seed pairs, which is eight 16 seeds");
  assert.equal(a[15], 2, "two 15-seed pairs, which is four 15 seeds");
  const alLines = Object.keys(a).map(Number).filter((s) => s < 15);
  assert.equal(alLines.reduce((s, k) => s + a[k], 0), 6, "six at-large play-in games");
  for (const s of alLines) assert.ok(s >= 10 && s <= 13, `an at-large play-in game on the ${s} line`);

  const b = lineOf(buildField(byRating, { format: "f68" }));
  assert.equal(b[16], 2, "the old format put two pairs on the 16 line");
  assert.equal(Object.values(b).reduce((s, v) => s + v, 0), 4, "and four games in all");
});

test("a conference's first three teams are in different regions", () => {
  // The committee's own bracketing principle, and the one a reader checks first. The pass that
  // does this is greedy, so it is not guaranteed; if a season ever breaks it, that is worth
  // knowing rather than hiding, which is why the number here is zero and not a tolerance.
  for (const fmt of Object.values(FORMATS)) {
    const f = buildField(byRating, { format: fmt.key });
    const regionOf = new Map();
    for (const region of f.regions) {
      for (const line of region.seeds) for (const slug of line.teams) regionOf.set(slug, region.name);
    }
    const byConf = new Map();
    for (const t of f.seedList) {
      const c = confOf(t);
      if (!byConf.has(c)) byConf.set(c, []);
      byConf.get(c).push(t);
    }
    for (const [conf, list] of byConf) {
      const three = list.slice(0, 3).map((t) => regionOf.get(t.slug));
      assert.equal(new Set(three).size, three.length,
        `${fmt.key}: ${conf}'s first three teams are not in three different regions (${three.join(", ")})`);
    }
    // And nobody is piled up: with eleven or twelve teams a conference must average three a region.
    for (const region of f.regions) {
      const n = new Map();
      for (const line of region.seeds) {
        for (const slug of line.teams) {
          const c = confOf(byRating.find((t) => t.slug === slug));
          n.set(c, (n.get(c) || 0) + 1);
        }
      }
      for (const [c, k] of n) {
        const total = byConf.get(c).length;
        assert.ok(k <= Math.ceil(total / 4) + 1,
          `${fmt.key}: ${k} of ${c}'s ${total} teams are in the ${region.name}`);
      }
    }
  }
});

test("the 1 seeds are the four best teams, and the regions are snaked", () => {
  const f = buildField(byRating, { format: "f76" });
  const ones = f.regions.map((r) => r.seeds[0].teams[0]);
  assert.deepEqual(ones.slice().sort(), f.seedList.slice(0, 4).map((t) => t.slug).sort(),
    "the four best teams are the four 1 seeds");
  assert.equal(ones.length, new Set(ones).size);
  // A snake puts the best 1 seed with the worst 2 seed. Check the pairing is anti-correlated.
  const rank = new Map(f.seedList.map((t, i) => [t.slug, i]));
  const pairs = f.regions.map((r) => [rank.get(r.seeds[0].teams[0]), rank.get(r.seeds[1].teams[0])]);
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const xs = pairs.map((p) => p[0]), ys = pairs.map((p) => p[1]);
  const mx = mean(xs), my = mean(ys);
  const cov = xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0);
  assert.ok(cov < 0, `the 1 and 2 seeds should be paired against each other, not with (cov ${cov})`);
});

test("conference-mates do not meet in the play-in unless the field forces it", () => {
  // Found by a test on a day's fresh data, not in review: Georgia and Kentucky came out as the
  // eleventh and twelfth at-large teams in, adjacent pairing put them in a game together, and
  // because a pair is one entry that enters one region as a unit, that also forced a fifth SEC
  // team into a region that already had four.
  //
  // It is not always avoidable. With n teams on one side of the play-in and m of them from the
  // biggest conference there, every clash-free game spends at most one of those m, so
  // max(0, 2m - n) of them have to play each other and that is max(0, 2m - n) / 2 games. The
  // assertion is that the builder hits that floor exactly, not that it reaches zero, because
  // zero is a claim about the season rather than about the code.
  for (const fmt of Object.values(FORMATS)) {
    const f = buildField(byRating, { format: fmt.key });
    const bid = new Set(f.bids.map((t) => t.slug));
    for (const champs of [true, false]) {
      const games = f.playIn.filter(([a]) => bid.has(a.slug) === champs);
      const side = games.flat();
      if (!side.length) continue;
      const n = new Map();
      for (const t of side) n.set(confOf(t), (n.get(confOf(t)) || 0) + 1);
      const floor = Math.max(0, 2 * Math.max(...n.values()) - side.length) / 2;
      const actual = games.filter(([a, b]) => confOf(a) === confOf(b)).length;
      assert.equal(actual, floor,
        `${fmt.key}, ${champs ? "champions" : "at-large"} side: ${actual} same-conference games `
        + `where ${floor} is forced`);
    }
  }
});

test("the play-in's automatic half is exactly the weakest champions", () => {
  // The invariant, true by construction and in any season: the automatic side of the play-in
  // round holds the N weakest conference champions, where N is twice the number of games on that
  // side. Nothing about WHICH teams those are is asserted, because that changes every night.
  for (const fmt of Object.values(FORMATS)) {
    const f = buildField(byRating, { format: fmt.key });
    const bid = new Set(f.bids.map((t) => t.slug));
    const inPlayIn = f.playIn.flat().filter((t) => bid.has(t.slug)).map((t) => t.slug).sort();
    const weakest = f.bids.slice().sort((a, b) => a.rating - b.rating)
      .slice(0, fmt.size - 64).map((t) => t.slug).sort();
    assert.deepEqual(inPlayIn, weakest,
      `${fmt.key}: the champions in the play-in are not the weakest champions`);
  }
});

test("changing a conference champion changes the field and nothing else breaks", () => {
  const base = buildField(byRating, { format: "f76" });
  const conf = confOf(base.bids[0]);
  const members = byRating.filter((t) => confOf(t) === conf);
  const upset = members[members.length - 1];           // the worst team in the best conference wins it
  const f = buildField(byRating, { format: "f76", overrides: { [conf]: upset.slug } });

  assert.ok(f.seedList.some((t) => t.slug === upset.slug), "a conference champion is in the field");
  assert.ok(f.bids.some((t) => t.slug === upset.slug), "and it is in as the automatic bid");
  // The team it displaced is still in, because it is now the best team left over for an at-large.
  assert.ok(f.atLarge.some((t) => t.slug === base.bids[0].slug),
    "the conference's best team does not miss the tournament because it lost its final");

  // NOT asserted: that this team lands in the play-in round. It used to be, and it was wrong. The
  // worst team in the strongest conference is not one of the twelve worst champions in the
  // country; the bottom of a major league still rates above most one-bid league winners. The
  // assertion passed by 0.08 of a rating point until a night of games flipped it, which is the
  // definition of a test measuring the weather. The invariant that actually holds is in the test
  // above, and the case this one was reaching for is in the test below.
  const { missing, total, dupes } = fieldProblems(f.regions);
  assert.equal(missing, 0);
  assert.deepEqual(dupes, []);
  assert.equal(total, 76);
});

test("a champion weak enough really does drop into the play-in", () => {
  // Same idea as above, with a team chosen so the premise is guaranteed rather than hoped for:
  // the lowest-rated team that is the worst in its own conference. If winning a conference
  // tournament from there does not put you in the play-in, nothing would.
  const base = buildField(byRating, { format: "f76" });
  const worstOfEach = [...new Set(byRating.map(confOf))]
    .map((c) => byRating.filter((t) => confOf(t) === c).at(-1))
    .sort((a, b) => a.rating - b.rating);
  const upset = worstOfEach[0];
  const threshold = base.bids.slice().sort((a, b) => a.rating - b.rating)[11].rating;
  assert.ok(upset.rating < threshold,
    `the chosen team (${upset.slug}, ${upset.rating.toFixed(2)}) is not below the twelfth-weakest `
    + `champion (${threshold.toFixed(2)}), so this test cannot mean what it says`);

  const f = buildField(byRating, { format: "f76", overrides: { [confOf(upset)]: upset.slug } });
  assert.ok(f.playIn.flat().some((t) => t.slug === upset.slug),
    "a champion that bad belongs in the play-in round");
});

test("the bracket's own size claims match the tree it builds", () => {
  // js/bracket-worker.js opens by stating how many matchups a field can produce, and those two
  // numbers were wrong: "about 2,400" against a real 2,850, and "1,024 different national finals"
  // which is the figure for a clean 64-team bracket with no play-in games, not for the field this
  // actually builds. A header number nobody can check is how that survives, so check it.
  const tree = buildTree(slotsOf(F.regions));

  let total = 0;
  const byRound = new Map();
  for (const n of tree.nodes) {
    total += n.games.length;
    byRound.set(n.round, (byRound.get(n.round) || 0) + n.games.length);
  }
  const finals = byRound.get(tree.depth);

  assert.strictEqual(total, 2850, `the header says 2,850 conceivable matchups; the tree builds ${total}`);
  assert.strictEqual(finals, 1440, `the header says 1,440 conceivable finals; the tree builds ${finals}`);

  // And the thing the old numbers were confused with: a clean 64-team bracket really does have
  // 1,024 finals, 32 from each half. That is a different bracket.
  assert.strictEqual(32 * 32, 1024, "the 64-team figure the header used to quote");
});
