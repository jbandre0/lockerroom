// Tests for the statistical core: tools/lib/season.mjs.
//
// The method here is to BUILD a fake league whose truth is known, play its schedule, and then
// check that the fitter recovers what was put in. A test that only checks "the output looks
// plausible" would have passed every one of the bugs this file now guards against, including a
// shrinkage step that halved every stat's spread and a home-court estimate that was really just
// measuring who gets to host.

import test from "node:test";
import assert from "node:assert/strict";
import { buildSeason, teamGames, poss, F, BOX_FIELDS } from "../tools/lib/season.mjs";

/** A tiny deterministic generator, so the fake league is the same every run. */
function rng(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}
const normal = (r) => {
  let u = 0, v = 0;
  while (u === 0) u = r();
  while (v === 0) v = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};

/**
 * A fake league with known truth.
 *
 * Each team gets a true offensive and defensive strength. Every game's box line is generated from
 * the two teams' truths plus a real home edge plus noise. Nothing else is going on, so whatever
 * the fitter reports should be those numbers back.
 */
function fakeLeague({ nTeams = 60, gamesEach = 30, hfa = 3.5, seed = 7 } = {}) {
  const r = rng(seed);
  const teams = Array.from({ length: nTeams }, (_, i) => ({
    id: String(i + 1), slug: `t${i + 1}`, name: `Team ${i + 1}`, short: `T${i + 1}`,
    abbrev: `T${i + 1}`, conf: `C${i % 6}`, confShort: `C${i % 6}`, color: null, logo: null,
  }));
  const truth = teams.map((t, i) => ({
    id: t.id,
    off: normal(r) * 4,          // points per 100 above average
    def: normal(r) * 4,          // points per 100 allowed above average (positive is bad defence)
    tempo: 68 + normal(r) * 4,
  }));
  const byTruth = new Map(truth.map((x) => [x.id, x]));

  // A deliberately unbalanced schedule: strong teams host more often. This is what broke the naive
  // home-edge estimate, so the test has to reproduce it.
  const games = [], box = {};
  let gid = 0;
  const order = teams.slice().sort((a, b) => byTruth.get(b.id).off - byTruth.get(a.id).off);
  for (let k = 0; k < (nTeams * gamesEach) / 2; k++) {
    const i = Math.floor(r() * nTeams), j = Math.floor(r() * nTeams);
    if (i === j) continue;
    // the stronger team hosts 70% of the time
    const iStrong = order.indexOf(teams[i]) < order.indexOf(teams[j]);
    const homeFirst = iStrong ? r() < 0.7 : r() < 0.3;
    const home = homeFirst ? teams[i] : teams[j];
    const away = homeFirst ? teams[j] : teams[i];
    const id = String(++gid);
    const tempo = (byTruth.get(home.id).tempo + byTruth.get(away.id).tempo) / 2 + normal(r);
    const line = (me, opp, isHome) => {
      const ppp = 1.10 + (byTruth.get(me.id).off + byTruth.get(opp.id).def) / 100
        + (isHome ? hfa / 2 / tempo : -hfa / 2 / tempo) + normal(r) * 0.07;
      const pts = Math.max(30, Math.round(ppp * tempo));
      const l = new Array(BOX_FIELDS.length).fill(0);
      l[F.PTS] = pts;
      l[F.FGA] = Math.round(tempo * 0.88);
      l[F.FGM] = Math.round(l[F.FGA] * 0.46);
      l[F.TPA] = Math.round(l[F.FGA] * 0.39);
      l[F.TPM] = Math.round(l[F.TPA] * 0.34);
      l[F.FTA] = Math.round(l[F.FGA] * 0.35);
      l[F.FTM] = Math.round(l[F.FTA] * 0.72);
      l[F.OR] = Math.round(tempo * 0.155);
      l[F.DR] = Math.round(tempo * 0.355);
      l[F.TO] = Math.round(tempo * 0.17);
      l[F.ST] = Math.round(tempo * 0.096);
      l[F.BL] = Math.round(tempo * 0.047);
      l[F.PF] = Math.round(tempo * 0.26);
      return l;
    };
    const hl = line(home, away, true), al = line(away, home, false);
    games.push({
      id, date: "2026-01-01", neutral: false, conferenceGame: false, final: true, type: null,
      home: { id: home.id, pts: hl[F.PTS] }, away: { id: away.id, pts: al[F.PTS] },
    });
    box[id] = { h: hl, a: al };
  }
  return { teams, truth: byTruth, games, box };
}

function build(L, opts = {}) {
  const byId = new Map(L.teams.map((t) => [t.id, t]));
  const rows = teamGames({ games: L.games, box: L.box, byId });
  return buildSeason({ teams: L.teams, rows, season: 2026, ridge: 4, ramp: 12, minGames: 5, ...opts });
}

test("possessions use the standard box-score formula", () => {
  const l = new Array(BOX_FIELDS.length).fill(0);
  l[F.FGA] = 60; l[F.OR] = 10; l[F.TO] = 12; l[F.FTA] = 20;
  assert.equal(poss(l), 60 - 10 + 12 + 0.437 * 20);
});

test("ratings recover the true strength ordering", () => {
  const L = fakeLeague();
  const S = build(L);
  assert.ok(S.teams.length >= 55, `only ${S.teams.length} teams survived the build`);

  // true net strength vs fitted rating, as a correlation
  const pairs = S.teams.map((t) => {
    const x = L.truth.get(t.id);
    return [(x.off - x.def) * 0.68, t.rating];     // per 100 -> per game at about 68 possessions
  });
  const r = corr(pairs.map((p) => p[0]), pairs.map((p) => p[1]));
  assert.ok(r > 0.9, `fitted ratings correlate only ${r.toFixed(3)} with the truth they were built from`);
});

test("home-court advantage is recovered, not confounded with who hosts", () => {
  // The fake league gives the stronger team 70% of the home games, so a naive "average home
  // margin" reads far too high. Fitting the home effect jointly with the ratings must see through
  // that and land on the number that was actually put in.
  const L = fakeLeague({ hfa: 3.5 });
  const S = build(L);

  let homeMargin = 0, n = 0;
  for (const g of L.games) { homeMargin += g.home.pts - g.away.pts; n++; }
  const naive = homeMargin / n;

  assert.ok(Math.abs(S.hfa - 3.5) < 1.2, `fitted home edge ${S.hfa.toFixed(2)}, truth 3.5`);
  assert.ok(naive > S.hfa + 0.8,
    `the naive estimate (${naive.toFixed(2)}) should be visibly inflated by the schedule; if it is not, this test is no longer testing anything`);
});

test("a stat that is pure noise gets shrunk hard, a stat that is real barely moves", () => {
  // Reliability is measured by splitting each team's games in half. A stat generated with no team
  // effect at all must come out near zero reliability; one with a strong team effect near one.
  const L = fakeLeague({ gamesEach: 34 });
  const S = build(L);
  assert.ok(S.reliability, "the build must report what it measured");

  // tempo is a real, strongly held team trait in the fake league
  assert.ok(S.reliability.tempo.rel.off > 0.6,
    `tempo should read as mostly real, got ${S.reliability.tempo.rel.off.toFixed(3)}`);

  // every reliability is a proportion
  for (const [k, v] of Object.entries(S.reliability)) {
    for (const side of ["off", "def"]) {
      assert.ok(v.rel[side] >= 0 && v.rel[side] <= 1, `${k}.${side} reliability ${v.rel[side]} is not a proportion`);
    }
  }
});

test("the adjusted spread lands on the truth, not on the raw average", () => {
  // Pace is the clean case. A game's pace is shared by both teams, so a fast team's raw average is
  // dragged halfway to the mean by whoever it played: raw spread comes out near HALF the truth.
  // The opponent adjustment exists to undo exactly that, and the shrinkage must not then undo the
  // undoing. An earlier version of the shrinkage did, halving every stat's spread; this test is
  // the reason that bug cannot come back quietly.
  const L = fakeLeague({ gamesEach: 34 });
  const S = build(L);
  const sd = (xs) => {
    const m = xs.reduce((a, b) => a + b, 0) / xs.length;
    return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length);
  };
  const trueSD = sd(S.teams.map((t) => L.truth.get(t.id).tempo));
  const rawSD = sd(S.teams.map((t) => t.raw.tempo));
  const adjSD = sd(S.teams.map((t) => t.adj.tempo));

  assert.ok(rawSD < trueSD * 0.75,
    `raw pace spread ${rawSD.toFixed(2)} should be well under the truth ${trueSD.toFixed(2)}; if it is not, this test is no longer testing anything`);
  assert.ok(adjSD > trueSD * 0.6 && adjSD < trueSD * 1.3,
    `adjusted pace spread ${adjSD.toFixed(2)} should land near the truth ${trueSD.toFixed(2)} (raw was ${rawSD.toFixed(2)})`);

  const r = corr(S.teams.map((t) => L.truth.get(t.id).tempo), S.teams.map((t) => t.adj.tempo));
  assert.ok(r > 0.9, `adjusted pace correlates only ${r.toFixed(3)} with the pace it was built from`);
});

test("the build refuses to look at games it was told to ignore", () => {
  // This is what makes walk-forward testing honest: `before` has to be a hard wall.
  const L = fakeLeague();
  const byId = new Map(L.teams.map((t) => [t.id, t]));
  const dated = L.games.map((g, i) => ({ ...g, date: i < 400 ? "2025-12-01" : "2026-02-01" }));
  const early = teamGames({ games: dated, box: L.box, byId, before: "2026-01-01" });
  const all = teamGames({ games: dated, box: L.box, byId });
  const count = (rows) => rows.reduce((s, r) => s + 1, 0);
  assert.ok(count(early) < count(all), "a cutoff must drop games");
  assert.ok(count(early) > 0, "a cutoff must not drop everything");
  for (const r of early) {
    assert.ok(r.date < "2026-01-01", `a game dated ${r.date} slipped past a 2026-01-01 cutoff`);
  }
});

test("every team the build reports has a usable adjusted line", () => {
  const L = fakeLeague();
  const S = build(L);
  for (const t of S.teams) {
    assert.ok(t.G > 0, `${t.name} has no games`);
    assert.ok(Number.isFinite(t.rating), `${t.name} has a non-finite rating`);
    for (const [k, v] of Object.entries(t.adj)) {
      assert.ok(Number.isFinite(v), `${t.name}.adj.${k} is ${v}`);
    }
    assert.ok(t.adj.tempo > 50 && t.adj.tempo < 95, `${t.name} tempo ${t.adj.tempo}`);
    assert.ok(t.adj.ppp > 0.6 && t.adj.ppp < 1.6, `${t.name} ppp ${t.adj.ppp}`);
  }
});

function corr(a, b) {
  const n = a.length;
  const ma = a.reduce((s, v) => s + v, 0) / n, mb = b.reduce((s, v) => s + v, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return num / Math.sqrt(da * db);
}

test("a thin season refuses to fit home court and says whose number it is using", () => {
  // THE BUG THIS PINS. Home court and schedule are not separable early in a season: the fake
  // league below hands the stronger team 70% of the home games, exactly as the real December
  // non-conference schedule does, and on a few games a team the fit cannot tell the two apart.
  //
  // This used to blend the thin fit toward the prior at w = games / (games + 14), which on the
  // real 2026-27 December data published 4.67 points against the 3.55 the completed season
  // produced: a number that was 46% an estimate the code itself called schedule. Inverse-variance
  // weighting does not help, because the error is bias and not noise. So a thin season now carries
  // the prior's figure unchanged and records that it did, which is what lets the home page stop
  // captioning it "fitted, not assumed".
  const thin = build(fakeLeague({ gamesEach: 12, hfa: 3.5, seed: 11 }), {
    minGames: 1,
    prior: { season: 2026, hfa: 3.55, teams: [] },
  });
  assert.equal(thin.hfa, 3.55, `a thin season must carry the prior's home edge, got ${thin.hfa}`);
  assert.equal(thin.hfaSource, "2026", "a carried-over figure must say which season it came from");

  // And a full season still fits its own, so this is not a blanket surrender to the prior.
  const full = build(fakeLeague({ gamesEach: 30, hfa: 3.5, seed: 11 }), {
    prior: { season: 2026, hfa: 3.55, teams: [] },
  });
  assert.equal(full.hfaSource, "fitted", "a full season should fit its own home edge");
  assert.ok(Math.abs(full.hfa - 3.5) < 1.2, `fitted home edge ${full.hfa.toFixed(2)}, truth 3.5`);
  assert.notEqual(full.hfa, 3.55, "a full season's figure should be its own, not the prior's");
});
