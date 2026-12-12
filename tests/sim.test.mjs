// Tests for js/sim.js, the analytics layer.
//
// Everything a visitor reads on a matchup page comes out of one pass over 40,000 games, so a bug
// in here is invisible: the page still renders, the numbers are just wrong. These tests check the
// identities that have to hold no matter what the engine does.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { simulate, coverProb, overProb, quantile, marginBetween, odds, shape, keyFactors } from "../js/sim.js";
import { rowsFor } from "../js/model.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8"));
const cal = read("data/calibration.json");
const S = read(`data/seasons/${read("data/index.json").current}.json`);
const rows = rowsFor(S.teams, cal, { hfa: S.hfa });
const strong = S.teams[0], mid = S.teams[Math.floor(S.teams.length / 2)];
const A = rows.get(strong.id), B = rows.get(mid.id);

const N = 6000;
const res = simulate(A, B, { n: N, venue: "neutral", seed: 11 });

// A second, near-even matchup. The drivers can only be measured in a game that is actually in
// doubt, and the pair above is not: see "a driver's correlation collapses in a blowout" below.
// The top two teams by rating are the closest thing to a coin flip the season reliably offers.
const byRating = S.teams.slice().sort((a, b) => b.rating - a.rating);
const evenRes = simulate(rows.get(byRating[0].id), rows.get(byRating[1].id),
  { n: N, venue: "neutral", seed: 11 });

test("the probabilities are probabilities", () => {
  assert.ok(res.pA > 0 && res.pA < 1, `pA is ${res.pA}`);
  assert.ok(Math.abs(res.pA + res.pB + res.pTie - 1) < 1e-9, "pA + pB + pTie must be one");
  assert.equal(res.pTie, 0, "no simulated game may end tied; overtime is played out");
  assert.ok(res.pSE > 0 && res.pSE < 0.02, `standard error ${res.pSE} looks wrong for ${N} games`);
  // the reported standard error must be the binomial one for this many games
  const want = Math.sqrt((res.pA * (1 - res.pA)) / res.n);
  assert.ok(Math.abs(res.pSE - want) < want * 0.05, "the reported standard error is not the binomial one");
});

test("swapping the two sides mirrors the answer", () => {
  // The single most valuable invariant in here: if A beats B 70% of the time, then simulating
  // B against A must give 30%. Any home-court or opening-possession bias that leaked into one
  // side only would break this.
  const flip = simulate(B, A, { n: N, venue: "neutral", seed: 11 });
  assert.ok(Math.abs(res.pA - flip.pB) < 0.03,
    `A-vs-B gave ${res.pA.toFixed(3)} and B-vs-A gave ${flip.pB.toFixed(3)}`);
  assert.ok(Math.abs(res.margin.mean + flip.margin.mean) < 1.2,
    `margins should be equal and opposite: ${res.margin.mean.toFixed(2)} vs ${flip.margin.mean.toFixed(2)}`);
});

test("home court moves the number in the right direction, on both sides", () => {
  const home = simulate(A, B, { n: N, venue: "A_home", seed: 11 });
  const away = simulate(A, B, { n: N, venue: "B_home", seed: 11 });
  assert.ok(home.pA > res.pA, "playing at home must help");
  assert.ok(away.pA < res.pA, "playing away must hurt");
  assert.ok(home.margin.mean - away.margin.mean > 4,
    `home and away should differ by about twice the home edge, got ${(home.margin.mean - away.margin.mean).toFixed(2)}`);
});

test("the histograms hold every game and nothing else", () => {
  for (const [name, h] of Object.entries(res.hist)) {
    const sum = h.counts.reduce((s, v) => s + v, 0);
    assert.equal(sum, res.n, `the ${name} histogram holds ${sum} games, not ${res.n}`);
    assert.ok(h.counts[0] / res.n < 0.01 && h.counts[h.counts.length - 1] / res.n < 0.01,
      `the ${name} histogram is piling games up in its end bins, so its range is too narrow`);
  }
});

test("the histogram and the running mean tell the same story", () => {
  let s = 0, n = 0;
  res.hist.margin.counts.forEach((c, i) => { s += (res.hist.margin.lo + i) * c; n += c; });
  assert.ok(Math.abs(s / n - res.margin.mean) < 0.05,
    `histogram mean ${(s / n).toFixed(3)} against running mean ${res.margin.mean.toFixed(3)}`);
});

test("score, margin and total are consistent with each other", () => {
  assert.ok(Math.abs((res.scoreA.mean - res.scoreB.mean) - res.margin.mean) < 0.05, "A - B must be the margin");
  assert.ok(Math.abs((res.scoreA.mean + res.scoreB.mean) - res.total.mean) < 0.05, "A + B must be the total");
});

test("a spread is covered less often the bigger it gets", () => {
  let last = 1.1;
  for (const line of [-20, -10, -5, 0, 5, 10, 20]) {
    const p = coverProb(res, line);
    assert.ok(p >= 0 && p <= 1, `cover probability ${p} for line ${line}`);
    assert.ok(p <= last + 1e-9, `giving more points cannot make covering easier (${line}: ${p})`);
    last = p;
  }
});

test("a total goes over less often the bigger it gets", () => {
  let last = 1.1;
  for (const line of [110, 130, 145, 160, 180]) {
    const p = overProb(res, line);
    assert.ok(p >= 0 && p <= 1, `over probability ${p} for total ${line}`);
    assert.ok(p <= last + 1e-9, `a bigger total cannot be easier to clear (${line}: ${p})`);
    last = p;
  }
});

test("quantiles are ordered and sit inside the data", () => {
  const qs = [0.05, 0.25, 0.5, 0.75, 0.95].map((q) => quantile(res.hist.margin, q));
  for (let i = 1; i < qs.length; i++) assert.ok(qs[i] >= qs[i - 1], `quantiles out of order: ${qs.join(", ")}`);
  assert.ok(qs[0] >= res.margin.min && qs[qs.length - 1] <= res.margin.max, "a quantile escaped the simulated range");
  assert.ok(Math.abs(qs[2] - res.margin.mean) < 4, "the median margin should sit near the mean");
});

test("the chance of landing between two margins behaves like a probability", () => {
  const wide = marginBetween(res, -80, 80), narrow = marginBetween(res, -3, 3);
  assert.ok(wide > narrow, "a wider band must be more likely");
  assert.ok(wide > 0.98, `a band covering the whole histogram should hold everything, got ${wide.toFixed(4)}`);
  assert.ok(narrow > 0 && narrow < 0.3, `a three-point band should be narrow, got ${narrow.toFixed(3)}`);
  assert.equal(marginBetween(res, 5, -5), 0, "a band whose ends are the wrong way round holds nothing");
});

test("odds round-trip through the probability", () => {
  for (const p of [0.08, 0.3, 0.5, 0.62, 0.95]) {
    const o = odds(p);
    assert.ok(Math.abs(o.implied - p) < 1e-9, `odds(${p}).implied is ${o.implied}`);
    assert.ok(Math.abs(1 / o.decimal - p) < 1e-9, `decimal odds ${o.decimal} do not invert to ${p}`);
    const n = o.american;
    const back = n > 0 ? 100 / (n + 100) : -n / (-n + 100);
    assert.ok(Math.abs(back - p) < 0.02, `american ${n} implies ${back.toFixed(3)}, not ${p}`);
    assert.ok(typeof o.fractional === "string" && o.fractional.includes("/"), `fractional odds look wrong: ${o.fractional}`);
  }
});

test("the shape summary adds up", () => {
  const sh = shape(res);
  assert.ok(sh.nailBiter > 0 && sh.nailBiter < 1);
  assert.ok(sh.blowout15 >= sh.blowout20, "a 20-point gap cannot be more common than a 15-point one");
  assert.ok(Math.abs(sh.pace - res.pace.mean) < 1e-9, "the shape summary must report the same pace");
  assert.ok(sh.overtime >= 0 && sh.overtime < 0.2, `overtime share ${sh.overtime}`);
});

test("pace is reported in box-score possessions, not engine trips", () => {
  // The engine counts trips; an offensive rebound makes one possession into two trips. These two
  // numbers are near each other and mean different things, which is exactly how the wrong one got
  // onto the page once already.
  assert.ok(res.trips.mean > res.pace.mean,
    "trips should exceed possessions, because offensive rebounds extend a possession");
  const want = (strong.adj.tempo + mid.adj.tempo) / 2;
  assert.ok(Math.abs(res.pace.mean - want) < 2.5,
    `simulated pace ${res.pace.mean.toFixed(2)} against the two teams' adjusted pace ${want.toFixed(2)}`);
});

test("the drivers correlate with winning in the direction they should", () => {
  // Measured on the even matchup. This used to run on the lopsided one and passed for a long
  // time on a correlation of about 0.2, which drifted under the threshold the night Illinois
  // pulled far enough clear of the median team to win 99.4% of the time. Nothing was wrong with
  // the engine; the test was asking a question the matchup could not answer.
  assert.ok(evenRes.pA > 0.35 && evenRes.pA < 0.65,
    `the two best teams should be a near-even matchup, but pA is ${evenRes.pA.toFixed(3)}; `
    + "the correlations below mean little otherwise");

  const f = keyFactors(evenRes, { labelA: "A", labelB: "B" });
  assert.ok(f.length >= 10, "every driver should come back");
  const by = Object.fromEntries(f.map((x) => [x.key, x]));
  assert.ok(by.efgA.r > 0.15, `A shooting well should help A, got r=${by.efgA.r.toFixed(3)}`);
  assert.ok(by.efgB.r < -0.15, `B shooting well should hurt A, got r=${by.efgB.r.toFixed(3)}`);
  assert.ok(by.toA.r < 0, "A turning it over should hurt A");
  assert.ok(by.toB.r > 0, "B turning it over should help A");
  for (const d of f) {
    assert.ok(d.r >= -1 && d.r <= 1, `${d.key} has correlation ${d.r}`);
    for (const lv of d.levels || []) {
      assert.ok(lv.winRate >= 0 && lv.winRate <= 1, `${d.key} level win rate ${lv.winRate}`);
      assert.ok(lv.n > 0, `${d.key} reported a level with no games behind it`);
      assert.ok(Number.isFinite(lv.level), `${d.key} reported a level of ${lv.level}`);
    }
    // the levels of a driver that matters should go somewhere: flat levels mean a useless driver
    if (Math.abs(d.r) > 0.2 && d.levels && d.levels.length > 3) {
      const rates = d.levels.map((l) => l.winRate);
      assert.ok(Math.max(...rates) - Math.min(...rates) > 0.1,
        `${d.key} correlates at ${d.r.toFixed(2)} but its win rate barely moves across levels`);
    }
  }
});

test("a driver's correlation collapses in a blowout, and that is correct", () => {
  // Worth pinning, because it looks like a defect and is not, and because it is the thing that
  // broke the test above. How well a team shoots can only correlate with whether it wins while
  // winning is still in question. At 99% it wins whether it shoots well or not, so the
  // correlation goes to nothing while the underlying effect is unchanged.
  //
  //   Illinois v Houston   pA 60.8%   efgA.r  0.453
  //   Illinois v UConn     pA 65.9%   efgA.r  0.453
  //   Illinois v Cincinnati pA 85.0%  efgA.r  0.387
  //   Illinois v UMass     pA 99.4%   efgA.r  0.117
  //
  // So the direction must always hold and only the size may fall away. A page that ranked
  // drivers across matchups of different closeness would be comparing numbers that are not
  // comparable; js/pages/matchup.js ranks them within one matchup only.
  const lopsided = Object.fromEntries(
    keyFactors(res, { labelA: "A", labelB: "B" }).map((x) => [x.key, x]));
  const even = Object.fromEntries(
    keyFactors(evenRes, { labelA: "A", labelB: "B" }).map((x) => [x.key, x]));

  assert.ok(res.pA > evenRes.pA + 0.2, "the two matchups should differ in how close they are");
  assert.ok(lopsided.efgA.r > 0, "shooting well still helps, however lopsided the game");
  assert.ok(lopsided.efgB.r < 0, "the opponent shooting well still hurts");
  assert.ok(even.efgA.r > lopsided.efgA.r,
    `the closer game should show the stronger correlation: even ${even.efgA.r.toFixed(3)} `
    + `against lopsided ${lopsided.efgA.r.toFixed(3)}`);
});

test("the same seed gives the same answer", () => {
  const a = simulate(A, B, { n: 2000, seed: 42 });
  const b = simulate(A, B, { n: 2000, seed: 42 });
  assert.equal(a.pA, b.pA);
  assert.equal(a.margin.mean, b.margin.mean);
});

test("more simulations tighten the answer rather than move it", () => {
  const small = simulate(A, B, { n: 2000, seed: 3 });
  const big = simulate(A, B, { n: 20000, seed: 3 });
  assert.ok(big.pSE < small.pSE, "more games must mean a smaller standard error");
  assert.ok(Math.abs(big.pA - small.pA) < 4 * small.pSE,
    `the answer moved from ${small.pA.toFixed(3)} to ${big.pA.toFixed(3)}, more than sampling explains`);
});

test("progress is reported, in order, and finishes", () => {
  const seen = [];
  simulate(A, B, { n: 2000, seed: 1, onProgress: (p) => seen.push(p) });
  assert.ok(seen.length > 5, "a progress callback should be called more than a handful of times");
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i] >= seen[i - 1], "progress went backwards");
  assert.ok(seen[seen.length - 1] > 0.9, "progress never reached the end");
});
