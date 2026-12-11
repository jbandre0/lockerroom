// Build an engine input row from a team's adjusted season line.
//
// A team's adjusted line says what it does against an average opponent. The engine does not
// consume those numbers directly: it has its own transfer function, so the input that MAKES the
// engine behave like a 36% three-point team is not 36%. data/calibration.json holds the per-stat
// correction that tools/calibrate.mjs fitted by replaying the real season and comparing the
// simulated box lines to the real ones. This module applies it.
//
// WHICH INPUTS ARE KNOBS. Measured with tools/jacobian.mjs, not assumed. Eight inputs move their
// own output roughly one for one and nothing else much: tempo, 2P%, 3P%, FT%, turnovers, steals,
// free-throw rate and the three-point branch. Those are the knobs.
//
// Points per game, points per possession, eFG% and rebound share are EMERGENT: no input moves
// them on their own, because they are what the possession model produces once shooting, pace,
// fouling and ball control are set. They are checked, never tuned. If they come out wrong, that
// is a real finding about the engine and tools/calibrate.mjs prints it instead of hiding it.
//
// Keep this file in step with tools/calibrate.mjs: the site and the calibration must build rows
// the same way, or the site predicts with inputs nobody ever checked.

import { IX } from "./engine-lr.js";

/**
 * The nine knobs: calibration key -> the output it controls.
 *
 * `orpg` earns its place. The engine gives every missed shot a rebounder, while real box scores
 * leave 5-7% of misses as team rebounds and dead balls. So the engine granted more offensive
 * rebounds than real teams get, which bought extra shots, which scored extra points: totals came
 * out 4.6 points high across 2,000 out-of-sample games. Tuning offensive rebounds per game to the
 * real figure takes that out at its source rather than fudging the final score.
 */
export const KNOBS = {
  tempo: "tempo", p2: "p2", p3: "p3", ft: "ft", tov: "to", stl: "st", ftr: "ftr", tpr: "tpr",
  orpg: "or",
};

/** Outputs the engine decides for itself. Reported by the calibration, never corrected. */
export const EMERGENT = ["pts", "ppp", "efg", "orb", "dr", "fga"];

/**
 * GAIN. A knob's correction has two parts and until now only the first was fitted.
 *
 * `corr` moves the whole league: it sets the average right. `gain` sets how far apart teams are
 * put, and the engine does not pass that through one for one. tools/dispersion.mjs measures it by
 * taking each knob's spread across teams at three points - the input, the engine's output, and
 * the real league corrected for how much of its spread is luck - and on 2025-26 it found the
 * engine amplifies steals by 1.75 and turnovers by 1.36. A steal-heavy team therefore came out of
 * the simulation more distinctive than any real team is.
 *
 * Only knobs whose INPUT spread is already right get a gain, which on that season is steals and
 * turnovers alone. Three-point and free-throw percentage also come out too narrow, but there the
 * engine is faithful (0.99 and 1.01) and the inputs themselves are 16-18% narrow, which is a
 * question about shrinkage in tools/aggregate.mjs, not something a gain here should paper over.
 * The gain is around the league mean, so it moves nobody's average and cannot shift `corr`.
 */

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/**
 * Three-point branch threshold for a share of shots from three. Measured as very close to linear
 * across the whole real range (0.22 .. 0.55); calibration.z3 carries the fitted line.
 */
export function z3For(tpr, cal) {
  const { a, b } = cal?.z3 || { a: 12812, b: -547 };
  return clamp(a * tpr + b, 400, 9400);
}

/**
 * The 28-column Locker Room row for a team.
 * `t` is a team from data/seasons/<season>.json; `cal` is data/calibration.json. Without `cal` the
 * adjusted line is used as-is, which is the point the calibration starts from.
 */
export function rowFor(t, cal = null, { hfa = 3.55 } = {}) {
  const a = t.adj;
  const k = (name) => (cal?.corr?.[name] ?? 0);
  // level correction, then spread correction around the league mean. Both are no-ops if the
  // calibration on file does not carry them.
  const kg = (name, v) => {
    const x = v + k(name);
    const g = cal?.gain?.[name], mu = cal?.mu?.[name];
    return Number.isFinite(g) && Number.isFinite(mu) ? mu + (x - mu) * g : x;
  };
  const G = Math.max(1, t.G);

  const tempo = clamp(kg("tempo", a.tempo), 50, 90);
  const tpr = clamp(kg("tpr", a.tpr), 0.08, 0.62);
  const ftr = clamp(kg("ftr", a.ftr), 0.12, 0.70);
  const efg = a.efg;                                   // emergent: carried for the defensive-event term
  const shots = tempo * (1 - a.tov) * 1.03 + 0.5;      // field goal attempts per game, roughly
  const orpg = Math.max(2, kg("orpg", a.orpg));
  const drpg = Math.max(8, a.drpg);

  const row = new Array(28);
  row[IX.Team] = t.short || t.name;
  row[IX.Conf] = t.confShort || t.conf || "";
  row[IX.Games] = G;
  row[IX.PPG] = a.ppp * tempo;                         // the engine uses this only as PPP = PPG/POSS
  row[IX.REB] = orpg + drpg;
  row[IX.ST] = clamp(kg("stl", a.stl * tempo), 1, 14);
  row[IX.BL] = clamp(a.blk * tempo * 0.6, 0.3, 9);
  row[IX.TO] = clamp(kg("tov", a.tov * tempo), 4, 22);
  row[IX["FT%"]] = clamp(kg("ft", a.ft), 50, 90);
  row[IX["3P%"]] = clamp(kg("p3", a.p3), 20, 48);
  row[IX.OR] = orpg * G;                               // the engine divides these back by Games
  row[IX.DR] = drpg * G;
  row[IX.FTA] = ftr * shots * G;
  row[IX.FGA] = shots * G;
  row[IX["2P%"]] = clamp(kg("p2", a.p2), 35, 68);
  row[IX["OEFG%"]] = efg;
  row[IX.STR] = 8;                                     // neutral: team quality rides in the line itself
  row[IX.HFA] = hfa;
  row[IX.POSS] = tempo;
  row[IX["OppOR/G"]] = clamp(a.oorpg ?? 10.5, 4, 18);
  row[IX["OppeFG%"]] = a.oefg;
  row[IX["Opp2P%"]] = clamp(a.op2, 35, 68);
  row[IX["Opp3P%"]] = clamp(a.op3, 22, 46);
  row[IX["OppTO%"]] = clamp(a.otov * 100, 8, 28);
  row[IX["OppFTA/FGA"]] = clamp(a.oftr, 0.12, 0.70);
  row[IX["FTA/FGA"]] = ftr;
  row[IX.TEMPO] = tempo;
  row[IX.Z3] = z3For(tpr, cal);
  return row;
}

/** Every team's row, keyed by id. */
export const rowsFor = (teams, cal, opts) => new Map(teams.map((t) => [t.id, rowFor(t, cal, opts)]));
