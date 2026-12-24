# Locker Room

A possession-level simulation of real college basketball, built from public ESPN box scores.

Pick any two Division I teams and the site plays the game 40,000 times, one possession at a time,
and shows you the whole distribution rather than a single projected score. Pick a tournament field
the way a selection committee does, with an automatic bid for every conference champion and the rest
at large, and it works out everyone's odds of reaching every round, exactly, from simulated
matchups. The default is the 76-team format the NCAA adopted for 2027; the old 68-team one is a
dropdown away.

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
[Hardwood](https://github.com/jbandre0/hardwood) unchanged, except for exporting three internals
`js/engine-lr.js` needs and a consumer otherwise would not: `TABLES`, `firstFreeThrowMade` and
`wasOneAndOne`. (Named rather than counted, so the claim is checkable against the import at the
top of `js/engine-lr.js`.) Its probability tables were tuned by hand over a long time;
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

- **The engine invents randomness. This is the biggest one left.** `tools/separation.mjs` regresses
  every real margin on the engine's expected margin. The slope is 1.01, so the engine places teams
  almost exactly the right distance apart; but real results land 11.6 points either side of that
  expectation and the engine's own simulations land 13.3, so it puts about 15% more randomness into
  a game than basketball has. That one number is the cause of the blowouts, the missing single-digit
  games and most of what is left of the endgame gap. A reversion rule that pulls the two sides
  together as the margin grows is in the engine, but mild. The justification used to be that a
  stronger setting "fixes the margin histogram" at a slope of 1.39, which nobody had run.
  `tools/separation.mjs --variants` runs it now, and the real answer is blunter: sweeping the
  strength from 0 to 0.95 leaves the blowout band at about 54% throughout, against a real
  46%, while the slope walks 1.01 → 1.09. There is no setting that buys the chart, so
  **the mild setting is not a trade-off that was struck; it is the only part of the range that
  costs nothing.**
- **Too many blowouts.** 53.6% of simulated games finish eleven or more points apart against 46.1%
  in reality. The README and the site used to say the gap was about four points; it is seven and a
  half. `tools/endgame.mjs` was totalling the real distribution over every game on file and the
  simulated one over only the games with two rated teams, and the 581 in the gap are nearly all
  Division I against somebody else. Fixed, and the engine looks worse for it.
- **A partial endgame.** Deliberate fouling, clock management and the down-three three are now in
  `js/engine-lr.js`. Three-to-five-point finishes outnumber one-and-two-point ones 1.89 to one in
  reality, 1.40 from the bare core and 1.58 with the rules in, so about a third of the gap closed.
  Overtime is still low, and how low is **not measurable here**: the scoreboard feed carries final
  scores, not periods.
- **Turnover spread is 1.38x too wide and is left alone on purpose.** Correcting it fixed the
  turnover column and pushed the separation slope from 0.99 to 1.05. `tools/dispersion.mjs` refuses
  the correction by name rather than letting somebody drop it quietly.
- **Three-point, free-throw and free-throw-rate inputs are 13-18% too narrow.** The engine passes
  them through faithfully (1.03 to 1.08), so this is over-shrinkage in `tools/aggregate.mjs`, not an
  engine fault. Unanswered.
- **Tempo is right by accident.** End to end it comes out at 0.95 of true skill, which looks fine;
  the input is 1.72x too wide and the engine compresses it by 0.55, and the two cancel.
- **It knows nothing about injuries, lineups, rest or travel.** A team missing its best player is
  rated as though he is playing.

Fixed since the first build: rebounds were mis-split (the core credited a rebounder for every miss;
8.1% of defensive rebounds are now reported as team rebounds, which puts both the defensive rebound
count and the offensive rebound rate on the real numbers), and the steal spread was 1.86x too wide
(now 1.32x).

## Running it

```bash
npm test
```

```bash
npm run doctor
```

A first-visit tour (`js/tour.js`) opens once per browser session and covers all seven pages.
Coverage is a test, not a promise: `tests/tour.test.mjs` fails if a page exists with no step for
it, because once-per-visit is only defensible if one visit shows you the whole site.
Ticking "Don't show this again" writes `lr-tour-done` to `localStorage` and it never opens by
itself again on that browser; the footer link reopens it either way. Both keys are per-browser
and per-device, because the site has no accounts, so clearing site data brings the tour back.

`doctor` answers a question the tests cannot: is anything in `data/` describing inputs that have
since moved? Every tool that writes an artifact records the SHA-256 of what it read, and the
doctor re-hashes and reports what has drifted, with the command that rebuilds it. It exists
because `data/accuracy.json` was once built, then `dispersion --write` changed
`data/calibration.json` under it, and the Accuracy page published an out-of-sample record for a
model that had stopped existing. Nothing failed; a stale artifact is valid JSON with a plausible
date on it. `npm test` runs it.

Inputs are stamped by role. `data/raw/teams.json` supplies names, abbreviations and logo urls
and never a number, so season files record it as an *identity* input: a refetched logo is
reported and does not make anything stale. Stamping it like a data input wedged the scheduled
refresh, which fails before its commit step and so could never repair itself on the next run.

`data/calibration.json` is the one artifact without a stamp, deliberately: re-running
`calibrate` refits against a fresh random draw and would move every published number, so it is
checked by agreement instead, against the home-court figure and league averages it copies out of
the season file. The doctor says which artifacts it cannot check rather than passing them in
silence.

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
node tools/backtest.mjs 2026 --sims 1200
```

`--sims` is in that command on purpose. The published `data/accuracy.json` was built at 1200 and
the tool's own default is 1500, so the command as it used to read here would not reproduce the
file it is supposed to rebuild: every figure on the Accuracy page would shift by a tenth of a
point or so and nothing would say why. The count that built a file is recorded in it, and
`tests/data.test.mjs` checks that this command and that record still agree. Raising it is fine;
raising it silently is not.

The three tools that measure what the engine gets wrong. None of them changes anything unless you
pass `--write`, and only `dispersion` has anything to write: it owns `gain` and `mu` in
`data/calibration.json`, the per-knob *spread* corrections, which `calibrate` carries forward
untouched rather than refitting. The two tools fit two different things into the same file, so run
`dispersion --write` only when you mean to change how far apart the engine puts teams.

```bash
node tools/separation.mjs 2026 --variants
```

`--variants` replays the season under the alternatives this project refuses: the reversion
strength swept from 0 to 0.95, and the turnover spread correction `dispersion` declines by name.
Both refusals are argued from a number on the site, so both numbers have to exist.

```bash
node tools/dispersion.mjs 2026
```

```bash
node tools/endgame.mjs 2026
```

`endgame` reports the real overtime rate only if `data/raw/<season>-periods.json` is there. It is
a side file because backfilling it must not rewrite the games file the whole model is fitted on:

```bash
node tools/fetch_periods.mjs 2026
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
js/engine-lr.js       the five extensions, documented and tested
js/model.js           adjusted season line  ->  28-column engine row
js/sim.js             40,000 games  ->  everything a matchup page shows
js/bracket-field.js   who is in the tournament: automatic bids, at-large, seeding, the play-in
js/bracket-worker.js  the tournament solver: simulate matchups, solve the bracket exactly
js/ui.js              the shell and the chart primitives, plain SVG
tools/lib/season.mjs  the statistical core: opponent adjustment, reliability, ratings
tools/                fetchers, calibration, backtest, measurement
tests/                79 tests, including the engine parity pin
data/                 raw ESPN pulls and everything built from them
```

## Data and attribution

Everything comes from ESPN's public endpoints. Team names, marks and colours belong to their
schools and are used only to identify teams. Nothing here is affiliated with ESPN or the NCAA.

This is a model. It is wrong a lot. The accuracy page says exactly how often.
