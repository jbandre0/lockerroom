# Working in this repository

Locker Room simulates real college basketball from public ESPN box scores. Read `README.md` first;
this file is only the things that are easy to get wrong.

## Hard rules

- **`js/engine.js` is pinned.** It is Hardwood's possession core, carried over, and its probability
  tables were tuned by hand over a long time. `tests/engine.test.mjs` hashes them. Do not edit it to
  change behaviour. Put changes in `js/engine-lr.js` and document them there, in `about.html`, and
  in a test that also asserts what the core does *without* the change.
- **`js/model.js` and `tools/calibrate.mjs` must build rows the same way.** If they drift, the site
  predicts with inputs nobody ever calibrated. `tests/model.test.mjs` checks the knob list; it
  cannot check the arithmetic, so change both together.
- **Do not tune an emergent output.** Points, points per possession, eFG% and rebound share are
  consequences, not settings. `tools/jacobian.mjs` measures which inputs are actually diagonal.
  If an emergent output is wrong, that is a finding about the engine, and the calibration prints it
  rather than hiding it.
- **Never score a model on data it has seen.** `tools/backtest.mjs` rebuilds the season at each
  cutoff with `reliability: null, prior: null`, because both are computed from the full year and
  would leak the future. Keep it that way.
- **A helper in `js/pages/*.js` is a `function` declaration, not a `const` arrow.** Those modules
  use top-level `await`, so a `const` declared below the call is still in its temporal dead zone
  when the page renders. This has broken four pages already. `npm test` runs
  `tools/lint_hoisting.mjs`, which catches it.

## Units that look alike and are not

- **Possessions.** The engine's counter counts *trips*: a possession that continues after an
  offensive rebound is two trips, one possession. A team's listed pace is the box-score figure,
  `FGA - OR + TO + 0.437 × FTA`. These differ by about two and the site shipped the wrong one once.
  `js/sim.js` reports both: `pace` (box score, the one to display) and `trips` (raw).
- **Reach probabilities in `js/bracket-worker.js`.** `reach[k][r]` is "plays a game in round r", so
  `reach[k][7]` is the championship, not `[6]`. In any round the column sums to the number of slots
  in it, which is the accounting check the tests use.
- **Home-court advantage** is a *margin* in points, fitted jointly with the ratings. The raw home
  margin is about two points higher and is mostly schedule. Do not use the raw number.

## Honesty rules

This project's whole value is that its claims are checked. So:

- Any claim about accuracy on the site traces to `data/accuracy.json`, built by a walk-forward run.
- Any claim about a defect traces to a tool that measures it (`tools/endgame.mjs`,
  `tools/jacobian.mjs`, the calibration's own report).
- When a test finds a real defect, **pin the defect and write it on the accuracy page**. Do not
  loosen the test and move on. Several tests here assert that something is wrong on purpose, with a
  comment saying so and what to do when somebody fixes it.

## Commands

```bash
npm test
```

```bash
python3 -m http.server 8000
```

Rebuilding data is in `README.md`. `calibrate` and `backtest` need a completed season.

## Style

- Plain ES modules, no framework, no build step, no dependencies. Keep it that way.
- Comments explain *why*, and especially why something surprising is correct.
- Charts follow the house rules in `js/ui.js`: one axis (never two scales on one chart; use small
  multiples), thin marks, a recessive grid, a hover layer, a legend whenever two series share a
  chart, and a table view behind every figure so nothing is colour-only.
- **The table view is the one house rule the code enforces.** `distChart`, `barRows` and
  `lineChart` take `table: { into }`, `table: { sharedWith }` or `table: { none: "why not" }`, and
  throw without one, because the rule sat in a comment for a long time while six figures broke it.
  Checking it from outside does not work and `tools/doctor.mjs` records why, at length, so nobody
  tries a third time. `tests/ui.test.mjs` asserts that no figure currently claims an exemption; if
  you add one, that is a decision to make on purpose and in the open.
- Prose on the site is direct and does not oversell. If a number is shaky, the page says so.
