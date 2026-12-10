// The analytics layer: run a matchup many times and read everything useful out of the results.
//
// Hardwood answered one question, "who wins". This answers the questions you actually argue about:
// how the margin is distributed, what the game looks like, which stat line decides it, and what
// would have to happen for the underdog to win. All of it comes from the same single pass over the
// simulated games, so the depth is close to free.
//
// Everything here is descriptive of the simulated set. Nothing is a betting line, and the model's
// measured error on real games is on the Accuracy page: read that before trusting a number here.

import { matchup, playTracked, makeRng } from "./engine-lr.js";

export const DEFAULT_SIMS = 40000;

/** Histogram over an integer range, with everything past the ends piled into the end buckets. */
function hist(lo, hi) {
  const a = new Uint32Array(hi - lo + 1);
  return {
    add(v) { a[Math.max(0, Math.min(a.length - 1, Math.round(v) - lo))]++; },
    out() { return { lo, hi, counts: Array.from(a) }; },
  };
}

/**
 * Possessions the way a box score counts them, which is the unit every other number on this site
 * uses. The engine's own counter is a count of TRIPS: a possession that continues after an
 * offensive rebound is two trips but one possession, so the raw counter runs about two high and is
 * not comparable to a team's listed pace. Reporting that number as "possessions" was a real bug.
 */
const boxPoss = (b) => (b.FGA - b.OR) + b.TO + 0.437 * b.FTA;
/** Possessions each, for one simulated game: the two sides are equal to within a rounding of it. */
const paceOf = (g) => (boxPoss(g.boxA) + boxPoss(g.boxB)) / 2;

const mkStat = () => ({ n: 0, s: 0, s2: 0, min: Infinity, max: -Infinity });
const push = (st, v) => { st.n++; st.s += v; st.s2 += v * v; if (v < st.min) st.min = v; if (v > st.max) st.max = v; };
const done = (st) => {
  const m = st.s / st.n;
  return { mean: m, sd: Math.sqrt(Math.max(0, st.s2 / st.n - m * m)), min: st.min, max: st.max };
};

/**
 * Simulate a matchup.
 *
 * rowA, rowB  28-column rows from js/model.js (A is the home side when venue is "A_home")
 * opts.n      how many games (40,000 by default)
 * opts.venue  "neutral" | "A_home" | "B_home"
 * opts.onProgress  called with a 0..1 fraction, for a progress bar
 *
 * Returns a plain object, safe to post from a worker.
 */
export function simulate(rowA, rowB, opts = {}) {
  const { n = DEFAULT_SIMS, venue = "neutral", seed = 1, onProgress = null } = opts;
  const m = matchup(rowA, rowB, venue);
  const rand = makeRng(seed);

  let winA = 0, ties = 0, otGames = 0;
  const marginH = hist(-70, 70), totalH = hist(70, 230), scoreAH = hist(30, 140), scoreBH = hist(30, 140);
  const margin = mkStat(), total = mkStat(), sa = mkStat(), sb = mkStat(), paceS = mkStat(), tripS = mkStat();
  const leadS = mkStat(), bigLeadA = mkStat(), bigLeadB = mkStat();
  let secsLeadA = 0, secsLeadB = 0, secsTied = 0, secsAll = 0;

  // box aggregates, and the pieces needed for "which stat decides this game"
  const BOX = ["FGM", "FGA", "TPM", "TPA", "FTM", "FTA", "OR", "DR", "TO", "ST"];
  const boxA = Object.fromEntries(BOX.map((k) => [k, mkStat()]));
  const boxB = Object.fromEntries(BOX.map((k) => [k, mkStat()]));
  // for each driver: sum over wins and overall, so win rate by driver level can be read off
  const DRIVERS = [
    ["threesA", (g) => g.boxA.TPM], ["threesB", (g) => g.boxB.TPM],
    ["tpPctA", (g) => (g.boxA.TPA ? g.boxA.TPM / g.boxA.TPA : 0)],
    ["tpPctB", (g) => (g.boxB.TPA ? g.boxB.TPM / g.boxB.TPA : 0)],
    ["toA", (g) => g.boxA.TO], ["toB", (g) => g.boxB.TO],
    ["orbA", (g) => g.boxA.OR], ["orbB", (g) => g.boxB.OR],
    ["ftA", (g) => g.boxA.FTM], ["ftB", (g) => g.boxB.FTM],
    ["efgA", (g) => (g.boxA.FGA ? (g.boxA.FGM + 0.5 * g.boxA.TPM) / g.boxA.FGA : 0)],
    ["efgB", (g) => (g.boxB.FGA ? (g.boxB.FGM + 0.5 * g.boxB.TPM) / g.boxB.FGA : 0)],
    ["pace", paceOf],
  ];
  const drv = DRIVERS.map(() => ({ sx: 0, sx2: 0, sxy: 0, sy: 0, n: 0, wins: new Map() }));

  const half = Math.floor(n / 2);
  const N = half * 2;
  const step = Math.max(1, Math.floor(N / 50));

  for (let i = 0; i < N; i++) {
    const g = playTracked(m, rand, i < half ? "B" : "A", { box: true });
    const d = g.a - g.b, t = g.a + g.b;
    const aWon = d > 0 ? 1 : d === 0 ? 0.5 : 0;
    if (d > 0) winA++; else if (d === 0) ties++;
    if (g.ot) otGames++;

    marginH.add(d); totalH.add(t); scoreAH.add(g.a); scoreBH.add(g.b);
    push(margin, d); push(total, t); push(sa, g.a); push(sb, g.b);
    push(paceS, paceOf(g)); push(tripS, g.poss);
    push(leadS, g.leadChanges); push(bigLeadA, g.maxLeadA); push(bigLeadB, g.maxLeadB);
    secsLeadA += g.secsLeadA; secsLeadB += g.secsLeadB; secsTied += g.tied;
    secsAll += g.secsLeadA + g.secsLeadB + g.tied;

    for (const k of BOX) { push(boxA[k], g.boxA[k]); push(boxB[k], g.boxB[k]); }

    for (let k = 0; k < DRIVERS.length; k++) {
      const x = DRIVERS[k][1](g), o = drv[k];
      o.n++; o.sx += x; o.sx2 += x * x; o.sy += aWon; o.sxy += x * aWon;
      const key = Math.round(x * (DRIVERS[k][0].startsWith("tpPct") || DRIVERS[k][0].startsWith("efg") ? 50 : 1));
      const w = o.wins.get(key) || [0, 0];
      w[0] += aWon; w[1] += 1;
      o.wins.set(key, w);
    }

    if (onProgress && i % step === 0) onProgress(i / N);
  }
  if (onProgress) onProgress(1);

  const pA = (winA + 0.5 * ties) / N;
  const se = Math.sqrt(Math.max(1e-12, pA * (1 - pA) / N));

  // how much each driver moves the result: point-biserial correlation with winning
  const drivers = {};
  DRIVERS.forEach(([name], k) => {
    const o = drv[k];
    const mx = o.sx / o.n, my = o.sy / o.n;
    const vx = o.sx2 / o.n - mx * mx, vy = my * (1 - my);
    const cxy = o.sxy / o.n - mx * my;
    const r = vx > 0 && vy > 0 ? cxy / Math.sqrt(vx * vy) : 0;
    // win rate at each observed level, for the "when A makes 10 threes they win X%" lines
    const levels = [...o.wins.entries()]
      .filter(([, w]) => w[1] >= Math.max(30, N / 400))
      .sort((a, b) => a[0] - b[0])
      .map(([key, w]) => ({ level: key, n: w[1], winRate: w[0] / w[1] }));
    drivers[name] = { mean: mx, sd: Math.sqrt(Math.max(0, vx)), r, levels };
  });

  return {
    n: N, venue, engine: "lr1",
    pA, pB: 1 - pA, pTie: ties / N, pSE: se,
    margin: done(margin), total: done(total), scoreA: done(sa), scoreB: done(sb),
    pace: done(paceS), trips: done(tripS), leadChanges: done(leadS), maxLeadA: done(bigLeadA), maxLeadB: done(bigLeadB),
    pOT: otGames / N,
    timeLeading: { A: secsLeadA / secsAll, B: secsLeadB / secsAll, tied: secsTied / secsAll },
    hist: { margin: marginH.out(), total: totalH.out(), scoreA: scoreAH.out(), scoreB: scoreBH.out() },
    box: {
      A: Object.fromEntries(BOX.map((k) => [k, done(boxA[k])])),
      B: Object.fromEntries(BOX.map((k) => [k, done(boxB[k])])),
    },
    drivers,
  };
}

// ---- readings off a finished simulation ----------------------------------------------------------
// These are pure functions of the result object, so the site can recompute them as the user moves
// a spread or a total without simulating again.

/** Share of simulated games in which A won by more than `line` (a spread of -line on A). */
export function coverProb(res, line) {
  const { lo, counts } = res.hist.margin;
  let n = 0, hit = 0;
  for (let i = 0; i < counts.length; i++) {
    const d = lo + i;
    n += counts[i];
    if (d > line) hit += counts[i];
  }
  return hit / n;
}

/** Share of simulated games whose total went over `line`. */
export function overProb(res, line) {
  const { lo, counts } = res.hist.total;
  let n = 0, hit = 0;
  for (let i = 0; i < counts.length; i++) {
    n += counts[i];
    if (lo + i > line) hit += counts[i];
  }
  return hit / n;
}

/** The percentile of a histogram (median margin, the middle 50% of totals, and so on). */
export function quantile(h, q) {
  const total = h.counts.reduce((s, v) => s + v, 0);
  let want = q * total, i = 0;
  for (; i < h.counts.length; i++) { want -= h.counts[i]; if (want <= 0) break; }
  return h.lo + Math.min(i, h.counts.length - 1);
}

/** Probability the final margin lands in [a, b]. */
export function marginBetween(res, a, b) {
  const { lo, counts } = res.hist.margin;
  let n = 0, hit = 0;
  for (let i = 0; i < counts.length; i++) {
    const d = lo + i;
    n += counts[i];
    if (d >= a && d <= b) hit += counts[i];
  }
  return hit / n;
}

/** Fair odds from a probability, in the three forms people quote. */
export function odds(p) {
  const q = Math.min(0.9999, Math.max(0.0001, p));
  const dec = 1 / q;
  const american = q >= 0.5 ? -Math.round((100 * q) / (1 - q)) : Math.round((100 * (1 - q)) / q);
  return { decimal: dec, american, implied: q, fractional: ratio(dec - 1) };
}
function ratio(x) {
  let bestN = 1, bestD = 1, err = Infinity;
  for (let d = 1; d <= 20; d++) {
    const nn = Math.round(x * d);
    const e = Math.abs(x - nn / d);
    if (e < err - 1e-9) { err = e; bestN = nn; bestD = d; }
  }
  return `${bestN}/${bestD}`;
}

/** The shape of the game in plain words, from the simulated set. */
export function shape(res) {
  const close = marginBetween(res, -4, 4);
  const blow15 = 1 - marginBetween(res, -14, 14);
  const blow20 = 1 - marginBetween(res, -19, 19);
  return {
    nailBiter: close,                         // decided by a possession or two
    blowout15: blow15,
    blowout20: blow20,
    overtime: res.pOT,
    leadChanges: res.leadChanges.mean,
    pace: res.pace.mean,
  };
}

/**
 * Which stat lines decide this matchup, strongest first. `r` is the correlation between a stat and
 * A winning, so a positive value for an A stat means A needs it and a negative value for a B stat
 * means A needs B to fail at it. Only the levels with enough games behind them are kept.
 */
export function keyFactors(res, { labelA = "A", labelB = "B" } = {}) {
  const NAMES = {
    threesA: `${labelA} threes made`, threesB: `${labelB} threes made`,
    tpPctA: `${labelA} three-point %`, tpPctB: `${labelB} three-point %`,
    toA: `${labelA} turnovers`, toB: `${labelB} turnovers`,
    orbA: `${labelA} offensive rebounds`, orbB: `${labelB} offensive rebounds`,
    ftA: `${labelA} free throws made`, ftB: `${labelB} free throws made`,
    efgA: `${labelA} shooting (eFG%)`, efgB: `${labelB} shooting (eFG%)`,
    pace: "possessions each",
  };
  return Object.entries(res.drivers)
    .map(([k, v]) => ({ key: k, label: NAMES[k] || k, r: v.r, mean: v.mean, sd: v.sd, levels: v.levels }))
    .sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
}
