// Measure what each engine input actually controls.
//
//   node tools/jacobian.mjs [2026]
//
// The calibration can only tune an input that moves the output it is supposed to move. Guessing
// which does which produced a diverging fit, so this prints the real sensitivity matrix: every
// input nudged one at a time, every output measured. Read it before touching tools/calibrate.mjs.
//
// Columns are outputs, rows are inputs. Each cell is d(output)/d(input) in the stats' own units.

import { readFileSync } from "node:fs";
import { matchup, playTracked, makeRng, IX } from "../js/engine-lr.js";
import { rowFor } from "../js/model.js";

const season = Number(process.argv.slice(2).find((a) => /^\d{4}$/.test(a)) || 2026);
const S = JSON.parse(readFileSync(`data/seasons/${season}.json`, "utf8"));
const { games } = JSON.parse(readFileSync(`data/raw/${season}-games.json`, "utf8"));
const box = JSON.parse(readFileSync(`data/raw/${season}-box.json`, "utf8"));
const byId = new Map(S.teams.map((t) => [t.id, t]));

// a fixed slice of the real schedule, enough to be stable and quick
const sched = [];
for (const g of games) {
  if (!box[g.id] || !g.final || !byId.has(g.home.id) || !byId.has(g.away.id)) continue;
  sched.push(g);
}
const slice = sched.filter((_, i) => i % 5 === 0);
const SIMS = 14;

/** Replay the slice with every team's row passed through `tweak`, and summarise the output. */
function run(tweak, seed = 31337) {
  const rows = new Map(S.teams.map((t) => {
    const r = rowFor(t, null, { hfa: S.hfa });
    tweak(r, t);
    return [t.id, r];
  }));
  let G = 0, PTS = 0, FGA = 0, FGM = 0, TPA = 0, TPM = 0, FTA = 0, FTM = 0, OR = 0, DR = 0, TO = 0, ST = 0, POSS = 0;
  const rand = makeRng(seed);
  for (const g of slice) {
    const m = matchup(rows.get(g.home.id), rows.get(g.away.id), g.neutral ? "neutral" : "A_home");
    for (let s = 0; s < SIMS; s++) {
      const r = playTracked(m, rand, s % 2 ? "A" : "B");
      for (const [pts, bx] of [[r.a, r.boxA], [r.b, r.boxB]]) {
        G++; PTS += pts; FGA += bx.FGA; FGM += bx.FGM; TPA += bx.TPA; TPM += bx.TPM;
        FTA += bx.FTA; FTM += bx.FTM; OR += bx.OR; DR += bx.DR; TO += bx.TO; ST += bx.ST; POSS += bx.POSS;
      }
    }
  }
  return {
    pts: PTS / G, tempo: POSS / G, ppp: PTS / POSS,
    p2: ((FGM - TPM) / (FGA - TPA)) * 100, p3: (TPM / TPA) * 100, ft: (FTM / FTA) * 100,
    efg: ((FGM + 0.5 * TPM) / FGA) * 100, tpr: TPA / FGA, ftr: FTA / FGA,
    orb: OR / (OR + DR), to: TO / G, st: ST / G, fga: FGA / G, dr: DR / G,
  };
}

const OUTS = ["pts", "tempo", "ppp", "p2", "p3", "ft", "efg", "tpr", "ftr", "orb", "to", "st", "fga", "dr"];

// inputs to probe: [label, nudge size, how to apply it to a row]
const INPUTS = [
  ["PPG", 4, (r) => { r[IX.PPG] += 4; }],
  ["ST", 1, (r) => { r[IX.ST] += 1; }],
  ["BL", 1, (r) => { r[IX.BL] += 1; }],
  ["TO", 1, (r) => { r[IX.TO] += 1; }],
  ["FT%", 3, (r) => { r[IX["FT%"]] += 3; }],
  ["3P%", 3, (r) => { r[IX["3P%"]] += 3; }],
  ["OR/G", 2, (r) => { r[IX.OR] += 2 * r[IX.Games]; }],
  ["DR/G", 2, (r) => { r[IX.DR] += 2 * r[IX.Games]; }],
  ["2P%", 3, (r) => { r[IX["2P%"]] += 3; }],
  ["OEFG%", 3, (r) => { r[IX["OEFG%"]] += 3; }],
  ["POSS", 3, (r) => { r[IX.POSS] += 3; }],
  ["OppOR/G", 2, (r) => { r[IX["OppOR/G"]] += 2; }],
  ["Opp2P%", 3, (r) => { r[IX["Opp2P%"]] += 3; }],
  ["Opp3P%", 3, (r) => { r[IX["Opp3P%"]] += 3; }],
  ["OppTO%", 2, (r) => { r[IX["OppTO%"]] += 2; }],
  ["OppFTA/FGA", 0.04, (r) => { r[IX["OppFTA/FGA"]] += 0.04; }],
  ["FTA/FGA", 0.04, (r) => { r[IX["FTA/FGA"]] += 0.04; }],
  ["TEMPO", 3, (r) => { r[IX.TEMPO] += 3; }],
  ["Z3", 600, (r) => { r[IX.Z3] += 600; }],
];

console.log(`sensitivity on ${slice.length} games x ${SIMS} sims, season ${season}\n`);
const base = run(() => {});
console.log(`baseline: ${OUTS.map((o) => `${o} ${base[o].toFixed(3)}`).join("  ")}\n`);

const head = ["input".padEnd(11), ...OUTS.map((o) => o.padStart(8))].join(" ");
console.log(head);
console.log("-".repeat(head.length));
const J = {};
for (const [label, d, apply] of INPUTS) {
  const up = run(apply);
  J[label] = {};
  const cells = OUTS.map((o) => {
    const s = (up[o] - base[o]) / d;
    J[label][o] = s;
    const rel = Math.abs(up[o] - base[o]) / Math.max(1e-9, Math.abs(base[o]));
    return (rel < 0.002 ? "." : s.toFixed(3)).padStart(8);   // "." = moved it less than 0.2%
  });
  console.log([label.padEnd(11), ...cells].join(" "));
}
console.log("\n'.' means that input moved that output by under 0.2% - treat it as no control.");
