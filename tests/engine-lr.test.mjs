// Tests for the Locker Room extensions in js/engine-lr.js.
//
// CLAUDE.md asks that every extension come with a test that also asserts what the pinned core in
// js/engine.js does WITHOUT it, so that a change to the extension can never be mistaken for a
// change to the core. Each test here therefore runs the same matchup twice, once with the
// extension switched off, and checks both the old behaviour and the new.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { matchup, playTracked, makeRng, LATE, TEAM_REB, VERSION } from "../js/engine-lr.js";
import { rowsFor } from "../js/model.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8"));
const S = read("data/seasons/2026.json");
const cal = read("data/calibration.json");
const rows = rowsFor(S.teams, cal, { hfa: S.hfa });
const byRating = S.teams.slice().sort((a, b) => b.rating - a.rating);

/** Two teams close enough that the end of the game actually matters. */
const A = byRating[30], B = byRating[34];
const rowA = rows.get(A.id), rowB = rows.get(B.id);

function run(n, { late } = {}) {
  const m = matchup(rowA, rowB, "neutral", { late: late === false ? undefined : late });
  const rand = makeRng(99);
  const out = { ot: 0, b12: 0, b35: 0, fouled: 0, n, margins: [], total: 0 };
  for (let i = 0; i < n; i++) {
    const r = playTracked(m, rand, i % 2 ? "A" : "B", { box: false, late: late === false ? false : late });
    const d = Math.abs(r.a - r.b);
    if (r.ot) out.ot++;
    if (d <= 2) out.b12++;
    if (d >= 3 && d <= 5) out.b35++;
    out.fouled += r.fouled;
    out.total += r.a + r.b;
    out.margins.push(d);
  }
  return out;
}

test("the module reports which version of the extensions it is", () => {
  assert.equal(VERSION, "lr2");
});

test("without the endgame the core never fouls on purpose, with it it does", () => {
  const off = run(4000, { late: false });
  assert.equal(off.fouled, 0, "the pinned core has no notion of a deliberate foul");
  const on = run(4000);
  assert.ok(on.fouled > 0, "the endgame rules must produce deliberate fouls");
  // Most games are not close enough to foul in, so this is well under one a game.
  assert.ok(on.fouled / on.n < 3, `${(on.fouled / on.n).toFixed(2)} deliberate fouls a game is too many`);
});

test("the endgame moves margins out of the one-and-two band into three-to-five", () => {
  // This is the whole point of it, and the direction is not negotiable even though the size is
  // small. tools/endgame.mjs measures it against the real league: 3-5 against 1-2 is 1.89 in
  // reality, 1.40 from the core and 1.58 with these rules, so this closes about a third of the
  // gap and the rest is pinned on the accuracy page.
  const off = run(12000, { late: false });
  const on = run(12000);
  const rOff = off.b35 / off.b12, rOn = on.b35 / on.b12;
  assert.ok(rOn > rOff,
    `the endgame should raise the 3-5 to 1-2 ratio, got ${rOn.toFixed(2)} against ${rOff.toFixed(2)}`);
});

test("the endgame does not quietly change how many points a game has in it", () => {
  // Deliberate fouls add free throws, so the total may drift, but a mechanism meant to reshape
  // the last thirty seconds must not move the scoreboard by a basket.
  const off = run(8000, { late: false });
  const on = run(8000);
  const d = Math.abs(on.total / on.n - off.total / off.n);
  assert.ok(d < 2, `the endgame moved the average total by ${d.toFixed(2)} points`);
});

test("playing to the score pulls the two sides together, and only when it is on", () => {
  const m = matchup(rowA, rowB, "neutral");
  assert.ok(Array.isArray(m.ladder) && m.ladder.length === LATE.revertSteps);
  const [a0, b0] = m.ladder[0];
  const [aN, bN] = m.ladder[m.ladder.length - 1];
  // Rung zero is the sides exactly as the core built them.
  assert.equal(a0.H, m.sA.H);
  assert.equal(b0.H, m.sB.H);
  // The top rung is closer together than the bottom one, on every threshold that differs.
  const gap0 = Math.abs(a0.H - b0.H), gapN = Math.abs(aN.H - bN.H);
  assert.ok(gapN < gap0, `the top rung should be closer together: ${gapN.toFixed(3)} against ${gap0.toFixed(3)}`);
  assert.ok(gapN > 0, "it narrows the gap, it does not erase it");
});

test("the reversion is deliberately mild, and the reason is on file", () => {
  // This used to cite a slope of 0.99 as shipped against 1.39 "with reversion strong enough to fix
  // the blowout rate", from nothing. tools/separation.mjs --variants now sweeps the strength and
  // writes what it finds to data/separation.json, so the real trade-off is readable: the band
  // barely moves and the slope does. Whoever raises this re-runs that and shows both.
  assert.ok(LATE.revertMax <= 0.6, "reversion past 0.6 costs more in slope than it buys in shape");
});

test("late-game options passed to playTracked actually reach the ladder", () => {
  // They did not. matchup() precomputes the ladder from ITS options and playTracked read that
  // precomputed ladder unconditionally, so `late: { revertMax: ... }` picked a rung by the new
  // setting and then looked it up in a ladder built from the old one. Every caller that tried to
  // vary the reversion got the shipped behaviour back and no warning, which made the reversion
  // look inert and is exactly how the unmeasured 1.39 survived.
  const m = matchup(rowA, rowB, "neutral");
  const band = (late) => {
    const rand = makeRng(5);
    let big = 0;
    for (let i = 0; i < 1500; i++) {
      const r = playTracked(m, rand, i % 2 ? "A" : "B", { box: false, late });
      if (Math.abs(r.a - r.b) >= 11) big++;
    }
    return big / 1500;
  };
  const mild = band({ revertMax: 0.0 }), hard = band({ revertMax: 0.95 });
  assert.ok(Math.abs(hard - mild) > 0.005,
    `revertMax must change the result: got ${mild.toFixed(4)} and ${hard.toFixed(4)}`);

  // And the default path is untouched: no option means the matchup's own ladder, same as asking
  // for the shipped value by name. If this drifts, the fix above changed shipped behaviour.
  assert.strictEqual(band(undefined), band({ revertMax: LATE.revertMax }),
    "omitting `late` must be identical to passing the shipped reversion");
});

test("the box score reports team rebounds, and the core credits a rebounder for every miss", () => {
  assert.ok(TEAM_REB > 0.05 && TEAM_REB < 0.12, "the measured share is 8.1% of defensive rebounds");
  const m = matchup(rowA, rowB, "neutral");
  const rand = makeRng(3);
  let dr = 0, trb = 0, or_ = 0, fgMiss = 0, n = 0;
  for (let i = 0; i < 1200; i++) {
    const r = playTracked(m, rand, i % 2 ? "A" : "B", { box: true });
    for (const [o, d] of [[r.boxA, r.boxB], [r.boxB, r.boxA]]) {
      dr += d.DR; trb += d.TRB; or_ += o.OR; fgMiss += o.FGA - o.FGM; n++;
    }
  }
  assert.ok(trb > 0, "team rebounds must be reported, not silently dropped");
  // Undoing the convention gets back to the core's own count: every miss has a rebounder.
  const credited = (or_ + dr + trb) / fgMiss;
  assert.ok(credited > 1.10, `the core credits more than one rebound per field-goal miss, got ${credited.toFixed(3)}`);
  const reported = (or_ + dr) / fgMiss;
  assert.ok(reported > 1.05 && reported < 1.12,
    `reported rebounds per miss should sit near the real league's 1.077, got ${reported.toFixed(3)}`);
});

test("the gain correction is on file for steals and refused for turnovers", () => {
  // tools/dispersion.mjs measured the engine amplifying the steal spread by 1.75 and the turnover
  // spread by 1.39. Steals take the correction. Turnovers do not, because they set how many
  // possessions each side gets, and correcting them pushed the separation slope from 0.99 to
  // 1.05. The refusal is in MARGIN_CRITICAL in that tool, so this asserts it stayed refused.
  assert.ok(cal.gain, "the calibration should carry a gain block");
  assert.ok(cal.gain.stl > 0.3 && cal.gain.stl < 1, `steals should be narrowed, got ${cal.gain.stl}`);
  assert.equal(cal.gain.tov, undefined, "the turnover gain is refused on purpose");
  assert.ok(Number.isFinite(cal.mu.stl), "a gain needs the mean it pivots around");
});

test("a gain moves nobody's league average", () => {
  // The gain is applied around the league mean, so the mean of the knob across teams must be
  // unchanged whatever the gain is. If this breaks, every level correction is wrong too.
  const withGain = S.teams.map((t) => rows.get(t.id)[5]);          // IX.ST
  const plain = rowsFor(S.teams, { ...cal, gain: {}, mu: {} }, { hfa: S.hfa });
  const without = S.teams.map((t) => plain.get(t.id)[5]);
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  assert.ok(Math.abs(mean(withGain) - mean(without)) < 0.05,
    `the gain moved the league steal average by ${(mean(withGain) - mean(without)).toFixed(3)}`);
  const sd = (a) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))); };
  assert.ok(sd(withGain) < sd(without), "the gain must narrow the spread it was fitted to narrow");
});
