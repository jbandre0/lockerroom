// Locker Room engine. The possession model is the calibrated v9 core in engine.js, untouched.
// This module adds the four things that core cannot express about a REAL team, and that matter
// most when predicting real games. Two of them are input columns (1 and 2); two are rules inside
// the game loop (3 and 4). The header used to say "two things" and then list four, which is the
// sort of thing that makes a reader stop trusting the rest of the page.
//
// WHY THESE EXIST (measured, not assumed; the measurements are in tools/endgame.mjs,
// tools/separation.mjs and tools/dispersion.mjs, and the behaviour is pinned in
// tests/engine-lr.test.mjs):
//
//   1. TEMPO. In the core, how many possessions a game runs is fixed by the seconds-per-outcome
//      table and a single league clock scale. Feeding it a team's possessions-per-game changes
//      nothing: two teams at 60 and at 78 both played ~69.7 possessions. Real D-I teams in
//      2025-26 ranged from about 60 to 76, and pace drives the total more than anything else.
//      Fix: a matchup's clock scale is set from both teams' tempo, so the game runs at the pace
//      the pair of them actually play at. Possession-level probabilities are not touched.
//
//   2. SHOT MIX. In the core, the share of possessions that end in a three is the league constant
//      CAL.z3, so every team takes the same proportion of threes (~39% of its shots) and only its
//      accuracy differs. Real teams ranged from about 25% to 52% of shots from three, and in a
//      one-off tournament game volume from three is the single biggest source of upset variance.
//      Fix: the three-point branch threshold becomes a team input, solved from the team's real
//      3PA/FGA by tools/calibrate.mjs.
//
//   3. ENDGAME. The core runs the clock at 0:12 exactly the way it runs it at 12:00. Real
//      basketball does not: inside the last minute a trailing team fouls on purpose, a leading
//      team milks the shot clock, and a team down three shoots threes. That drags final margins
//      out of the one- and two-point band, into the three-to-five band, and some of the way to a
//      tie. Measured on 2025-26 by tools/endgame.mjs, over the games the engine actually plays:
//      real games finish 1-2 points apart 9.84% of the time and 3-5 apart 18.56%, a ratio of
//      1.89; the core produced 1.40, and an overtime rate of 2.35% against a real 5.65%.
//      That last figure is measured now rather than asserted: tools/fetch_periods.mjs reads
//      status.period off the same ESPN scoreboard rows the scores come from.
//      Fix: three clock-and-branch rules in the loop below, all built out of pieces the core
//      already has. An intentional foul is the core's own two-shot free-throw outcome with the
//      core's own FT probability, on a five-second clock instead of thirteen. Holding and hurrying
//      scale seconds, the way TEMPO already does. The down-three bias moves the three-point branch
//      threshold, the way Z3 already does. No probability was retuned.
//
//   4. GARBAGE TIME. The core plays the last five minutes of a 25-point game with the starters.
//      Real teams empty the bench, the gap between the units on the floor narrows, and margins
//      stop growing. The core produced 53.6% of games finishing eleven or more points apart
//      against a real 46.1%: the tails are too fat. (The real figure was quoted as 50.2% for
//      a while. That counted every final on file against a simulated subset of two rated teams,
//      which quietly handed the real column a pile of Division I against nobody. See
//      tools/endgame.mjs.)
//      Fix: once a game is decided, both sides' thresholds are pulled partway toward the midpoint
//      of the pair. Nothing is retuned; the two sides simply stop being as different as they were.
//
// Extensions 1 and 2 are inputs to the existing branch structure. Extensions 3 and 4 are clock
// and threshold rules applied inside the game loop. No probability, no seconds value and no
// outcome code was retuned. Everything else about a team (shooting, rebounding, turnovers,
// fouling and what it allows) still comes from the core exactly as before.
//
// Every one of them can be switched off: matchup() and playTracked() take an options object, and
// tests/engine-lr.test.mjs asserts both what the core does without them and what they change.
//
// A Locker Room row is the 26-column core row plus two columns:
//   26 TEMPO  possessions per game this team plays at (its own pace, before meeting an opponent)
//   27 Z3     three-point branch threshold out of 10000 (solved; CAL.z3 = 4490 is league average)

import { CAL, HOME, makeRng, matchup as coreMatchup, possession, TABLES, firstFreeThrowMade, wasOneAndOne } from "./engine.js";

export const VERSION = "lr2";
export const COLS = [
  "Team", "Conf", "Games", "PPG", "REB", "ST", "BL", "TO", "FT%", "3P%", "OR", "DR", "FTA", "FGA",
  "2P%", "OEFG%", "STR", "HFA", "POSS", "OppOR/G", "OppeFG%", "Opp2P%", "Opp3P%", "OppTO%",
  "OppFTA/FGA", "FTA/FGA", "TEMPO", "Z3",
];
export const IX = Object.fromEntries(COLS.map((c, i) => [c, i]));

/** League reference points. LEAGUE_TEMPO is the pace the core engine runs at with its own clock scale. */
export const REF = { tempo: 69.7, z3: CAL.z3 };

const { PT, SECS } = TABLES;

/**
 * Build a matchup. Same as the core's, plus:
 *   clk   clock scale for this pairing, from both teams' tempo
 *   z3    each side's three-point branch threshold
 *
 * Tempo pairing: a game's pace is the average of the two teams' tempo (the standard way pace is
 * blended; a slow team drags a fast one toward the middle). The clock scale is the inverse of that
 * relative to the league, because a faster game means shorter possessions.
 */
export function matchup(rowA, rowB, venue = "neutral", opts = {}) {
  const m = coreMatchup(rowA, rowB, venue);
  const tA = tempoOf(rowA), tB = tempoOf(rowB);
  const pace = (tA + tB) / 2;
  m.clk = REF.tempo / pace;                       // >1 slows the game down, <1 speeds it up
  m.pace = pace;
  m.sA.z3 = z3Of(rowA);
  m.sB.z3 = z3Of(rowB);
  m.secs = SECS.map((s) => s * m.clk);
  m.lr = { ...LATE, ...(opts.late || {}) };
  // The late-game variants are built once here, not per possession: a 40,000-game run plays about
  // nine million possessions and allocating a side object inside that loop is not free.
  m.sAu = urgent(m.sA, m.lr);                     // down three or more, late: more threes
  m.sBu = urgent(m.sB, m.lr);
  m.ladder = ladder(m.sA, m.sB, m.lr);            // playing to the score, in quantised steps
  // Keyed so that playTracked can be handed DIFFERENT late options and actually get them. It used
  // to read m.ladder unconditionally, so `late: { revertMax: 0.95 }` passed to playTracked changed
  // nothing at all: the rung was picked from the new options and then looked up in a ladder built
  // from the old ones. It failed silently, and it made the reversion look like it had no effect,
  // which is exactly the claim tools/separation.mjs was trying to check.
  m.lrKey = ladderKey(m.lr);
  m.lrCache = new Map([[m.lrKey, { ladder: m.ladder, sAu: m.sAu, sBu: m.sBu }]]);
  return m;
}

/** The late-game options a ladder and its urgent sides actually depend on. */
const ladderKey = (L) => `${L.revertFrom}|${L.revertScale}|${L.revertMax}|${L.revertSteps}|${L.threeBoost}`;

/** The ladder and urgent sides for these options, built once per matchup per distinct setting. */
function variantOf(m, L) {
  const key = ladderKey(L);
  if (key === m.lrKey) return m.lrCache.get(key);
  let v = m.lrCache.get(key);
  if (!v) {
    v = { ladder: ladder(m.sA, m.sB, L), sAu: urgent(m.sA, L), sBu: urgent(m.sB, L) };
    m.lrCache.set(key, v);
  }
  return v;
}

/**
 * How the last minute is played. Every number here is a fact about basketball, not a fitted
 * parameter, and tools/endgame.mjs measures what they are worth.
 */
export const LATE = {
  on: true,
  // A trailing defence starts fouling when it needs the clock more than it needs the stop. Roughly
  // one extra trip per three points of deficit, and a trip costs about seven seconds.
  foulBase: 4, foulPerPoint: 3.6, foulMax: 35, foulLeadMax: 9,
  foulSecs: 5.2,          // commit the foul, shoot two, inbound. The clock stops for the shots.
  window: 60,             // inside this, a leader holds and a trailer hurries
  hold: 1.70,             // a leader's possession runs this much longer at the buzzer
  hurry: 0.72,            // a trailer's runs this much shorter
  threeWindow: 32, threeLead: 3, threeBoost: 0.55,
  // Playing to the score. See REVERSION below.
  revertFrom: 6, revertScale: 30, revertMax: 0.55, revertSteps: 12,
};

const SIDE_KEYS = ["I", "H", "J", "AH_", "AI_", "AJ_", "AK_", "toThr", "orThr", "z3"];

/** A side that shoots more threes, by moving only the three-point branch threshold. */
function urgent(s, L) {
  return { ...s, z3: s.z3 + L.threeBoost * (10000 - s.z3) };
}

/**
 * REVERSION. Teams play to the score. A side twenty points up takes the pressure off, empties the
 * bench and runs clock; a side twenty down presses, extends the rotation and takes worse shots
 * faster. Both of those pull the two units on the floor toward each other, and the effect is
 * continuous in the margin, not a cliff at some "garbage time" threshold.
 *
 * This is the engine's largest measured defect, and the measurement is in tools/separation.mjs.
 * Replaying 2025-26 and regressing each real margin on the engine's expected margin gives a slope
 * of 1.014: the engine places teams almost exactly the right distance apart. But the real spread
 * of results around that expectation is 11.57 points and the engine's own is 13.26, so the engine
 * invents about 15 per cent more game-to-game randomness than basketball has. Independent
 * possessions have no way to know the game is over.
 *
 * What this reversion is NOT is a cure for the blowout band. tools/separation.mjs --variants sweeps
 * the strength from 0 to 0.95 and the share of games finishing 11+ apart sits at about 54%
 * throughout, against a real 46%, while the slope walks from 1.014 to 1.092. Pulling the two
 * sides together late cannot take back a margin that is already on the board: the fat tail is the
 * excess noise above, not the endgame. So the mild setting is not a trade-off that was struck, it
 * is the only part of the range that costs nothing.
 *
 * Fix: each possession, both sides are pulled toward the midpoint of the pair by an amount that
 * grows with the current margin. Nothing is retuned; the two sides simply stop being as different
 * as they were once the result stops being in doubt. The blend is quantised into a ladder of
 * precomputed side pairs because a 40,000-game run plays about nine million possessions and
 * building a side object inside that loop is not free.
 */
function ladder(sA, sB, L) {
  const out = [];
  for (let i = 0; i < L.revertSteps; i++) {
    const f = (L.revertMax * i) / (L.revertSteps - 1);
    const a = { ...sA }, b = { ...sB };
    for (const k of SIDE_KEYS) {
      const mid = (sA[k] + sB[k]) / 2;
      a[k] = sA[k] + f * (mid - sA[k]);
      b[k] = sB[k] + f * (mid - sB[k]);
    }
    out.push([a, b]);
  }
  return out;
}

/** Which rung of the ladder a margin puts the game on. */
function rung(lead, L) {
  const f = (Math.abs(lead) - L.revertFrom) / L.revertScale;
  if (!(f > 0)) return 0;
  const i = Math.round((Math.min(f, 1) * (L.revertSteps - 1)));
  return i;
}

const tempoOf = (row) => { const t = Number(row[IX.TEMPO]); return Number.isFinite(t) && t > 40 ? t : REF.tempo; };
const z3Of = (row) => { const z = Number(row[IX.Z3]); return Number.isFinite(z) && z > 0 ? z : CAL.z3; };

/**
 * Play one game and return its shape. Single pass, so the detail below costs almost nothing on
 * top of the score. `first` is the opening possession ("A" | "B").
 *
 * Returns { a, b, ot, poss, leadChanges, maxLeadA, maxLeadB, secsLeadA, secsLeadB, tied, boxA, boxB }
 */
export function playTracked(m, rand, first = "B", { box = true, maxOT = 8, late } = {}) {
  const secs = m.secs || SECS;
  const L = late === false ? { ...LATE, on: false } : (late ? { ...LATE, ...late } : (m.lr || LATE));
  // The ladder and the urgent sides have to match L, not the options the matchup was built with.
  // When no `late` is passed, which is every call the site makes, this is m's own precomputed set
  // and costs nothing.
  const V = late && typeof late === "object" ? variantOf(m, L) : m;
  const cntA = box ? new Int16Array(30) : null, cntB = box ? new Int16Array(30) : null;
  const adjA = { oneAndOneMiss: 0, firstMade: 0 }, adjB = { oneAndOneMiss: 0, firstMade: 0 };
  let a = 0, b = 0, clock = 2400, turn = first === "A" ? "A" : "B";
  let poss = 0, leadChanges = 0, maxLeadA = 0, maxLeadB = 0, secsLeadA = 0, secsLeadB = 0, tied = 0, sign = 0;
  let fouled = 0;
  const OT = 300, periods = (c) => (c > 0 ? 0 : 1 + Math.floor(-c / OT));

  for (let k = 0; k < 1500; k++) {
    const prev = clock;
    const onA = turn === "A";
    let s = onA ? m.sA : m.sB;
    let c, p, fm, dt = 0, intentional = false;

    // ---- the last minute --------------------------------------------------------------------
    // rem is the time left in the period being played, which is the whole clock in regulation and
    // the remainder of a five-minute period once the game has gone past zero.
    const rem = L.on ? (clock > 0 ? clock : OT - (((-clock) % OT) || 0)) : Infinity;
    const lead = onA ? a - b : b - a;               // from the point of view of whoever has the ball
    // Playing to the score: the further apart the game is, the more alike the two sides become.
    const r = L.on && V.ladder ? rung(lead, L) : 0;
    if (r > 0) s = onA ? V.ladder[r][0] : V.ladder[r][1];

    if (L.on && lead > 0 && lead <= L.foulLeadMax
        && rem <= Math.min(L.foulMax, L.foulBase + L.foulPerPoint * lead)) {
      // The trailing defence fouls on purpose. This is the core's own two-shot trip, drawn from
      // the core's own free-throw probability for this side, on a stopped clock: codes 1, 2 and 3
      // are "one of two", "two of two" and "none of two", and the core already hands the ball to
      // the other team after 1 and 3.
      const made = (rand() * 100 < s.J ? 1 : 0) + (rand() * 100 < s.J ? 1 : 0);
      c = made === 2 ? 2 : made === 1 ? 1 : 3;
      p = made;
      fm = made === 2;
      dt = L.foulSecs;
      intentional = true;
      fouled++;
    } else {
      // Down three or more with the clock going: take threes. Only the three-point branch
      // threshold moves, which is the same lever extension 2 uses.
      if (L.on && lead <= -L.threeLead && rem <= L.threeWindow) s = onA ? V.sAu : V.sBu;
      c = possession(s, rand);
      fm = firstFreeThrowMade();                     // flags the core set during that call
      p = PT[c] + (c >= 20 && c <= 23 && fm ? 1 : 0);
      dt = secs[c];
      // A leader runs the clock out and a trailer hurries, both more so the closer the buzzer is.
      if (L.on && rem <= L.window && lead !== 0) {
        const near = 1 - rem / L.window;             // 0 a minute out, 1 at the buzzer
        dt *= lead > 0 ? 1 + (L.hold - 1) * near : 1 - (1 - L.hurry) * near;
      }
    }

    if (box) {
      const cnt = onA ? cntA : cntB, adj = onA ? adjA : adjB;
      cnt[c]++;
      if (!intentional && c >= 20 && c <= 23) { if (fm) adj.firstMade++; else if (wasOneAndOne()) adj.oneAndOneMiss++; }
    }
    clock -= dt;
    if (onA) a += p; else b += p;
    poss++;

    const d = a - b, el = prev - clock;
    if (d > 0) { secsLeadA += el; if (d > maxLeadA) maxLeadA = d; }
    else if (d < 0) { secsLeadB += el; if (-d > maxLeadB) maxLeadB = -d; }
    else tied += el;
    const sg = d > 0 ? 1 : d < 0 ? -1 : 0;
    if (sg !== 0) { if (sign !== 0 && sg !== sign) leadChanges++; sign = sg; }

    if (clock < 1 && periods(clock) > periods(prev)) {
      if (a !== b) break;
      if (periods(clock) > maxOT) break;
    }
    turn = turn === "A" ? "B" : "A";
  }
  return {
    a, b, ot: Math.max(0, Math.floor(-clock / OT)), poss, leadChanges, maxLeadA, maxLeadB,
    secsLeadA, secsLeadB, tied, fouled,
    boxA: box ? boxOf(cntA, cntB, adjA) : null,
    boxB: box ? boxOf(cntB, cntA, adjB) : null,
  };
}

// ---- box score by the core's counting rules ------------------------------------------------------
//
//   5. TEAM REBOUNDS. The core credits a rebounder for every miss. A real box score does not: a
//      ball that goes out of bounds off the shooter, a buzzer, and every free throw that is not
//      the last of its trip all end in a team rebound, credited to nobody. Measured on 2025-26,
//      real box scores credit 1.077 rebounds per field-goal miss and the engine credits 1.162, and
//      the whole of the excess sits on the defensive glass: 26.47 defensive rebounds a team-game
//      against a real 24.33. Offensive rebounds already match (10.60 against 10.72), which is why
//      the offensive rebound RATE came out 6.8% low: the denominator was too big.
//      Fix: TEAM_REB of the defensive rebounds the core counts are reported as team rebounds
//      instead. This is a counting convention, not a probability: no possession changes, and
//      POSS does not use DR. The measurement is in tests/engine-lr.test.mjs, which asserts the
//      reported rebounds per miss against the real league's figure.
export const TEAM_REB = 0.081;

const { FG_ATT, FG_MADE, TP_ATT, TP_MADE, DR_CODES } = TABLES;
function boxOf(own, opp, adj) {
  let FGA = 0, FGM = 0, TPA = 0, TPM = 0, OR = 0, DR = 0;
  for (let c = 1; c <= 29; c++) { FGA += FG_ATT[c] * own[c]; FGM += FG_MADE[c] * own[c]; TPA += TP_ATT[c] * own[c]; TPM += TP_MADE[c] * own[c]; }
  for (let c = 11; c <= 18; c++) OR += own[c];
  for (let c = 20; c <= 23; c++) OR += own[c];
  for (const c of DR_CODES) DR += opp[c];
  const TRB = Math.round(DR * TEAM_REB);
  DR -= TRB;
  const FTA = 2 * (own[1] + own[2] + own[3]) + 2 * (own[20] + own[21] + own[22] + own[23]) + own[24] - adj.oneAndOneMiss;
  const FTM = own[1] + 2 * own[2] + adj.firstMade;
  const TO = own[4] + own[5] + own[6] + own[29];
  const ST = opp[6];
  const POSS = (FGA - OR) + TO + 0.437 * FTA;
  return { FGM, FGA, TPM, TPA, FTM, FTA, OR, DR, TRB, TO, ST, POSS };
}

export { makeRng, CAL, HOME };
