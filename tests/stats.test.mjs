// Tests for js/stats.js, the team-page rankings.
//
// These exist because this shipped wrong. Every getter closed over the page's own team instead of
// taking the team it was handed, so the comparison set was one number repeated 365 times, nobody
// beat anybody, and a team rated 257th was reported as 1st in all ten categories. A rank that is
// wrong does not look wrong, so it needs a test that checks the SHAPE of the whole ranking rather
// than whether one number seems sensible.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { STAT_LINES, rankIn, strengthsFor } from "../js/stats.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8"));
const idx = read("data/index.json");
const seasons = idx.seasons.map((s) => read(`data/seasons/${s.id}.json`));

test("a getter must read the team it is given, not one it closed over", () => {
  // The direct test for the bug. Hand each getter two different teams; if it returns the same
  // number both times across a whole season, it is ignoring its argument.
  for (const S of seasons) {
    for (const s of STAT_LINES) {
      const seen = new Set(S.teams.map((t) => s.get(t)));
      assert.ok(seen.size > S.teams.length * 0.5,
        `${S.season} ${s.key}: only ${seen.size} distinct values across ${S.teams.length} teams`);
    }
  }
});

test("every stat ranks the whole league, not everyone first", () => {
  for (const S of seasons) {
    for (const s of STAT_LINES) {
      const ranks = S.teams.map((t) => rankIn(S.teams, t, s.get, s.higherBetter).rank).filter((r) => r != null);
      assert.ok(ranks.length > 300, `${S.season} ${s.key}: only ${ranks.length} teams ranked`);
      assert.equal(Math.min(...ranks), 1, `${S.season} ${s.key}: nobody is first`);
      assert.equal(Math.max(...ranks), ranks.length, `${S.season} ${s.key}: nobody is last`);
      assert.ok(new Set(ranks).size > ranks.length * 0.95,
        `${S.season} ${s.key}: ${new Set(ranks).size} distinct ranks among ${ranks.length} teams, which is not an ordering`);
    }
  }
});

test("rank one goes to the right end of the stat", () => {
  // The whole point of higherBetter. Fewer turnovers is better; more shooting is better. Getting
  // this backwards would be invisible on the page and wrong in exactly the way that matters.
  for (const S of seasons) {
    for (const s of STAT_LINES) {
      const vals = S.teams.map((t) => ({ t, v: s.get(t) })).filter((x) => Number.isFinite(x.v));
      const want = s.higherBetter
        ? vals.reduce((a, b) => (b.v > a.v ? b : a))
        : vals.reduce((a, b) => (b.v < a.v ? b : a));
      assert.equal(rankIn(S.teams, want.t, s.get, s.higherBetter).rank, 1,
        `${S.season} ${s.key}: the ${s.higherBetter ? "highest" : "lowest"} team is not ranked first`);
    }
  }
});

test("percentile and rank agree with each other", () => {
  const S = seasons[0];
  for (const t of S.teams.slice(0, 40)) {
    for (const s of STAT_LINES) {
      const { rank, pctile, n } = rankIn(S.teams, t, s.get, s.higherBetter);
      assert.ok(pctile > 0 && pctile <= 1, `${t.short} ${s.key}: percentile ${pctile}`);
      assert.ok(Math.abs(pctile - (n - rank + 1) / n) < 1e-9,
        `${t.short} ${s.key}: percentile ${pctile} does not match rank ${rank} of ${n}`);
    }
  }
});

test("a team's bars are not all the same length", () => {
  // What a visitor actually sees. A real team is good at some things and bad at others; ten full
  // bars in a row is the signature of the bug, so assert that signature can never come back.
  const S = seasons[0];
  for (const t of S.teams.slice(0, 25)) {
    const bars = strengthsFor(S.teams, t);
    assert.equal(bars.length, STAT_LINES.length, `${t.short}: a stat went missing`);
    const spread = Math.max(...bars.map((b) => b.value)) - Math.min(...bars.map((b) => b.value));
    assert.ok(spread > 0.15,
      `${t.short}: every bar is within ${spread.toFixed(3)} of every other, which is what "first in everything" looked like`);
    for (let i = 1; i < bars.length; i++) {
      assert.ok(bars[i].value <= bars[i - 1].value, `${t.short}: the bars came back out of order`);
    }
  }
});

test("a mid-table team reads as mid-table", () => {
  // An end-to-end sanity check against the thing that was reported: pick a team sitting in the
  // bottom third by rating and confirm the page would not call it elite at everything.
  const S = seasons[0];
  const sorted = S.teams.slice().sort((a, b) => b.rating - a.rating);
  const weak = sorted[Math.floor(sorted.length * 0.7)];
  const bars = strengthsFor(S.teams, weak);
  const firsts = bars.filter((b) => b.rank === 1).length;
  assert.ok(firsts <= 1, `${weak.short} is rated ${weak.rank}th overall but comes out first in ${firsts} categories`);
  const median = bars.map((b) => b.value).sort((a, b) => a - b)[Math.floor(bars.length / 2)];
  assert.ok(median < 0.75,
    `${weak.short} is rated ${weak.rank}th overall but its median category percentile is ${median.toFixed(2)}`);
});
