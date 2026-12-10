// Locker Room engine. The possession model is the calibrated v9 core in engine.js, untouched.
// This module adds the two things that core cannot express about a REAL team, and that matter
// most when predicting real games.
//
// WHY THESE TWO EXIST (measured, not assumed; see tools/engine_gaps.mjs and
// tests/engine-extensions.test.mjs):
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
// Both extensions are inputs to the existing branch structure. No probability, no seconds value
// and no outcome code was retuned. Everything else about a team (shooting, rebounding, turnovers,
// fouling and what it allows) still comes from the core exactly as before.
//
// A Locker Room row is the 26-column core row plus two columns:
//   26 TEMPO  possessions per game this team plays at (its own pace, before meeting an opponent)
//   27 Z3     three-point branch threshold out of 10000 (solved; CAL.z3 = 4490 is league average)

import { CAL, HOME, makeRng, matchup as coreMatchup, possession, TABLES, firstFreeThrowMade, wasOneAndOne } from "./engine.js";

export const VERSION = "lr1";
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
export function matchup(rowA, rowB, venue = "neutral") {
  const m = coreMatchup(rowA, rowB, venue);
  const tA = tempoOf(rowA), tB = tempoOf(rowB);
  const pace = (tA + tB) / 2;
  m.clk = REF.tempo / pace;                       // >1 slows the game down, <1 speeds it up
  m.pace = pace;
  m.sA.z3 = z3Of(rowA);
  m.sB.z3 = z3Of(rowB);
  m.secs = SECS.map((s) => s * m.clk);
  return m;
}

const tempoOf = (row) => { const t = Number(row[IX.TEMPO]); return Number.isFinite(t) && t > 40 ? t : REF.tempo; };
const z3Of = (row) => { const z = Number(row[IX.Z3]); return Number.isFinite(z) && z > 0 ? z : CAL.z3; };

/**
 * Play one game and return its shape. Single pass, so the detail below costs almost nothing on
 * top of the score. `first` is the opening possession ("A" | "B").
 *
 * Returns { a, b, ot, poss, leadChanges, maxLeadA, maxLeadB, secsLeadA, secsLeadB, tied, boxA, boxB }
 */
export function playTracked(m, rand, first = "B", { box = true, maxOT = 8 } = {}) {
  const secs = m.secs || SECS;
  const cntA = box ? new Int16Array(30) : null, cntB = box ? new Int16Array(30) : null;
  const adjA = { oneAndOneMiss: 0, firstMade: 0 }, adjB = { oneAndOneMiss: 0, firstMade: 0 };
  let a = 0, b = 0, clock = 2400, turn = first === "A" ? "A" : "B";
  let poss = 0, leadChanges = 0, maxLeadA = 0, maxLeadB = 0, secsLeadA = 0, secsLeadB = 0, tied = 0, sign = 0;
  const OT = 300, periods = (c) => (c > 0 ? 0 : 1 + Math.floor(-c / OT));

  for (let k = 0; k < 1500; k++) {
    const prev = clock;
    const s = turn === "A" ? m.sA : m.sB;
    const c = possession(s, rand);
    const fm = firstFreeThrowMade();                 // flags the core set during that call
    const p = PT[c] + (c >= 20 && c <= 23 && fm ? 1 : 0);
    if (box) {
      const cnt = turn === "A" ? cntA : cntB, adj = turn === "A" ? adjA : adjB;
      cnt[c]++;
      if (c >= 20 && c <= 23) { if (fm) adj.firstMade++; else if (wasOneAndOne()) adj.oneAndOneMiss++; }
    }
    clock -= secs[c];
    if (turn === "A") a += p; else b += p;
    poss++;

    const d = a - b, dt = prev - clock;
    if (d > 0) { secsLeadA += dt; if (d > maxLeadA) maxLeadA = d; }
    else if (d < 0) { secsLeadB += dt; if (-d > maxLeadB) maxLeadB = -d; }
    else tied += dt;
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
    secsLeadA, secsLeadB, tied,
    boxA: box ? boxOf(cntA, cntB, adjA) : null,
    boxB: box ? boxOf(cntB, cntA, adjB) : null,
  };
}

// ---- box score by the core's counting rules ------------------------------------------------------
const { FG_ATT, FG_MADE, TP_ATT, TP_MADE, DR_CODES } = TABLES;
function boxOf(own, opp, adj) {
  let FGA = 0, FGM = 0, TPA = 0, TPM = 0, OR = 0, DR = 0;
  for (let c = 1; c <= 29; c++) { FGA += FG_ATT[c] * own[c]; FGM += FG_MADE[c] * own[c]; TPA += TP_ATT[c] * own[c]; TPM += TP_MADE[c] * own[c]; }
  for (let c = 11; c <= 18; c++) OR += own[c];
  for (let c = 20; c <= 23; c++) OR += own[c];
  for (const c of DR_CODES) DR += opp[c];
  const FTA = 2 * (own[1] + own[2] + own[3]) + 2 * (own[20] + own[21] + own[22] + own[23]) + own[24] - adj.oneAndOneMiss;
  const FTM = own[1] + 2 * own[2] + adj.firstMade;
  const TO = own[4] + own[5] + own[6] + own[29];
  const ST = opp[6];
  const POSS = (FGA - OR) + TO + 0.437 * FTA;
  return { FGM, FGA, TPM, TPA, FTM, FTA, OR, DR, TO, ST, POSS };
}

export { makeRng, CAL, HOME };
