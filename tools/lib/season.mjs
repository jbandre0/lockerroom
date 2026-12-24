// Build a season's team inputs from raw box scores. Used by tools/aggregate.mjs (the whole season)
// and by tools/backtest.mjs (repeatedly, with a cutoff, so a prediction only ever sees the past).
//
// WHY ADJUSTMENT MATTERS. A raw season line answers "what happened", not "how good is this team".
// A team that played the 300th-hardest schedule shot worse than its ability; one that played
// nobody shot better. Feeding raw lines to the engine would bake every schedule imbalance into
// every prediction. So each rate is split into an offensive ability, a defensive ability and a
// venue effect, fitted so that (offence of A) against (defence of B) reproduces what actually
// happened across every game at once.
//
// WHY THE SHRINKAGE IS MEASURED, NOT CHOSEN. See fitRate: each stat's split-half reliability says
// how much of the spread between teams is ability and how much is a short season. Free-throw
// "defence" comes out near zero signal, as it should, while shot selection comes out near all
// signal. Choosing one shrinkage for every stat (the first version of this file) halved every
// team's edge regardless, which is why it is now estimated per stat and per team.

export const BOX_FIELDS = ["PTS", "FGM", "FGA", "TPM", "TPA", "FTM", "FTA", "OR", "DR", "TO", "ST", "BL", "PF"];
export const F = Object.fromEntries(BOX_FIELDS.map((k, i) => [k, i]));

export const poss = (l) => (l[F.FGA] - l[F.OR]) + l[F.TO] + 0.437 * l[F.FTA];

/** Rates the model needs: [key, value from (own, opp) lines, weight]. Weights are attempts, so a
 *  team that barely shoots threes is not trusted on its three-point rate. */
export const RATES = [
  ["efg", (l) => (l[F.FGM] + 0.5 * l[F.TPM]) / Math.max(1, l[F.FGA]), (l) => l[F.FGA]],
  ["p2", (l) => (l[F.FGM] - l[F.TPM]) / Math.max(1, l[F.FGA] - l[F.TPA]), (l) => l[F.FGA] - l[F.TPA]],
  ["p3", (l) => l[F.TPM] / Math.max(1, l[F.TPA]), (l) => l[F.TPA]],
  ["ft", (l) => l[F.FTM] / Math.max(1, l[F.FTA]), (l) => l[F.FTA]],
  ["tpr", (l) => l[F.TPA] / Math.max(1, l[F.FGA]), (l) => l[F.FGA]],
  ["ftr", (l) => l[F.FTA] / Math.max(1, l[F.FGA]), (l) => l[F.FGA]],
  ["orb", (l, o) => l[F.OR] / Math.max(1, l[F.OR] + o[F.DR]), (l, o) => l[F.OR] + o[F.DR]],
  ["tov", (l) => l[F.TO] / Math.max(1, poss(l)), (l) => poss(l)],
  ["stl", (l) => l[F.ST] / Math.max(1, poss(l)), (l) => poss(l)],
  ["blk", (l, o) => l[F.BL] / Math.max(1, o[F.FGA] - o[F.TPA]), (l, o) => o[F.FGA] - o[F.TPA]],
  ["ppp", (l) => l[F.PTS] / Math.max(1, poss(l)), (l) => poss(l)],
  ["orpg", (l) => l[F.OR], () => 1],
  ["drpg", (l) => l[F.DR], () => 1],
  ["tempo", (l, o) => (poss(l) + poss(o)) / 2, () => 1],
];

/** One row per team-game, both sides, D-I vs D-I only, optionally cut off before a date. */
export function teamGames({ games, box, byId, before = null }) {
  const rows = [];
  for (const g of games) {
    const b = box[g.id];
    if (!b || !g.final) continue;
    if (!byId.has(g.home.id) || !byId.has(g.away.id) || g.home.id === g.away.id) continue;
    if (before && g.date >= before) continue;
    rows.push({ id: g.id, date: g.date, off: g.home.id, def: g.away.id, venue: g.neutral ? 0 : 1, own: b.h, opp: b.a });
    rows.push({ id: g.id, date: g.date, off: g.away.id, def: g.home.id, venue: g.neutral ? 0 : -1, own: b.a, opp: b.h });
  }
  return rows;
}

const mean = (a) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s / a.length; };
function covOf(a, b, keep) {
  let ma = 0, mb = 0, c = 0;
  for (const i of keep) { ma += a[i]; mb += b[i]; }
  ma /= keep.length; mb /= keep.length;
  for (const i of keep) c += (a[i] - ma) * (b[i] - mb);
  return c / keep.length;
}
const varOf = (a, keep) => covOf(a, a, keep);

/**
 * Build everything the model needs for one set of played games.
 *
 * teams        the D-I team list (data/raw/teams.json)
 * rows         from teamGames()
 * reliability  per-stat k values borrowed from a fuller season (recommended mid-season)
 * prior        a previous season's payload, blended in while this season is thin
 */
export function buildSeason({ teams, rows, season, reliability = null, reliabilityFrom = null, prior = null, ridge = 4, ramp = 12, minGames = 1 }) {
  const byId = new Map(teams.map((t) => [t.id, t]));
  const counts = new Map();
  for (const r of rows) counts.set(r.off, (counts.get(r.off) || 0) + 1);
  const ids = [...counts.keys()].filter((id) => counts.get(id) >= minGames && byId.has(id)).sort();
  const ix = new Map(ids.map((t, i) => [t, i]));
  const n = ids.length;
  const use = rows.filter((r) => ix.has(r.off) && ix.has(r.def));
  if (!n) return null;

  // ---- totals ----------------------------------------------------------------------------------
  const tot = ids.map(() => ({ G: 0, W: 0, L: 0, own: new Float64Array(BOX_FIELDS.length), opp: new Float64Array(BOX_FIELDS.length), mposs: 0, oposs: 0, margin: 0, hG: 0, hW: 0, last: [] }));
  for (const r of use) {
    const t = tot[ix.get(r.off)];
    t.G++;
    const win = r.own[F.PTS] > r.opp[F.PTS];
    if (win) t.W++; else t.L++;
    for (let i = 0; i < BOX_FIELDS.length; i++) { t.own[i] += r.own[i]; t.opp[i] += r.opp[i]; }
    t.mposs += poss(r.own); t.oposs += poss(r.opp);
    t.margin += r.own[F.PTS] - r.opp[F.PTS];
    if (r.venue === 1) { t.hG++; if (win) t.hW++; }
    t.last.push({ date: r.date, opp: r.def, win, margin: r.own[F.PTS] - r.opp[F.PTS], venue: r.venue, pts: r.own[F.PTS], pa: r.opp[F.PTS] });
  }

  // ---- ratings and home-court advantage, fitted together ---------------------------------------
  // HFA cannot be read off the raw home margin: strong teams host weak non-conference opponents,
  // so the raw average is mostly schedule. Ratings and HFA are fitted in turn until both settle.
  let HFA = 3.5, rating = null;
  const solveRatings = (hfa) => {
    const A = new Float64Array(n), b = new Float64Array(n), cnt = new Float64Array(n), pair = [];
    for (const r of use) {
      if (r.venue === -1) continue;
      const i = ix.get(r.off), j = ix.get(r.def);
      const m = r.own[F.PTS] - r.opp[F.PTS] - hfa * r.venue;
      b[i] += m; b[j] -= m; cnt[i]++; cnt[j]++; pair.push([i, j]);
    }
    for (let i = 0; i < n; i++) A[i] = cnt[i] + ridge;
    const x = new Float64Array(n), res = Float64Array.from(b), p = Float64Array.from(b), ap = new Float64Array(n);
    const dot = (u, v) => { let s = 0; for (let i = 0; i < n; i++) s += u[i] * v[i]; return s; };
    let rs = dot(res, res);
    for (let it = 0; it < 500 && rs > 1e-12; it++) {
      for (let i = 0; i < n; i++) ap[i] = A[i] * p[i];
      for (const [i, j] of pair) { ap[i] -= p[j]; ap[j] -= p[i]; }
      const pap = dot(p, ap);
      if (pap <= 0) break;
      const al = rs / pap;
      for (let i = 0; i < n; i++) { x[i] += al * p[i]; res[i] -= al * ap[i]; }
      const rs2 = dot(res, res), be = rs2 / rs;
      for (let i = 0; i < n; i++) p[i] = res[i] + be * p[i];
      rs = rs2;
    }
    const mu = mean(x);
    return Array.from(x, (v) => v - mu);
  };
  rating = solveRatings(HFA);
  for (let pass = 0; pass < 25; pass++) {
    let hs = 0, hn = 0;
    for (const r of use) {
      if (r.venue !== 1) continue;
      hs += r.own[F.PTS] - r.opp[F.PTS] - (rating[ix.get(r.off)] - rating[ix.get(r.def)]);
      hn++;
    }
    const next = hn ? hs / hn : HFA, moved = Math.abs(next - HFA);
    HFA = next;
    rating = solveRatings(HFA);
    if (moved < 1e-4) break;
  }
  if (!Number.isFinite(HFA) || HFA < 0 || HFA > 10) HFA = 3.5;

  // ---- home court while the season is young ----------------------------------------------------
  //
  // Early in a season home court and schedule cannot be told apart. December 2026-27 is the case
  // that matters: this fit returned about 6.0 points against the 3.55 the completed 2025-26 season
  // produced, and the reason is not noise, it is that non-conference schedules are built out of
  // strong teams hosting weak ones and the ratings have not seen enough cross-links to subtract
  // that yet.
  //
  // This used to blend, at w = games / (games + 14). At 11.8 games a team that is w = 0.46, so the
  // published figure came out 4.67: a number that is 46% an estimate the comment directly above it
  // called schedule rather than home court. Every home prediction in the live season carried about
  // a point of that. CLAUDE.md says not to use the raw number and a 46% helping is still using it.
  //
  // Inverse-variance weighting is the obvious repair and it is the wrong one. With ~1,900 home
  // games the fitted mean has a standard error near 0.26 points, so weighting by precision would
  // hand the early fit MORE weight, not less. The error here is bias, not variance, and no amount
  // of data inside an unbalanced non-conference schedule reduces it.
  //
  // So the honest thing is to refuse the estimate rather than dilute it: while the season is too
  // thin to separate the two effects, carry the prior season's figure unchanged and record that
  // this is what happened, so the site can say where the number came from instead of calling a
  // blend "fitted". Once a team has 20 games the schedule has enough conference play in it for the
  // fit to stand on its own, which is the threshold this branch already used.
  const gamesPerTeam = use.length / Math.max(1, n);
  let hfaSource = "fitted";
  if (prior?.hfa && gamesPerTeam < 20) {
    HFA = prior.hfa;
    hfaSource = String(prior.season);
    rating = solveRatings(HFA);
  }

  const sos = new Float64Array(n);
  for (const r of use) sos[ix.get(r.off)] += rating[ix.get(r.def)];
  for (let i = 0; i < n; i++) sos[i] /= Math.max(1, tot[i].G);

  // ---- adjusted rates --------------------------------------------------------------------------
  function alsFit(obs, { iters = 50, ridgeW = 1e-6 } = {}) {
    const ok = obs.filter((o) => Number.isFinite(o.v) && o.w > 0);
    const W = ok.reduce((s, o) => s + o.w, 0) || 1;
    const league = ok.reduce((s, o) => s + o.w * o.v, 0) / W;
    const off = new Float64Array(n), def = new Float64Array(n);
    const wOff = new Float64Array(n), wDef = new Float64Array(n);
    for (const o of ok) { wOff[o.i] += o.w; wDef[o.j] += o.w; }
    let home = 0;
    const num = new Float64Array(n), den = new Float64Array(n);
    for (let it = 0; it < iters; it++) {
      let hn = 0, hd = 0;
      for (const o of ok) if (o.venue !== 0) { hn += o.w * o.venue * (o.v - league - off[o.i] - def[o.j]); hd += o.w; }
      home = hd ? hn / hd : 0;
      num.fill(0); den.fill(0);
      for (const o of ok) { num[o.i] += o.w * (o.v - league - def[o.j] - home * o.venue); den[o.i] += o.w; }
      for (let i = 0; i < n; i++) off[i] = num[i] / (den[i] + ridgeW);
      num.fill(0); den.fill(0);
      for (const o of ok) { num[o.j] += o.w * (o.v - league - off[o.i] - home * o.venue); den[o.j] += o.w; }
      for (let i = 0; i < n; i++) def[i] = num[i] / (den[i] + ridgeW);
      const mo = mean(off), md = mean(def);
      for (let i = 0; i < n; i++) { off[i] -= mo; def[i] -= md; }
    }
    return { league, off, def, home, wOff, wDef };
  }

  /**
   * Fit one rate with the shrinkage ESTIMATED FROM THE DATA.
   *
   * Split each team's games in two, fit both halves, and see how well a team's first half predicts
   * its second. What carries across halves is ability; what does not is noise. That gives, per stat,
   * the weight k at which a team is believed halfway, and each team is then pulled toward the
   * league by w/(w+k) using ITS OWN sample. So eight games in December are trusted less than
   * thirty in March, automatically, and per stat.
   */
  function fitRate(key, valOf, wOf, kGiven) {
    const obs = use.map((r) => ({ i: ix.get(r.off), j: ix.get(r.def), v: valOf(r.own, r.opp), w: Math.max(0, wOf(r.own, r.opp)), venue: r.venue }));
    const full = alsFit(obs);
    let kOff = kGiven?.off, kDef = kGiven?.def, rel = kGiven?.rel ?? null;
    if (kOff == null || kDef == null) {
      const seenBy = new Map(), A = [], B = [];
      for (const o of obs) {
        const c = (seenBy.get(o.i) || 0) + 1;
        seenBy.set(o.i, c);
        (c % 2 ? A : B).push(o);
      }
      const fa = alsFit(A), fb = alsFit(B);
      const est = (side, wSide) => {
        const keep = [];
        for (let i = 0; i < n; i++) if (fa[wSide][i] > 0 && fb[wSide][i] > 0) keep.push(i);
        if (keep.length < 30) return { k: Infinity, rel: 0 };
        const signal = covOf(fa[side], fb[side], keep);
        const vHalf = (varOf(fa[side], keep) + varOf(fb[side], keep)) / 2;
        const wHalf = keep.reduce((s, i) => s + (fa[wSide][i] + fb[wSide][i]) / 2, 0) / keep.length;
        if (!(signal > 0)) return { k: Infinity, rel: 0 };
        return { k: Math.max(0, vHalf - signal) * wHalf / signal, rel: signal / Math.max(signal, vHalf) };
      };
      const eo = est("off", "wOff"), ed = est("def", "wDef");
      kOff = eo.k; kDef = ed.k; rel = { off: eo.rel, def: ed.rel };
    }
    const off = new Float64Array(n), def = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      off[i] = full.off[i] * (Number.isFinite(kOff) ? full.wOff[i] / (full.wOff[i] + kOff) : 0);
      def[i] = full.def[i] * (Number.isFinite(kDef) ? full.wDef[i] / (full.wDef[i] + kDef) : 0);
    }
    return { league: full.league, home: full.home, off, def, k: { off: kOff, def: kDef }, rel };
  }

  const fit = {};
  for (const [key, valOf, wOf] of RATES) fit[key] = fitRate(key, valOf, wOf, reliability?.[key]);

  // ---- assemble --------------------------------------------------------------------------------
  const priorById = prior ? new Map(prior.teams.map((t) => [t.id, t])) : null;
  const out = ids.map((id, i) => {
    const t = tot[i], G = t.G;
    const pg = (k) => t.own[F[k]] / G, opg = (k) => t.opp[F[k]] / G;
    const raw = {
      ppg: pg("PTS"), papg: opg("PTS"), fga: pg("FGA"), tpa: pg("TPA"), fta: pg("FTA"),
      or: pg("OR"), dr: pg("DR"), to: pg("TO"), st: pg("ST"), bl: pg("BL"), pf: pg("PF"),
      oor: opg("OR"), odr: opg("DR"), oto: opg("TO"),
      efg: (t.own[F.FGM] + 0.5 * t.own[F.TPM]) / t.own[F.FGA] * 100,
      p2: (t.own[F.FGM] - t.own[F.TPM]) / Math.max(1, t.own[F.FGA] - t.own[F.TPA]) * 100,
      p3: t.own[F.TPM] / Math.max(1, t.own[F.TPA]) * 100,
      ft: t.own[F.FTM] / Math.max(1, t.own[F.FTA]) * 100,
      oefg: (t.opp[F.FGM] + 0.5 * t.opp[F.TPM]) / t.opp[F.FGA] * 100,
      op2: (t.opp[F.FGM] - t.opp[F.TPM]) / Math.max(1, t.opp[F.FGA] - t.opp[F.TPA]) * 100,
      op3: t.opp[F.TPM] / Math.max(1, t.opp[F.TPA]) * 100,
      tempo: (t.mposs + t.oposs) / (2 * G),
      ortg: t.own[F.PTS] / t.mposs * 100,
      drtg: t.opp[F.PTS] / t.oposs * 100,
    };
    const L = (k) => fit[k].league;
    let adj = {
      efg: (L("efg") + fit.efg.off[i]) * 100, oefg: (L("efg") + fit.efg.def[i]) * 100,
      p2: (L("p2") + fit.p2.off[i]) * 100, op2: (L("p2") + fit.p2.def[i]) * 100,
      p3: (L("p3") + fit.p3.off[i]) * 100, op3: (L("p3") + fit.p3.def[i]) * 100,
      ft: (L("ft") + fit.ft.off[i]) * 100, oft: (L("ft") + fit.ft.def[i]) * 100,
      tpr: L("tpr") + fit.tpr.off[i], otpr: L("tpr") + fit.tpr.def[i],
      ftr: L("ftr") + fit.ftr.off[i], oftr: L("ftr") + fit.ftr.def[i],
      orb: L("orb") + fit.orb.off[i], drb: 1 - (L("orb") + fit.orb.def[i]),
      tov: L("tov") + fit.tov.off[i], otov: L("tov") + fit.tov.def[i],
      stl: L("stl") + fit.stl.off[i], ostl: L("stl") + fit.stl.def[i],
      blk: L("blk") + fit.blk.off[i],
      ppp: L("ppp") + fit.ppp.off[i], oppp: L("ppp") + fit.ppp.def[i],
      orpg: L("orpg") + fit.orpg.off[i], oorpg: L("orpg") + fit.orpg.def[i],
      drpg: L("drpg") + fit.drpg.off[i], odrpg: L("drpg") + fit.drpg.def[i],
      // tempo is symmetric: a team's own pace effect shows up in both its offence and defence slot
      tempo: L("tempo") + fit.tempo.off[i] + fit.tempo.def[i],
    };
    // Blend toward last season while this one is thin. Five games say very little about a team;
    // last season's finish plus those five games say a good deal more. The weight is the team's
    // own game count, so each team leaves the prior behind at its own rate.
    const p = priorById?.get(id);
    let priorWeight = 0, ratingOut = rating[i];
    if (p?.adj && G < ramp * 3) {
      const w = G / (G + ramp);
      priorWeight = 1 - w;
      adj = Object.fromEntries(Object.entries(adj).map(([k, v]) => [k, Number.isFinite(p.adj[k]) ? w * v + (1 - w) * p.adj[k] : v]));
      // The rating is blended too, or a 4-0 start would outrank a genuinely better 3-2 team.
      if (Number.isFinite(p.rating)) ratingOut = w * rating[i] + (1 - w) * p.rating;
    }
    const team = byId.get(id);
    t.last.sort((x, y) => (x.date < y.date ? 1 : -1));
    return {
      id, slug: team.slug, name: team.name, short: team.short, abbrev: team.abbrev,
      conf: team.conf, confShort: team.confShort, color: team.color,
      logo: team.logoLocal || team.logo || null,
      G, W: t.W, L: t.L, hG: t.hG, hW: t.hW, margin: t.margin / G,
      rating: ratingOut, ratingSeason: rating[i], priorWeight, sos: sos[i],
      raw, adj, recent: t.last.slice(0, 12),
    };
  });
  out.sort((a, b) => b.rating - a.rating);
  out.forEach((t, i) => { t.rank = i + 1; });

  return {
    season, built: new Date().toISOString(), games: use.length / 2, teams: out.length,
    hfa: HFA, hfaSource, ridge, ramp, prior: prior?.season ?? null,
    // Where the split-half reliability shares came from. Same reason as hfaSource: a borrowed
    // constant and a measured one look identical once they are in the file, and the About page
    // was presenting last season's shares as this season's measurement.
    reliabilityFrom: reliability ? (reliabilityFrom ?? null) : season,
    league: Object.fromEntries(Object.entries(fit).map(([k, v]) => [k, { league: v.league, home: v.home }])),
    reliability: Object.fromEntries(Object.entries(fit).map(([k, v]) => [k, { off: v.k.off, def: v.k.def, rel: v.rel }])),
    teams: out,
  };
}
