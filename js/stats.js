// Where a team sits among all the others, for each thing a team can be good at.
//
// This lives in its own module rather than inside the team page for one reason: it shipped wrong.
// Every getter in the original list was written `() => t.adj.efg`, ignoring the team it was handed
// and returning the page's own team instead. So the comparison set was 365 copies of one number,
// nobody beat anybody, and a team rated 257th was reported as 1st in all ten categories with a
// full bar beside each one. The four tiles above it, whose getters took their argument properly,
// read correctly the whole time, which is exactly why nobody noticed.
//
// A getter here takes a team. tests/stats.test.mjs runs every stat across a real season and checks
// the ranks come out as a proper ordering, which that bug could not have survived.

/** Each thing the team page reports a rank for. `get` takes a TEAM, never closes over one. */
export const STAT_LINES = [
  { key: "efg", label: "Shooting (eFG%)", get: (x) => x.adj.efg, higherBetter: true },
  { key: "p2", label: "Two-point %", get: (x) => x.adj.p2, higherBetter: true },
  { key: "p3", label: "Three-point %", get: (x) => x.adj.p3, higherBetter: true },
  { key: "ft", label: "Free throw %", get: (x) => x.adj.ft, higherBetter: true },
  { key: "orpg", label: "Offensive rebounding", get: (x) => x.adj.orpg, higherBetter: true },
  { key: "tov", label: "Ball security", get: (x) => x.adj.tov, higherBetter: false },
  { key: "ftr", label: "Getting to the line", get: (x) => x.adj.ftr, higherBetter: true },
  { key: "oefg", label: "Shot defence (eFG%)", get: (x) => x.adj.oefg, higherBetter: false },
  { key: "op2", label: "Two-point defence", get: (x) => x.adj.op2, higherBetter: false },
  { key: "otov", label: "Forcing turnovers", get: (x) => x.adj.otov, higherBetter: true },
];

/**
 * One team's rank and percentile in a stat, among every team that has a finite value for it.
 *
 * rank 1 is the best, whichever direction the stat runs: `higherBetter: false` is for a stat you
 * want a small number in, like turnovers committed or opponent shooting percentage. Ties share the
 * better rank, the way a leaderboard does.
 */
export function rankIn(teams, team, get, higherBetter = true) {
  const v = get(team);
  if (!Number.isFinite(v)) return { rank: null, pctile: null, n: 0 };
  let n = 0, better = 0;
  for (const x of teams) {
    const w = get(x);
    if (!Number.isFinite(w)) continue;
    n++;
    if (higherBetter ? w > v : w < v) better++;
  }
  return { rank: better + 1, pctile: n ? (n - better) / n : null, n };
}

/** Every stat line for one team, best percentile first, ready for a bar chart. */
export function strengthsFor(teams, team) {
  return STAT_LINES
    .map((s) => {
      const r = rankIn(teams, team, s.get, s.higherBetter);
      return { key: s.key, label: s.label, value: r.pctile, rank: r.rank, raw: s.get(team) };
    })
    .filter((s) => s.rank != null)
    .sort((a, b) => b.value - a.value);
}
