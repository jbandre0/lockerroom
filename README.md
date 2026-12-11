# Locker Room

A possession-level simulation of real college basketball, built from public ESPN box scores.

Pick any two Division I teams and the site plays the game 40,000 times, one possession at a time,
and shows you the whole distribution rather than a single projected score. Build a 68-team field and
it works out everyone's odds of reaching every round, exactly, from simulated matchups.

There is no machine learning in it, no neural net, and no hand-set "power rating". Every number is
derived from games that were actually played, and every derivation is in this repository.

**It is also tested out of sample and the results are on the site**, including the parts it gets
wrong. See [`accuracy.html`](accuracy.html). A model that will not show you its misses is not
showing you a model.

---

## What it does

| Page | What is on it |
|---|---|
| **Matchup** | 40,000 simulations of one game: win probability with a standard error, the margin and total distributions, pace, lead changes, time leading, spread and total calculators, which stats decide it, and conditional win rates ("if Duke makes 14 threes, it wins 93% of the time") |
| **Bracket** | Build a 68-team field, then get exact round-by-round odds for all 68, plus seed-line value, the upset distribution, and the single most likely Final Four |
| **Rankings** | Every team, opponent-adjusted, sortable on any column |
| **Team** | One team's profile, schedule, and what the model thinks of it |
| **Accuracy** | Walk-forward results on 4,249 out-of-sample games, a calibration curve, comparisons against two baselines, and a plain list of what is still broken |
| **About** | The method, in full, including the two places the engine was extended and why |

Static HTML and ES modules. No build step, no framework, no dependencies. The simulations run in a
Web Worker so the page stays responsive.

## How it works, in six steps

1. **Pull the games.** Every Division I box score ESPN publishes, through its public scoreboard and
   summary endpoints, into `data/raw/`. The site never calls ESPN at runtime.
2. **Adjust for opponent.** Raw stats are mostly schedule. Each rate is decomposed into
   `league + offence(team) + defence(opponent) + venue × home` by alternating weighted least
   squares, weighted by possessions.
3. **Measure how much of each stat is real.** Split each team's season in half by game, adjust each
   half separately, and read the reliability off the covariance between them. That number sets the
   shrinkage, so nothing is shrunk by a constant somebody chose. It lands where basketball analytics
   already knows it should: free-throw percentage *allowed* is 14% signal, three-point percentage
   allowed 28%, while a team's share of shots from three is 90%.
4. **Rate the teams.** Ridge-regularised margins by conjugate gradient, with home-court advantage
   fitted jointly rather than assumed. That matters: the raw home margin in 2025-26 was 5.7 points,
   which is mostly strong teams hosting weak ones. Fitted properly it is **3.55**.
5. **Translate into engine inputs and calibrate.** Nine inputs are solved by a damped fixed-point
   loop until the simulated league reproduces the real one. All nine land within 0.1%.
6. **Simulate.** Possession by possession, 40,000 times.

## The engine, and what was changed

The simulation core in `js/engine.js` is carried over from
[Hardwood](https://github.com/jbandre0/hardwood) unchanged, except for making three private things
exported. Its probability tables were tuned by hand over a long time;
`tests/engine.test.mjs` hashes them, so an edit to that file fails the suite instead of quietly
shifting every prediction on the site.

Locker Room adds exactly **two** columns, in `js/engine-lr.js`, both because the core was built to
simulate hypothetical teams rather than real ones:

- **Pace.** The core's possession count is pinned near 70 whatever you feed it. Real teams run from
  about 60 to 76. The time-per-event table is now scaled by `reference pace ÷ matchup pace`, and
  a requested pace comes back out within a tenth.
- **Shot selection.** The core takes a league-constant share of its shots from three. Real teams
  range from roughly 25% to 52%. That is now per-team, mapped onto the engine's internal scale by a
  line fitted through five measured probes.

Both are tested, and the test for each one *also* asserts that the core on its own does not do the
thing, so the justification cannot rot.

## One mistake worth reading about

The first calibration diverged spectacularly: simulated scoring swung between 59 and 82 points a
game while steals and turnovers collapsed. The cause was that the inputs had been **assumed** to
control the outputs that share their names.

They do not. A measured sensitivity matrix (`tools/jacobian.mjs`) showed that effective field-goal
percentage, offensive rebound rate and points per possession are **emergent** in this engine:
pushing them directly does almost nothing, because they are consequences of shot mix, shooting rates
and rebounding. Calibration now only turns the inputs the matrix says are genuinely diagonal, and
reports the rest without touching them. `tests/model.test.mjs` fails if the two lists ever disagree.

## What it gets wrong

Measured, not guessed, and all of it is on the accuracy page:

- **No endgame.** The engine plays 0:12 exactly like 12:00: no intentional fouling, no clock
  management. Real finals pile up at three to five points because a team ahead by one gets fouled;
  the simulated distribution is nearly flat through there. Overtime comes out at about half the real
  rate. `tools/endgame.mjs` measures the whole shape of this. **It is the biggest improvement left.**
- **Too many blowouts.** Simulated margins spread a little wider than real ones.
- **Rebounds are mis-split.** Every miss gets a rebounder, but real box scores lose 5-7% of misses to
  team rebounds and dead balls. Scoring is corrected for this; the rebound columns are not.
- **Steals are over-differentiated**, and three-point and free-throw percentage are
  under-differentiated.
- **It knows nothing about injuries, lineups, rest or travel.** A team missing its best player is
  rated as though he is playing.

## Running it

```bash
npm test
```

```bash
python3 -m http.server 8000
```

Then open <http://localhost:8000>. It has to be served over HTTP, not opened as a file, because it
uses ES modules and a worker.

## Rebuilding the data

```bash
node tools/fetch_season.mjs 2027
```

```bash
node tools/fetch_boxscores.mjs 2027
```

```bash
node tools/fetch_logos.mjs
```

```bash
node tools/aggregate.mjs 2027 --prior 2026 --reliability 2026
```

`fetch_logos` comes before `aggregate`, not after. It writes the manifest that points each team at
its local logo file, and `aggregate` is what reads it; run it the other way round and every team in
the rebuilt data hotlinks ESPN's image host.

The flags are not optional for a season still being played. A team has ten games in December, so
its own split-half reliability is measured off a tenth of the data and its opponent adjustment has
nothing to lean on. `--prior` blends in the finished season before it and `--reliability` borrows
that season's per-stat reliability. Leave them off and the December top ten reorders, adjusted
tempo runs past anything a completed season has produced, and `tests/model.test.mjs` fails. Drop
them once the season is complete.

```bash
node tools/calibrate.mjs 2026
```

```bash
node tools/backtest.mjs 2026
```

```bash
node tools/build_site_data.mjs
```

`calibrate` and `backtest` want a **completed** season; the live season is built from it. Logos are
downloaded once with `tools/fetch_logos.mjs` and shrunk with `tools/shrink_logos.py`, so the site
serves them itself rather than hotlinking ESPN and leaking visitors' IP addresses to a third party.

## Layout

```
js/engine.js          the pinned simulation core, carried over, do not edit
js/engine-lr.js       the two extensions, documented and tested
js/model.js           adjusted season line  ->  28-column engine row
js/sim.js             40,000 games  ->  everything a matchup page shows
js/bracket-worker.js  the tournament solver: simulate matchups, solve the bracket exactly
js/ui.js              the shell and the chart primitives, plain SVG
tools/lib/season.mjs  the statistical core: opponent adjustment, reliability, ratings
tools/                fetchers, calibration, backtest, measurement
tests/                57 tests, including the engine parity pin
data/                 raw ESPN pulls and everything built from them
```

## Data and attribution

Everything comes from ESPN's public endpoints. Team names, marks and colours belong to their
schools and are used only to identify teams. Nothing here is affiliated with ESPN or the NCAA.

This is a model. It is wrong a lot. The accuracy page says exactly how often.
