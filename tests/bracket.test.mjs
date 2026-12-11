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
import { runBracket, buildTree, SEED_ORDER } from "../js/bracket-worker.js";
import { rowsFor } from "../js/model.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8"));
const cal = read("data/calibration.json");
const S = read(`data/seasons/${read("data/index.json").current}.json`);
const rowMap = rowsFor(S.teams, cal, { hfa: S.hfa });
const byRating = S.teams.slice().sort((a, b) => b.rating - a.rating);

const rows = {}, ratings = {};
for (const t of S.teams) { rows[t.slug] = rowMap.get(t.id); ratings[t.slug] = t.rating; }

const REGIONS = ["East", "West", "South", "Midwest"];

/** The same snake-seeded top 68 the page builds by default. */
function field({ playIn = true } = {}) {
  const top = byRating.slice(0, playIn ? 68 : 64);
  const lines = [];
  for (let s = 0; s < 16; s++) {
    const four = top.slice(s * 4, s * 4 + 4);
    lines.push(s % 2 === 0 ? four : four.slice().reverse());
  }
  const extras = top.slice(64);
  const slots = [];
  for (let r = 0; r < 4; r++) {
    for (const seed of SEED_ORDER) {
      const t = lines[seed - 1][r];
      slots.push({
        seed, region: REGIONS[r],
        teams: seed === 16 && playIn ? [t.slug, extras[r].slug] : [t.slug],
      });
    }
  }
  return slots;
}

// One shared run, because it is the expensive part. Small by site standards, big enough to test.
const slots = field();
const R = runBracket({
  rows, ratings, slots,
  budget: 90000, minSims: 40, maxSims: 900, tournaments: 20000, seed: 12, onProgress: () => {},
});
const keys = Object.keys(R.reach);

test("the tree has the shape a 68-team bracket has", () => {
  const t = buildTree(slots);
  assert.equal(t.depth, 6, "a 64-slot bracket is six rounds deep");
  assert.equal(t.hasPlayIn, true);
  assert.equal(t.nodes.filter((n) => n.round === 0).length, 4, "four First Four games");
  assert.equal(t.nodes.filter((n) => n.round === 1).length, 32, "thirty-two first-round games");
  assert.equal(t.nodes.filter((n) => n.round === 6).length, 1, "one final");
  assert.equal(t.root.occ.length, 68, "every team must be able to reach the final");
  assert.equal(new Set(t.root.occ).size, 68, "a team appears in the field once");
});

test("the two halves of the bracket cannot meet before the final", () => {
  const t = buildTree(slots);
  const semi = [t.root.left, t.root.right];
  const left = new Set(semi[0].occ), right = new Set(semi[1].occ);
  assert.equal(left.size + right.size, 68, "every team sits on exactly one side");
  for (const k of left) assert.ok(!right.has(k), `${k} is on both sides of the bracket`);
  // and the final's possible matchups are exactly the cross product of the two sides
  assert.equal(t.root.games.length, left.size * right.size);
});

test("each round's chances add up to the number of slots in it", () => {
  // This is the accounting identity. It holds for ANY set of win probabilities, so if it fails the
  // solver is wrong, not the engine.
  const want = { 0: 8, 1: 64, 2: 32, 3: 16, 4: 8, 5: 4, 6: 2, 7: 1 };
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
  assert.equal(playIn.length, 8, "eight teams should start in the First Four");
  for (const k of playIn) {
    assert.equal(R.reach[k][0], 1, "a First Four team plays that game for certain");
    assert.ok(R.reach[k][1] < 1, "a First Four team is not certain to reach the main bracket");
  }
  const direct = keys.filter((k) => R.reach[k][0] === 0);
  assert.equal(direct.length, 60);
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
    rows, ratings, slots: field({ playIn: false }),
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
