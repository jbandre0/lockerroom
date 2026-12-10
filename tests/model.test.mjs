// Tests for js/model.js and the calibration it carries.
//
// model.js is the join between the statistics and the engine, and it is the part most likely to
// drift: if anybody edits tools/calibrate.mjs without editing model.js, the site starts predicting
// with inputs that nobody ever checked. These tests run against the real built season, so a broken
// rebuild fails here instead of silently shipping.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { rowFor, rowsFor, z3For, KNOBS, EMERGENT } from "../js/model.js";
import { IX, COLS, REF, matchup, playTracked, makeRng } from "../js/engine-lr.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8"));
const idx = read("data/index.json");
const cal = read("data/calibration.json");
const seasons = idx.seasons.map((s) => read(`data/seasons/${s.id}.json`));

test("every built season produces a usable row for every team", () => {
  for (const S of seasons) {
    const rows = rowsFor(S.teams, cal, { hfa: S.hfa });
    assert.equal(rows.size, S.teams.length, `season ${S.season}: row count does not match team count`);
    for (const t of S.teams) {
      const r = rows.get(t.id);
      assert.equal(r.length, 28, `${t.name}: wrong column count`);
      for (let i = 2; i < 28; i++) {
        assert.ok(Number.isFinite(r[i]), `${t.name}: ${COLS[i]} is ${r[i]}`);
      }
      assert.ok(typeof r[IX.Team] === "string" && r[IX.Team].length, `${t.name}: no name in the row`);
    }
  }
});

test("rows land inside the ranges real basketball occupies", () => {
  // Not "inside the clamps" - inside what actually happens. A clamp firing on a real team means
  // the stat pipeline produced something impossible, and the clamp is hiding it.
  const RANGE = {
    TEMPO: [56, 82], POSS: [56, 82], "2P%": [40, 64], "3P%": [25, 43], "FT%": [58, 83],
    TO: [6, 19], ST: [2.5, 12], "FTA/FGA": [0.18, 0.60], Z3: [2200, 7200], HFA: [0, 8],
  };
  const offenders = [];
  for (const S of seasons) {
    const rows = rowsFor(S.teams, cal, { hfa: S.hfa });
    for (const t of S.teams) {
      if (t.G < 8) continue;                       // very short records are legitimately extreme
      const r = rows.get(t.id);
      for (const [col, [lo, hi]] of Object.entries(RANGE)) {
        const v = r[IX[col]];
        if (v < lo || v > hi) offenders.push(`${S.season} ${t.short} ${col}=${v.toFixed(2)} outside ${lo}..${hi}`);
      }
    }
  }
  assert.deepEqual(offenders.slice(0, 12), [], `${offenders.length} rows left the real range`);
});

test("the three-point mapping is the straight line the calibration fitted", () => {
  const { a, b } = cal.z3;
  for (const tpr of [0.26, 0.33, 0.40, 0.47, 0.52]) {
    assert.ok(Math.abs(z3For(tpr, cal) - (a * tpr + b)) < 1e-6, `z3For is not using the fitted line at ${tpr}`);
  }
  // and it is monotonic across the whole real range, including past the clamps
  let last = -Infinity;
  for (let tpr = 0.1; tpr <= 0.6; tpr += 0.02) {
    const z = z3For(tpr, cal);
    assert.ok(z >= last, `z3For went backwards at tpr=${tpr.toFixed(2)}`);
    last = z;
  }
});

test("the calibration's probes actually bracket the real three-point range", () => {
  const tprs = cal.z3.probes.map((p) => p.tpr);
  assert.ok(Math.min(...tprs) < 0.27, "the probes do not reach the lowest-volume real teams");
  assert.ok(Math.max(...tprs) > 0.50, "the probes do not reach the highest-volume real teams");
  assert.ok(cal.z3.rms < 60, `the fitted line misses its own probes by ${cal.z3.rms.toFixed(1)}`);
});

test("the nine knobs are tuned and the emergent outputs are only checked", () => {
  for (const k of Object.values(KNOBS)) {
    assert.ok(cal.check[k], `calibration never checked the knob "${k}"`);
    assert.equal(cal.check[k].tuned, true, `"${k}" is listed as a knob but was not tuned`);
    assert.ok(Math.abs(cal.check[k].pctErr) < 0.5,
      `knob "${k}" is ${cal.check[k].pctErr.toFixed(3)}% off the real league; it should be inside 0.5%`);
  }
  for (const k of EMERGENT) {
    if (!cal.check[k]) continue;
    assert.equal(cal.check[k].tuned, false,
      `"${k}" is declared emergent but the calibration tuned it; one of the two is wrong`);
  }
});

test("the emergent outputs land close enough to be trusted, and the two that do not are named", () => {
  // These are consequences, not settings. They are allowed to be imperfect; they are not allowed
  // to be imperfect in silence. The two known-bad ones are rebounds, and the accuracy page says so.
  const KNOWN_BAD = new Set(["orb", "dr"]);
  for (const k of EMERGENT) {
    const c = cal.check[k];
    if (!c) continue;
    const limit = KNOWN_BAD.has(k) ? 15 : 0.5;
    assert.ok(Math.abs(c.pctErr) < limit,
      `emergent "${k}" is ${c.pctErr.toFixed(2)}% off, past its ${limit}% limit`);
  }
  for (const k of KNOWN_BAD) {
    assert.ok(Math.abs(cal.check[k].pctErr) > 2,
      `"${k}" is now accurate (${cal.check[k].pctErr.toFixed(2)}%) - good, take it off the known-bad list and off the accuracy page`);
  }
});

test("a real team's row makes the engine reproduce that team's pace and shot mix", () => {
  // End to end: adjusted line -> row -> simulation -> box score, compared back to the line.
  //
  // Pace is measured the way a box score measures it, FGA - OR + TO + 0.437 x FTA, which is what
  // a team's listed pace means. The engine's own counter counts TRIPS, and a possession that
  // continues after an offensive rebound is two trips but one possession, so that counter runs
  // about two high. The site used to print it as "possessions"; this test is here so that two
  // different units never get presented as one again.
  const boxPoss = (b) => (b.FGA - b.OR) + b.TO + 0.437 * b.FTA;
  const S = seasons.find((s) => s.season === cal.season) || seasons[0];
  const rows = rowsFor(S.teams, cal, { hfa: S.hfa });
  const picks = S.teams.slice().sort((a, b) => b.G - a.G).slice(0, 6);
  const rand = makeRng(17);
  for (const t of picks) {
    const r = rows.get(t.id);
    const m = matchup(r, r, "neutral");               // against a copy of itself: no opponent effect
    let pace = 0, trips = 0, tpa = 0, fga = 0;
    const N = 1500;
    for (let i = 0; i < N; i++) {
      const g = playTracked(m, rand, i % 2 ? "A" : "B", { box: true });
      pace += (boxPoss(g.boxA) + boxPoss(g.boxB)) / 2;
      trips += g.poss / 2;
      tpa += g.boxA.TPA + g.boxB.TPA;
      fga += g.boxA.FGA + g.boxB.FGA;
    }
    pace /= N; trips /= N;
    const tpr = tpa / fga;
    assert.ok(Math.abs(pace - t.adj.tempo) < 1.5,
      `${t.short}: adjusted pace ${t.adj.tempo.toFixed(1)}, simulated ${pace.toFixed(1)}`);
    assert.ok(trips > pace,
      `${t.short}: the engine's trip count should exceed box-score possessions, since offensive rebounds extend a possession`);
    assert.ok(Math.abs(tpr - t.adj.tpr) < 0.045,
      `${t.short}: adjusted 3PA share ${t.adj.tpr.toFixed(3)}, simulated ${tpr.toFixed(3)}`);
  }
});

test("the strength column is neutral, because team quality rides in the stat line", () => {
  // Hardwood's STR multiplier is disabled by its own calibration (strPerSrs is zero), so putting
  // a rating in here would do nothing. Keeping it pinned at 8 documents that.
  const S = seasons[0];
  const rows = rowsFor(S.teams, cal, { hfa: S.hfa });
  for (const t of S.teams) assert.equal(rows.get(t.id)[IX.STR], 8, `${t.short} has a non-neutral STR`);
});

test("a season's home-court advantage reaches the rows", () => {
  for (const S of seasons) {
    const r = rowFor(S.teams[0], cal, { hfa: S.hfa });
    assert.ok(Math.abs(r[IX.HFA] - S.hfa) < 1e-9, `season ${S.season}: HFA did not reach the row`);
  }
});
