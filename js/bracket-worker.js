// Tournament odds, off the main thread.
//
// HOW THIS WORKS, because the method matters more than the output.
//
// The shipped field has 2,850 matchups that could possibly happen, of which 1,440 are national
// finals, because any team from the top half can meet any team from the bottom half. (Those two
// counts were written here as "about 2,400" and "1,024" for a long time. 1,024 is the figure for
// a clean 64-team bracket with no play-in games, which is not what this builds; buildTree() over
// the real slots is what the numbers above come from, and tests/bracket.test.mjs now pins them.)
// Simulating every one at full depth would be a waste, because almost all of them are nearly
// impossible. A 16 seed meeting a 15 seed in the final is a real bracket path and it is also
// never going to happen.
//
// So the work is allocated, not spread evenly:
//
//   1. Build the bracket tree, including the play-in games.
//   2. Estimate every matchup's chance of HAPPENING with a cheap rating curve, and propagate that
//      through the tree. It is mostly used to decide where to spend simulations. It does NOT
//      "never enter the answer", which is what this comment used to claim: the matchups below the
//      `cover` threshold are not simulated at all and keep their rating-curve estimate, so the
//      curve carries whatever probability mass was dropped. That mass is measured, not assumed,
//      and comes back in the result as `fallbackWeight` (about 8e-5 of a node at the default
//      cover of 0.9995). Small is not the same as zero, and the page reports it.
//   3. Simulate each possible matchup possession by possession, with a count proportional to how
//      likely it is to occur, floored so that nothing is left unmeasured and capped so that the
//      first round does not eat the budget.
//   4. Solve the bracket EXACTLY from those pairwise numbers, by dynamic programming. Every team's
//      odds of reaching every round come out as an exact consequence of the simulated matchups,
//      with no tournament-level Monte Carlo noise at all.
//   5. Then run tens of thousands of whole tournaments anyway, because exact per-team odds cannot
//      answer questions about the field as a whole: how often all four top seeds survive, how many
//      upsets to expect, which Final Four is the single most likely one.
//
// Steps 4 and 5 agree to within Monte Carlo error, which is a free correctness check on both.

import { matchup, playTracked, makeRng } from "./engine-lr.js";

// Bracket order inside a region: pair these up and the seeds meet in the right rounds.
export const SEED_ORDER = [1, 16, 8, 9, 5, 12, 4, 13, 6, 11, 3, 14, 7, 10, 2, 15];
export const ROUND_NAMES = ["Opening Round", "Round of 64", "Round of 32", "Sweet 16", "Elite Eight", "Final Four", "Final", "Champion"];

// Exported so tools/ and tests/ can run the same code in Node, where `self` does not exist.
export { run as runBracket, build as buildTree };

if (typeof self !== "undefined" && typeof self.postMessage === "function") {
  self.onmessage = (e) => {
    const d = e.data || {};
    try {
      self.postMessage({ result: run(d) });
    } catch (err) {
      self.postMessage({ error: String((err && err.message) || err) });
    }
  };
}

function run({ rows, ratings, slots, budget = 600000, minSims = 120, maxSims = 4000, tournaments = 40000, seed = 12, logisticScale = 5.1, cover = 0.9995, onProgress = null }) {
  const report = onProgress || ((p) => { if (typeof self !== "undefined") self.postMessage({ progress: p }); });
  const t0 = Date.now();
  const tree = build(slots);
  const games = [];                                  // every possible matchup, in round order
  for (const n of tree.nodes) for (const g of n.games) games.push(g);

  // ---- step 2: where is it worth spending time ------------------------------------------------
  const guess = (a, b) => 1 / (1 + Math.exp(-((ratings[a] - ratings[b]) / logisticScale)));
  for (const g of games) g.p = guess(g.a, g.b);
  solve(tree);                                        // fills node.reach from the guesses
  let wTotal = 0;
  for (const n of tree.nodes) {
    for (const g of n.games) {
      g.w = (n.left.reach?.[g.a] ?? 1) * (n.right.reach?.[g.b] ?? 1);
      wTotal += g.w;
    }
  }

  // Within a node, the joint probabilities of its possible matchups sum to one. So a node's
  // least likely matchups can be dropped by probability mass rather than by an arbitrary count:
  // keep whatever covers `cover` of the node, and let the rest fall back to the rating curve.
  // The final has 1,440 conceivable pairings in the shipped field, and a few hundred of them
  // carry essentially all of the probability.
  const play = [];
  let fallback = 0, fallbackWeight = 0;
  for (const n of tree.nodes) {
    const sorted = n.games.slice().sort((a, b) => b.w - a.w);
    let acc = 0, i = 0;
    for (; i < sorted.length && acc < cover; i++) { acc += sorted[i].w; play.push(sorted[i]); }
    for (; i < sorted.length; i++) { fallback++; fallbackWeight += sorted[i].w; }
  }
  const playWeight = play.reduce((s, g) => s + g.w, 0);
  const spare = Math.max(0, budget - play.length * minSims);
  for (const g of play) {
    g.n = Math.min(maxSims, minSims + Math.round((spare * g.w) / (playWeight || 1)));
  }
  const planned = play.reduce((s, g) => s + g.n, 0);

  // ---- step 3: simulate every matchup ---------------------------------------------------------
  const rand = makeRng(seed);
  const pairs = {};
  let done = 0, lastPct = -1;
  for (const g of play) {
    // Two teams can meet at exactly one node of a fixed bracket, so no matchup is ever repeated.
    const m = matchup(rows[g.a], rows[g.b], "neutral");
    let wins = 0;
    for (let i = 0; i < g.n; i++) {
      const r = playTracked(m, rand, i % 2 ? "A" : "B", { box: false });
      if (r.a > r.b) wins++;
    }
    // Laplace smoothing: a matchup measured 120 times should never be reported as a certainty.
    g.p = (wins + 0.5) / (g.n + 1);
    pairs[`${g.a}|${g.b}`] = g.p;
    done += g.n;
    const pct = Math.floor((done / planned) * 100);
    if (pct !== lastPct && report) { lastPct = pct; report(done / planned); }
  }

  // ---- step 4: exact bracket solution ---------------------------------------------------------
  solve(tree);
  const keys = tree.root.occ;
  const won = {};                                     // won[k][r] = P(k wins its round-r game)
  for (const k of keys) won[k] = new Array(tree.depth + 1).fill(0);
  for (const n of tree.nodes) for (const k of n.occ) won[k][n.round] = n.reach[k] || 0;

  // reach[k][r] = P(k PLAYS a game in round r). Winning round r is reaching round r+1, so the two
  // are the same array shifted by one; the only special case is where a team enters the bracket.
  const reach = {};
  for (const k of keys) {
    const row = { 0: 0 };
    for (let r = 0; r <= tree.depth; r++) row[r + 1] = won[k][r];
    if (tree.entry[k] === 0) row[0] = 1;               // starts in the play-in round
    else row[1] = 1;                                   // starts in the main bracket
    reach[k] = row;
  }

  // ---- step 5: whole tournaments, for the field-level questions --------------------------------
  const mc = runTournaments(tree, tournaments, makeRng(seed ^ 0x9e37));

  return {
    built: new Date().toISOString(),
    ms: Date.now() - t0,
    matchups: games.length,
    measured: play.length,
    fallback,
    fallbackWeight: fallbackWeight / (tree.nodes.length || 1),
    simulated: done,
    tournaments,
    rounds: tree.depth + 1,
    firstRound: tree.firstRound,
    hasPlayIn: tree.hasPlayIn,
    reach,
    first: tree.nodes.filter((n) => n.round <= 1).map((n) => ({
      round: n.round,
      games: n.games.map((g) => ({ a: g.a, b: g.b, p: g.p, n: g.n })),
    })),
    pairs,
    mc,
  };
}

// ---- the tree ---------------------------------------------------------------------------------
// slots: 64 entries in bracket order, each { seed, region, teams: [key] or [key, key] }.
function build(slots) {
  const nodes = [];
  let hasPlayIn = false;
  const entry = {}, seedOf = {}, regionOf = {};

  let level = slots.map((s) => {
    for (const t of s.teams) { seedOf[t] = s.seed; regionOf[t] = s.region; }
    if (s.teams.length === 1) {
      entry[s.teams[0]] = 1;
      return { occ: [s.teams[0]], reach: { [s.teams[0]]: 1 }, leaf: true, seed: s.seed, region: s.region };
    }
    hasPlayIn = true;
    for (const t of s.teams) entry[t] = 0;
    const n = {
      round: 0, seed: s.seed, region: s.region,
      left: { occ: [s.teams[0]], reach: { [s.teams[0]]: 1 }, leaf: true },
      right: { occ: [s.teams[1]], reach: { [s.teams[1]]: 1 }, leaf: true },
      occ: [...s.teams], reach: {},
      games: [{ a: s.teams[0], b: s.teams[1] }],
    };
    nodes.push(n);
    return n;
  });

  let round = 1;
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      const L = level[i], R = level[i + 1];
      const n = {
        round, left: L, right: R, occ: [...L.occ, ...R.occ], reach: {},
        games: L.occ.flatMap((a) => R.occ.map((b) => ({ a, b }))),
        region: L.region === R.region ? L.region : null,
      };
      nodes.push(n);
      next.push(n);
    }
    level = next;
    round++;
  }
  nodes.sort((a, b) => a.round - b.round);
  return {
    nodes, root: level[0], depth: round - 1,
    firstRound: hasPlayIn ? 0 : 1, hasPlayIn, entry, seedOf, regionOf,
  };
}

/** Exact reach probabilities, bottom up, from each matchup's win probability. */
function solve(tree) {
  for (const n of tree.nodes) {
    const L = n.left.reach, R = n.right.reach;
    const out = {};
    for (const g of n.games) {
      const joint = (L[g.a] || 0) * (R[g.b] || 0);
      if (joint <= 0) continue;
      out[g.a] = (out[g.a] || 0) + joint * g.p;
      out[g.b] = (out[g.b] || 0) + joint * (1 - g.p);
    }
    n.reach = out;
  }
}

// ---- whole tournaments -----------------------------------------------------------------------
function runTournaments(tree, T, rand) {
  // Flatten the tree into an evaluation order with a win-probability lookup per ordered pair.
  const p = new Map();
  for (const n of tree.nodes) for (const g of n.games) p.set(`${g.a}|${g.b}`, g.p);
  const pOf = (a, b) => {
    const v = p.get(`${a}|${b}`);
    if (v !== undefined) return v;
    const w = p.get(`${b}|${a}`);
    return w === undefined ? 0.5 : 1 - w;
  };
  const order = tree.nodes.slice();                   // already round-sorted, so children come first
  const idOf = new Map(order.map((n, i) => [n, i]));
  const { seedOf, regionOf } = tree;

  // Play-in games have no seed difference to be upset, so they are not counted.
  const seedable = order.filter((n) => n.round >= 1).length;
  const champ = new Map(), f4 = new Map(), upsetsHist = new Array(seedable + 1).fill(0);
  let chalkF4 = 0, anyDoubleDigitF4 = 0, upsetSum = 0, topSeedChamp = 0;
  const f4sets = new Map();
  const winner = new Array(order.length);
  const finalNode = idOf.get(tree.root);
  // The four teams that stand IN the Final Four are the winners of the Elite Eight games, which
  // are the grandchildren of the final.
  const e8 = [tree.root.left, tree.root.right].flatMap((n) => [n.left, n.right]).map((n) => idOf.get(n));

  for (let t = 0; t < T; t++) {
    let upsets = 0;
    for (let i = 0; i < order.length; i++) {
      const n = order[i];
      const a = n.left.leaf ? n.left.occ[0] : winner[idOf.get(n.left)];
      const b = n.right.leaf ? n.right.occ[0] : winner[idOf.get(n.right)];
      const w = rand() < pOf(a, b) ? a : b;
      winner[i] = w;
      const l = w === a ? b : a;
      if (n.round >= 1 && (seedOf[w] || 99) > (seedOf[l] || 99)) upsets++;
    }
    const c = winner[finalNode];
    champ.set(c, (champ.get(c) || 0) + 1);
    if ((seedOf[c] || 99) === 1) topSeedChamp++;
    const four = e8.map((q) => winner[q]);
    for (const x of four) f4.set(x, (f4.get(x) || 0) + 1);
    if (four.every((x) => (seedOf[x] || 99) === 1)) chalkF4++;
    if (four.some((x) => (seedOf[x] || 0) >= 10)) anyDoubleDigitF4++;
    const key = four.slice().sort().join("|");
    f4sets.set(key, (f4sets.get(key) || 0) + 1);
    upsetsHist[Math.min(seedable, upsets)]++;
    upsetSum += upsets;
  }

  const bestF4 = [...f4sets.entries()].sort((a, b) => b[1] - a[1])[0];
  return {
    T, seedable,
    seedOf, regionOf,
    champ: Object.fromEntries([...champ].map(([k, v]) => [k, v / T])),
    f4: Object.fromEntries([...f4].map(([k, v]) => [k, v / T])),
    chalkF4: chalkF4 / T,
    anyDoubleDigitF4: anyDoubleDigitF4 / T,
    topSeedChamp: topSeedChamp / T,
    upsetsMean: upsetSum / T,
    upsetsHist,
    mostLikelyF4: bestF4 ? { teams: bestF4[0].split("|"), p: bestF4[1] / T } : null,
    distinctF4: f4sets.size,
  };
}
