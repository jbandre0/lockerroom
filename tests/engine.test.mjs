// The engine tests. Two jobs:
//
//   1. PIN the carried-over core. js/engine.js is Hardwood's possession engine, copied in and
//      changed only by making three private things exported. Its probability tables were tuned by
//      hand over a long time and are not something to re-derive casually. If anybody edits it, the
//      parity test below fails loudly rather than quietly shifting every prediction on the site.
//
//   2. PROVE the two extensions do what they claim. Locker Room adds exactly two columns to the
//      engine, pace and three-point share, because the core holds both at a league constant. Each
//      one is checked by asking for a value and measuring what actually comes out.

import test from "node:test";
import assert from "node:assert/strict";
import { matchup, playTracked, makeRng, IX, COLS, REF } from "../js/engine-lr.js";
import * as core from "../js/engine.js";

// Recorded from the pinned core on the day it was carried over. Editing js/engine.js changes it,
// and that is exactly what this file is here to catch.
const EXPECTED_TABLE_HASH = 1269209353;

/** A stable deep hash: sorted keys, so property order cannot make it flap. */
function hashOf(v) {
  let h = 2166136261 >>> 0;
  const eat = (s) => {
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  };
  const walk = (x) => {
    if (Array.isArray(x)) { eat("["); for (const y of x) { walk(y); eat(","); } eat("]"); }
    else if (x && typeof x === "object") {
      eat("{");
      for (const k of Object.keys(x).sort()) { eat(k); eat(":"); walk(x[k]); eat(","); }
      eat("}");
    } else eat(typeof x + ":" + String(x));
  };
  walk(v);
  return h;
}

/** A plain league-average row, so a test changes one thing at a time. */
function baseRow(over = {}) {
  const r = new Array(28).fill(0);
  r[IX.Team] = "Test"; r[IX.Conf] = "Test"; r[IX.Games] = 30;
  r[IX.PPG] = 74.7; r[IX.REB] = 34.8; r[IX.ST] = 6.5; r[IX.BL] = 3.2; r[IX.TO] = 11.5;
  r[IX["FT%"]] = 72.5; r[IX["3P%"]] = 33.9;
  r[IX.OR] = 10.6 * 30; r[IX.DR] = 24.1 * 30; r[IX.FTA] = 20.4 * 30; r[IX.FGA] = 58.3 * 30;
  r[IX["2P%"]] = 51.7; r[IX["OEFG%"]] = 51.4; r[IX.STR] = 8; r[IX.HFA] = 3.55; r[IX.POSS] = 68.1;
  r[IX["OppOR/G"]] = 10.6; r[IX["OppeFG%"]] = 51.4; r[IX["Opp2P%"]] = 51.7; r[IX["Opp3P%"]] = 33.9;
  r[IX["OppTO%"]] = 17; r[IX["OppFTA/FGA"]] = 0.35; r[IX["FTA/FGA"]] = 0.35;
  r[IX.TEMPO] = 68.1; r[IX.Z3] = REF.z3;
  for (const k in over) r[IX[k]] = over[k];
  return r;
}

function run(rowA, rowB, { n = 4000, seed = 5, venue = "neutral" } = {}) {
  const m = matchup(rowA, rowB, venue);
  const rand = makeRng(seed);
  let winA = 0, poss = 0, a = 0, b = 0, tpa = 0, fga = 0, ot = 0;
  for (let i = 0; i < n; i++) {
    const g = playTracked(m, rand, i % 2 ? "A" : "B", { box: true });
    if (g.a > g.b) winA++;
    poss += g.poss; a += g.a; b += g.b; ot += g.ot ? 1 : 0;
    tpa += g.boxA.TPA + g.boxB.TPA;
    fga += g.boxA.FGA + g.boxB.FGA;
  }
  return { pA: winA / n, pace: poss / n / 2, ppgA: a / n, ppgB: b / n, tprSim: tpa / fga, pOT: ot / n };
}

test("the carried-over core still exposes what Locker Room builds on", () => {
  for (const name of ["possession", "firstFreeThrowMade", "wasOneAndOne", "TABLES", "pointsOf"]) {
    assert.ok(name in core, `js/engine.js must still export ${name}`);
  }
  const T = core.TABLES;
  for (const k of ["PT", "SECS", "FG_ATT", "FG_MADE", "TP_ATT", "TP_MADE", "DR_CODES"]) {
    assert.ok(Array.isArray(T[k]) || typeof T[k] === "object", `TABLES.${k} is missing`);
  }
});

test("the core's probability tables have not been edited", () => {
  // A checksum over every table the engine samples from. This is the parity pin: if it fails,
  // somebody changed the tuned core, and every number on the site moved with it.
  const h = hashOf(core.TABLES);
  assert.equal(h, EXPECTED_TABLE_HASH,
    `the pinned engine tables changed (hash ${h}) - this is never a routine edit`);
});

test("the 28 columns are in the order js/model.js writes them", () => {
  assert.equal(COLS.length, 28);
  assert.equal(COLS[26], "TEMPO");
  assert.equal(COLS[27], "Z3");
  // the 26 carried over from the core must keep their positions, or every row becomes nonsense
  assert.equal(IX.Team, 0);
  assert.equal(IX.POSS, 18);
  assert.equal(IX.STR, 16);
});

test("extension 1: asking for a pace actually produces that pace", () => {
  // The core holds pace near its own reference whatever POSS says. The extension scales the
  // engine's clock, so a requested pace should come back out.
  for (const want of [60, 65, 70, 76]) {
    const r = run(baseRow({ TEMPO: want, POSS: want }), baseRow({ TEMPO: want, POSS: want }), { n: 2500 });
    assert.ok(Math.abs(r.pace - want) < 1.2,
      `asked for ${want} possessions, simulated ${r.pace.toFixed(2)}`);
  }
});

test("extension 1: the core on its own does NOT vary pace, which is why the extension exists", () => {
  // This is the evidence for the change, kept as a test so the justification cannot rot.
  const slow = run(baseRow({ TEMPO: REF.tempo, POSS: 60 }), baseRow({ TEMPO: REF.tempo, POSS: 60 }), { n: 2500 });
  const fast = run(baseRow({ TEMPO: REF.tempo, POSS: 78 }), baseRow({ TEMPO: REF.tempo, POSS: 78 }), { n: 2500 });
  assert.ok(Math.abs(slow.pace - fast.pace) < 1.5,
    "with the TEMPO column pinned, POSS alone should barely move the simulated pace");
});

test("extension 2: asking for a three-point share actually produces that share", () => {
  const seen = [];
  for (const z of [3000, 4000, 5000, 6000]) {
    const r = run(baseRow({ Z3: z }), baseRow({ Z3: z }), { n: 2500 });
    seen.push(r.tprSim);
  }
  for (let i = 1; i < seen.length; i++) {
    assert.ok(seen[i] > seen[i - 1] + 0.03,
      `raising Z3 must raise the share of shots from three: ${seen.map((v) => v.toFixed(3)).join(" ")}`);
  }
  assert.ok(seen[0] < 0.33 && seen[seen.length - 1] > 0.45,
    `the extension should reach the real range (25-52%): got ${seen.map((v) => v.toFixed(3)).join(" ")}`);
});

test("two identical teams on a neutral floor are a coin flip", () => {
  const r = run(baseRow(), baseRow(), { n: 12000 });
  // 12,000 games gives a standard error of about 0.45 points, so 2 points of slack is generous
  assert.ok(Math.abs(r.pA - 0.5) < 0.02, `identical teams gave ${(r.pA * 100).toFixed(1)}% to A`);
  assert.ok(Math.abs(r.ppgA - r.ppgB) < 0.6, "identical teams should score the same");
});

test("home court is worth points, and the right side gets them", () => {
  const home = run(baseRow(), baseRow(), { n: 8000, venue: "A_home" });
  const away = run(baseRow(), baseRow(), { n: 8000, venue: "B_home" });
  assert.ok(home.pA > 0.57, `home team won only ${(home.pA * 100).toFixed(1)}%`);
  assert.ok(away.pA < 0.43, `away team won ${(away.pA * 100).toFixed(1)}%`);
});

test("a better team wins more often, monotonically", () => {
  // A realistic row moves its scoring with its shooting; model.js derives PPG from points per
  // possession for exactly this reason. Raising only the shooting columns leaves the row saying
  // "shoots like a great team, scores like an average one", and the engine splits the difference.
  const base = baseRow();
  let last = 0.5;
  for (const edge of [1, 3, 6, 10]) {
    const r = run(baseRow({ "2P%": 51.7 + edge, "3P%": 33.9 + edge, PPG: 74.7 + edge * 1.15 }), base, { n: 4000 });
    assert.ok(r.pA > last, `a +${edge} shooting edge should beat +${edge - 1}`);
    last = r.pA;
  }
  assert.ok(last > 0.82, `a +10 shooting edge should be dominant, got ${(last * 100).toFixed(1)}%`);
});

test("games never end tied, because overtime is played out", () => {
  const m = matchup(baseRow(), baseRow(), "neutral");
  const rand = makeRng(99);
  let ot = 0;
  for (let i = 0; i < 6000; i++) {
    const g = playTracked(m, rand, "A", { box: false });
    assert.notEqual(g.a, g.b, "a finished game must have a winner");
    if (g.ot) ot++;
  }
  assert.ok(ot > 0, "overtime must be reachable at all");
  // KNOWN GAP, pinned rather than hidden. The engine plays 0:12 exactly like 12:00: no intentional
  // fouling, no clock management. Real games funnel into ties far more often than a smooth margin
  // distribution does, so this rate is roughly half of real college basketball's. The bound below
  // is a tripwire: if it moves, either somebody modelled the endgame (good, update this) or
  // something broke (bad). tools/endgame.mjs measures the full shape of the gap.
  assert.ok(ot / 6000 > 0.015 && ot / 6000 < 0.045,
    `simulated overtime rate ${((ot / 6000) * 100).toFixed(2)}% left its known band`);
});

test("the margin distribution has no endgame in it, and the size of that gap is pinned", () => {
  // Real finals pile up at 3 to 5 points, because a team ahead by one gets fouled and shoots free
  // throws. The engine has no such mechanism, so its distribution is smooth through that band.
  // This test asserts the DEFECT, so that fixing it is a deliberate act with a failing test
  // attached, and so that it can never be quietly forgotten.
  const m = matchup(baseRow(), baseRow(), "neutral");
  const rand = makeRng(21);
  const h = new Array(40).fill(0);
  const N = 20000;
  for (let i = 0; i < N; i++) {
    const g = playTracked(m, rand, i % 2 ? "A" : "B", { box: false });
    h[Math.min(39, Math.abs(g.a - g.b))]++;
  }
  const band = (lo, hi) => h.slice(lo, hi + 1).reduce((s, v) => s + v, 0) / N;
  const oneTwo = band(1, 2), threeFive = band(3, 5);
  // Real 2025-26: 9.13% of games at 1-2 points and 17.02% at 3-5, a ratio of 1.86. The engine
  // gets about 1.44: free throws alone bunch some margins at three, but there is no deliberate
  // fouling to carry the rest of the way. See data/endgame.json, built by tools/endgame.mjs.
  const ratio = threeFive / oneTwo;
  assert.ok(ratio > 1.25 && ratio < 1.62,
    `3-5pt over 1-2pt ratio is ${ratio.toFixed(2)}; it was 1.44 when pinned and real basketball is 1.86. `
    + "If somebody modelled the endgame on purpose, raise this bound and update the accuracy page.");
});

test("the tracked box score adds up to the tracked score", () => {
  const m = matchup(baseRow(), baseRow(), "neutral");
  const rand = makeRng(3);
  for (let i = 0; i < 500; i++) {
    const g = playTracked(m, rand, i % 2 ? "A" : "B", { box: true });
    for (const [side, box] of [["a", g.boxA], ["b", g.boxB]]) {
      const twos = box.FGM - box.TPM;
      assert.equal(twos * 2 + box.TPM * 3 + box.FTM, g[side],
        `${side}: box score does not reconstruct the final score`);
      assert.ok(box.FGM <= box.FGA, "made more field goals than it attempted");
      assert.ok(box.TPM <= box.TPA, "made more threes than it attempted");
      assert.ok(box.TPA <= box.FGA, "took more threes than field goals");
      assert.ok(box.FTM <= box.FTA, "made more free throws than it attempted");
    }
  }
});

test("the same seed gives the same game, every time", () => {
  const go = () => {
    const m = matchup(baseRow({ "2P%": 55 }), baseRow(), "A_home");
    const rand = makeRng(1234);
    return Array.from({ length: 50 }, (_, i) => playTracked(m, rand, i % 2 ? "A" : "B", { box: false }))
      .map((g) => `${g.a}-${g.b}`).join(",");
  };
  assert.equal(go(), go(), "the simulation must be reproducible from its seed");
});
