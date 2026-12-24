// The accuracy page. Every number here comes from walk-forward testing: at each cutoff date the
// whole season is rebuilt from games played strictly BEFORE that date, with no prior-season blend
// and no reliability estimates borrowed from the full year, and then the next slice of games is
// predicted. Nothing on this page was scored on data the model had already seen.
//
// This page exists to make the model falsifiable. If a number here is bad, it says so.

import { accuracy, calibration, endgame, dispersion, separation, index, fail } from "../data.js";
import { shell, pct, f1, f2, sgn, esc, lineChart, barRows, el } from "../ui.js";

/** Brier scores read better without the leading zero: .198, not 0.198. */
function brier(v) { return Number.isFinite(v) ? v.toFixed(3).replace(/^0/, "") : "–"; }

shell({ page: "accuracy.html" });
const out = document.getElementById("out");

try {
  const [A, C, idx] = await Promise.all([accuracy(), calibration(), index()]);
  const E = await endgame().catch(() => null);
  const D = await dispersion().catch(() => null);
  const P = await separation().catch(() => null);
  render(A, C, idx, E, D, P);
} catch (e) {
  fail(out, e);
}

function render(A, C, idx, EG, D, P) {
  const E = A.models.engine, R = A.models.ratingOnly, H = A.models.homeAlways;
  // The alternatives tools/separation.mjs --variants replayed. Absent on a separation.json built
  // before that flag existed, so everything that reads it is guarded rather than assumed.
  const V = P?.variants ?? null;
  const season = idx.seasons.find((s) => String(s.season) === String(A.season));

  out.innerHTML = `
    <h1>Accuracy</h1>
    <p class="sub">The model was tested the only way a prediction model can honestly be tested:
    walk-forward. At ${A.cutoffs} cutoff dates through the ${esc(season ? season.label : A.season)} season,
    every rating and every stat was rebuilt using <b>only games played before that date</b>, and then
    the games that came next were predicted. ${A.n.toLocaleString()} games were scored this way, none
    of them visible to the model when it made the call.</p>

    <div class="tiles">
      ${tile("Games predicted", A.n.toLocaleString(), `${A.cutoffs} cutoffs from ${esc(A.firstCutoff)}`)}
      ${tile("Picked the winner", pct(E.acc), `vs ${pct(H.acc)} picking the home team every time`)}
      ${tile("Brier score", brier(E.brier), "lower is better &middot; 0.25 = a coin flip")}
      ${tile("Margin error", `${f1(E.marginMAE)} pts`, `off by ${f1(E.marginMAE)} on average, either way`)}
    </div>

    <section class="card">
      <h2>Is it honest about its own confidence?</h2>
      <p class="note">A model can pick winners well and still lie about how sure it is. This is the
      test that catches that. Group every prediction by what the model <i>said</i>, then check what
      actually happened. The dots should sit on the dashed line. Above it the model is underconfident,
      below it it is bluffing.</p>
      <div id="cal"></div>
      <div id="calTable"></div>
      <p class="note">When the model was at least 80% sure, it said that
      ${A.highConfidence.n.toLocaleString()} times and the underdog still won
      ${A.highConfidence.upsets} of them, ${pct(A.highConfidence.rate)}.${A.highConfidence.expected != null ? `
      The figure to read that against is not 20%: across those games the model's average stated
      probability was ${pct(A.highConfidence.said, 1)}, so it predicted
      ${pct(A.highConfidence.expected, 1)} upsets for itself and got ${pct(A.highConfidence.rate, 1)}
      &mdash; ${A.highConfidence.rate < A.highConfidence.expected
        ? "fewer than it expected, so it is slightly underconfident at the top end"
        : "more than it expected, so it is slightly overconfident at the top end"}.
      This page used to compare the observed rate against a flat 20%, which is not a number the
      model ever claimed: &ldquo;at least 80% sure&rdquo; is a bucket averaging
      ${pct(A.highConfidence.said, 1)}, not 80%. Against the wrong baseline the fit looked better
      than it is.` : ""}</p>
    </section>

    <section class="card">
      <h2>Compared to the alternatives</h2>
      <p class="note">A simulation is only worth the CPU if it beats the cheap thing. Two cheap
      things: a plain rating difference pushed through a logistic curve (fitted at every cutoff on
      the games before it), and picking the home team every single time. Brier score, so shorter is
      better.</p>
      <div id="models"></div>
      <div class="tablewrap" id="modelsTable" style="margin-top:14px">
        <table>
          <thead><tr><th>Model</th><th class="num">Winner</th><th class="num">Brier</th><th class="num">Log loss</th><th class="num">Margin MAE</th><th class="num">Margin bias</th></tr></thead>
          <tbody>
            ${modelRow(E, true)}
            ${modelRow(R, false)}
            ${modelRow(H, false)}
          </tbody>
        </table>
      </div>
      <p class="note">The simulation wins on Brier and on log loss, which is where honest
      confidence shows up, and loses by a tenth of a point on raw margin error. Read that plainly:
      the possession engine is <b>better calibrated</b> than a rating curve, not dramatically better
      at guessing the final score. If all you want is a point spread, a rating difference gets you
      most of the way. The engine earns its keep on the distribution around that spread, which is
      the whole product.</p>
    </section>

    <section class="card">
      <h2>Where it is strong and where it is not</h2>
      <p class="note">Breaking the same predictions apart by situation. The slices are not
      independent of each other and some are small, so treat these as directional.</p>
      <div class="tablewrap">
        <table>
          <thead><tr><th>Situation</th><th class="num">Games</th><th class="num">Winner</th><th class="num">Brier</th><th class="num">Margin MAE</th><th class="num">Total bias</th></tr></thead>
          <tbody>${A.slices.map(sliceRow).join("")}</tbody>
        </table>
      </div>
      <p class="note">The row that matters most is <b>close on paper</b>. On games the model called
      a near coin flip it hit ${pct(A.slices.find((s) => /close/i.test(s.name))?.acc ?? NaN)}, which is
      barely better than a coin flip, because those games genuinely are close to coin flips. Nobody
      beats those by much. If a model claims it does, check their walk-forward.</p>
    </section>

    <section class="card">
      <h2>Month by month</h2>
      <p class="note">Early-season predictions are made from fewer games, so the ratings are
      shakier, but the <i>opponents</i> are also more mismatched, which makes games easier to call.
      Those two pull in opposite directions.</p>
      <div class="grid cols-2">
        <div id="monthAcc"></div>
        <div id="monthMae"></div>
      </div>
      <div id="monthTable"></div>
    </section>

    <section class="card">
      <h2>Totals</h2>
      <p class="note">Scoring is harder to predict than winning, because both teams' shooting luck
      adds instead of cancelling.</p>
      <div class="tiles">
        ${tile("Total points error", `${f1(A.totals.mae)} pts`, "average miss on the combined score")}
        ${tile("Total points bias", `${sgn(A.totals.bias)} pts`, A.totals.bias > 0 ? "simulates slightly high" : "simulates slightly low")}
        ${tile("Margin bias", `${sgn(E.marginBias)} pts`, "toward the favourite")}
      </div>
    </section>

    <section class="card" id="endgame">
      <h2>The end of a close game</h2>
      <p class="note">This is the clearest thing the model gets wrong, and it is worth its own
      section because it is not a rounding error, it is a missing mechanism.</p>
      <p class="note">Real basketball does not end at a random margin. Inside the last minute a
      trailing team fouls on purpose and a leading team shoots free throws, which drags final
      margins <b>out</b> of the one- and two-point band and <b>into</b> the three-to-five band, and
      sends some of them all the way to a tie and into overtime. The engine runs the clock at 0:12
      exactly the way it runs it at 12:00. It has no idea the game is nearly over.</p>
      <div id="eg"></div>
      <div id="egTable"></div>
      <p class="note"><b>Since this was written, three of those rules were added</b>, and they are
      in <code>js/engine-lr.js</code>: a trailing defence fouls on purpose inside the last few
      seconds, a leader runs the clock out, and a team down three or more shoots threes. All three
      are built out of pieces the core already had, so no probability was retuned. They close
      about a third of the gap. Counted against the real league, three-to-five-point finishes
      outnumber one-and-two-point finishes
      ${EG ? `${f2(EG.bands[1].real / EG.bands[0].real)} to one in reality,
      ${f2(EG.bands[1].noLate / EG.bands[0].noLate)} to one from the bare core and
      ${f2(EG.bands[1].sim / EG.bands[0].sim)} to one with the rules in` : "1.89 to one in reality against 1.58 with the rules in"}.
      The rest of the gap is still here, and the reason is in the next section: it is not the
      endgame, it is how much randomness the engine puts in a whole game.</p>
      <p class="note">Overtime is still understated, and now by a measured amount. The simulated
      rate is ${EG ? pct(EG.simOvertimeRate, 2) : "about 2.4%"}, up from
      ${EG ? pct(EG.simOvertimeRateNoLate, 2) : "about 2.3%"} before the rules went in, against a
      real ${EG && EG.realOvertimeRate != null ? pct(EG.realOvertimeRate, 2) : "5.65%"}: the engine
      reaches overtime
      ${EG && EG.realOvertimeRate != null ? f2(EG.realOvertimeRate / EG.simOvertimeRate) : "2.3"}
      times less often than the real game does.${EG && EG.realOvertimeKnown
        ? ` That is ${EG.realOvertimeGames.toLocaleString()} of ${EG.realOvertimeKnown.toLocaleString()} games, over exactly the set the bands above are counted on.`
        : ""}</p>
      <p class="note">This paragraph used to say the real rate was <b>not measurable from the data
      on file</b>, because &ldquo;ESPN's scoreboard feed carries final scores, not periods&rdquo;.
      That was wrong, and worth saying plainly: every scoreboard row carries
      <code>status.period</code>, and the fetcher simply never read it. The number was one field
      away the whole time. <code>tools/fetch_periods.mjs</code> backfills it.</p>
    </section>

    <section class="card warnbox">
      <h2>What is still wrong with it</h2>
      <p class="note">Found by comparing 40,000 simulated games against the real league, not by
      hoping. These are live defects, not historical notes.</p>
      <ul class="note bullets">
        <li><b>The engine invents randomness.</b> This is the big one, and it is the cause of the
        blowouts, the missing single-digit games and most of what is left of the endgame gap.
        Replay the season and regress each real margin on the engine's expected margin:
        <code>tools/separation.mjs</code> puts the slope at ${P ? f2(P.slope) : "1.01"}, which
        means the engine places teams almost exactly the right distance apart. But real results
        land ${P ? f1(P.residSd) : "11.6"} points either side of that expectation and the engine's
        own simulations land ${P ? f1(P.engineSd) : "13.3"} points either side, so it puts
        <b>${P ? pct(P.excessNoise, 0) : "15%"} more randomness</b> into a game than basketball
        has. Independent possessions have no way to know the game is over. A reversion rule that
        pulls the two sides together as the margin grows is in the engine, but only mildly.${V ? `
        This page used to justify that by saying a setting strong enough to fix the margin
        histogram drags the slope from 0.99 to 1.39. Nobody had ever run it.
        <code>tools/separation.mjs --variants</code> now does, and the real answer is worse for the
        rule and better for the refusal: across the whole range the blowout band does not move at
        all, sitting at ${pct(V.revert55.blowoutSim, 1)} at the shipped setting and
        ${pct(V.revert95.blowoutSim, 1)} at the strongest, against a real
        ${pct(P.blowout.real, 1)}, while the slope walks from ${f2(V.revert55.slope)} to
        ${f2(V.revert95.slope)}. There is no setting that buys the chart. Pulling the sides
        together late cannot take back a margin already on the board, so the fat tail is the
        excess noise above and nothing else.` : ""}</li>
        <li><b>It produces too many blowouts</b>, which is the same defect seen from outside.
        ${EG ? `${pct(EG.bands[3].sim, 1)} of simulated games end by eleven or more against
        ${pct(EG.bands[3].real, 1)} in reality.` : ""}
        <b>This page used to say that gap was about four points. It is seven and a half.</b> The
        tool totalled the real distribution over every game on file and the simulated one over
        only the games with two rated teams, and the ${EG ? EG.skippedGames : 581} in the gap are
        almost all Division I against somebody else, which is to say blowouts. Counted like for
        like the real figure drops and the engine looks worse. Fixed in
        <code>tools/endgame.mjs</code>.</li>
        <li><b>Steals came out too spread out, and that part is now partly corrected.</b> The
        engine amplifies the steal spread across teams by
        ${D ? f2(D.knobs.stl.engineGain) : "2.16"}, measured by <code>tools/dispersion.mjs</code>,
        so uncorrected it put simulated teams ${D ? f2(D.knobs.stl.engineGain * D.knobs.stl.inputRatio) : "2.29"}
        times as far apart as real teams truly are, and a steal-heavy team looked more distinctive
        in here than any real team is. The input is now narrowed by the measured amount, which brings that to
        ${D ? f2(D.knobs.stl.netRatio) : "1.32"}. It does not go all the way, and the reason is
        worth stating: narrowing the input to
        ${D ? f2(D.knobs.stl.fedRatio) : "0.61"} of true skill only moved the output to
        ${D ? f2(D.knobs.stl.netRatio) : "1.32"}, so roughly two thirds of a steal a game of the
        engine's spread does not come from the steal input at all. Closing the rest would mean
        feeding it a steal column no real league resembles, which is a worse lie than the one it
        fixes.</li>
        <li><b>Turnovers have the same fault and are deliberately left alone.</b> The engine
        amplifies them by ${D ? f2(D.knobs.tov.engineGain) : "1.38"}. Correcting it fixes the
        turnover column and pushes the separation slope${V && V.tovCorrected
          ? ` from ${f2(V.baseline.slope)} to ${f2(V.tovCorrected.slope)}`
          : " away from one"}, because turnovers decide how many possessions each side gets.
        ${V && V.tovCorrected ? "That cost is measured by <code>tools/separation.mjs --variants</code>, which replays the season with the correction in; it used to be quoted from nowhere as 0.99 to 1.05." : ""} A better box score is not worth a worse
        prediction, so the correction is refused by name in the tool rather than quietly
        dropped.</li>
        <li><b>Three-point and free-throw percentage are under-differentiated, but by less than
        this page used to claim.</b> Comparing simulated spread against real spread is the wrong
        test: a real team's season is its skill plus a year of luck, so the real spread is wider
        than skill and any honest model should come out under it. Against the real spread scaled
        down by measured reliability, three-point percentage comes out
        ${D ? f2(D.knobs.p3.netRatio) : "0.88"} and free-throw percentage
        ${D ? f2(D.knobs.ft.netRatio) : "0.85"} of where it should be, not the 40% and 30% short
        this page reported. And the engine is not the culprit: it passes both through at
        ${D ? f2(D.knobs.p3.engineGain) : "1.06"} and ${D ? f2(D.knobs.ft.engineGain) : "1.02"}.
        The <i>inputs</i> are too narrow, which is a question about the shrinkage in
        <code>tools/aggregate.mjs</code>, and it has not been answered.</li>
        <li><b>Tempo is right by accident.</b> End to end the simulated spread of pace across
        teams is ${D ? f2(D.knobs.tempo.netRatio) : "0.94"} of true skill, which looks fine. It is
        not: the input spread is ${D ? f2(D.knobs.tempo.inputRatio) : "1.72"} times too wide and
        the engine compresses it by ${D ? f2(D.knobs.tempo.engineGain) : "0.56"}, and the two
        errors cancel. Two large errors that happen to cancel will not stay cancelled, and
        <code>tools/dispersion.mjs</code> prints a warning when it sees one.</li>
        <li><b>Nothing here knows about injuries, suspensions, travel, rest, or who is actually on
        the floor.</b> It is a season-to-date box-score model. A team missing its best player is
        rated as though he is playing.</li>
        <li><b>The ${idx.current} season is still young.</b> Ratings this early are blended toward
        last season and will move a lot. The tested numbers on this page come from a
        <b>completed</b> season, not from the live one.</li>
      </ul>
    </section>

    <section class="card">
      <h2>Rules this test followed</h2>
      <ul class="note bullets">
        <li>Ratings, adjusted stats and home-court advantage at each cutoff were fitted on games
        <b>before</b> that cutoff only.</li>
        <li>No prior-season blend and no league-wide reliability estimates were carried in, because
        both were computed from the full season and would leak the future.</li>
        <li>Games were predicted with ${A.sims.toLocaleString()} simulations each, stepped every
        ${A.step} to keep the walk-forward affordable. The site itself runs 40,000, which tightens
        the win probability but does not move it.</li>
        <li>The logistic baseline had its scale refitted at every cutoff, by scanning for the scale
        that minimised log loss on games before the cutoff, so it is not handicapped.</li>
        <li>Neutral-site games were simulated with no home edge. Everything else got the fitted
        home-court advantage for that cutoff.</li>
      </ul>
      <p class="note">Built ${esc(new Date(A.built).toISOString().slice(0, 10))} by
      <code>node tools/backtest.mjs ${esc(String(A.season))} --sims ${A.sims}</code>. The raw
      output is <a href="data/accuracy.json">data/accuracy.json</a>. Rerun that exact command and
      the numbers reproduce.</p>
      <p class="note"><b>They did not, until recently, and that is worth writing down here rather
      than quietly fixing.</b> This file was built before the steal-spread correction went into
      <code>data/calibration.json</code>, and was never rebuilt afterwards. The input narrowed, the
      engine got slightly less confident, and this page went on publishing an out-of-sample record
      belonging to a model that had stopped existing: 873 predictions at 80% or better where the
      shipping model makes ${A.highConfidence.n}, and a 90-100% bucket of 289 against
      ${A.calibration.find((b) => b.lo === 90)?.n ?? "?"}. Every figure moved a little, in a
      direction nobody had chosen. A stale accuracy file looks exactly like a fresh one, which is
      the whole problem. Every generated file in <code>data/</code> now records a hash of what it
      was built from, and <code>node tools/doctor.mjs</code> re-checks them and fails
      <code>npm test</code> when any of them is describing inputs that have since moved, so this
      particular lie cannot be told silently again. The corrected figures are slightly
      <i>better</i> than the ones that were up, which is not the point.</p>
    </section>
  `;

  /**
 * The y range for the endgame figure, from the data rather than from a constant.
 *
 * It was [2.5, 6.5]. The real share at a 16-point margin is 2.4987%, which is under the floor by
 * roughly a thousandth of a percentage point, so the real line quietly stopped one step short of
 * the right-hand edge and nothing said why. On the one chart whose entire argument is "the
 * engine's tail is wrong", the tail was the part being cropped. The table behind it was always
 * right, which is how it went unnoticed.
 *
 * Padded by a twentieth of the range and rounded outwards to a half, so the axis still lands on
 * readable numbers instead of 2.4987.
 */
function egDomain(show) {
  const ys = show.flatMap((m) => [m.real * 100, m.sim * 100]);
  const lo = Math.min(...ys), hi = Math.max(...ys), pad = Math.max(0.1, (hi - lo) / 20);
  return [Math.floor((lo - pad) * 2) / 2, Math.ceil((hi + pad) * 2) / 2];
}

// ---- calibration -------------------------------------------------------------------------
  lineChart(out.querySelector("#cal"), [{
    label: "the model",
    color: "var(--series-1)",
    points: A.calibration.map((b) => ({ x: b.said * 100, y: b.got * 100, b })),
  }], {
    width: 560, height: 280, xDomain: [45, 100], yDomain: [45, 100], diagonal: true,
    xLabel: "what the model said (%)", yLabel: "what happened (%)",
    fmtX: (v) => `${Math.round(v)}%`, fmtY: (v) => `${Math.round(v)}%`,
    directLabel: false,
    aria: "Calibration: predicted win probability against observed win rate, with a perfect-calibration diagonal",
    tipOf: (p) => `said <b>${pct(p.b.said)}</b> &rarr; won <b>${pct(p.b.got)}</b><br>
      <span class="dim">${p.b.n.toLocaleString()} games in the ${p.b.lo}&ndash;${p.b.hi}% band</span>`,
    table: {
      into: out.querySelector("#calTable"),
      rows: A.calibration.map((b) => [`${b.lo}–${b.hi}%`, b.n.toLocaleString(), pct(b.said), pct(b.got), sgn((b.got - b.said) * 100)]),
      head: ["Band", "Games", "Model said", "Actually won", "Miss (pts)"],
      caption: "Show the calibration numbers",
    },
  });

  // ---- the endgame -----------------------------------------------------------------------
  if (EG) {
    const host = out.querySelector("#eg");
    const show = EG.margins.filter((m) => m.margin <= 16);
    lineChart(host, [
      { label: "real", color: "var(--series-1)", points: show.map((m) => ({ x: m.margin, y: m.real * 100, m, which: "real" })) },
      { label: "simulated", color: "var(--series-2)", points: show.map((m) => ({ x: m.margin, y: m.sim * 100, m, which: "sim" })) },
    ], {
      width: 620, height: 270, xDomain: [1, 16], yDomain: egDomain(show),
      xLabel: "final margin (points)", yLabel: "share of games (%)",
      fmtX: (v) => String(Math.round(v)), fmtY: (v) => v.toFixed(1),
      directLabel: false,
      aria: "Share of games ending at each final margin, real against simulated",
      tipOf: (p) => `<b>${p.m.margin} point${p.m.margin > 1 ? "s" : ""}</b><br>
        real ${pct(p.m.real, 2)}<br>simulated ${pct(p.m.sim, 2)}`,
      table: {
        into: out.querySelector("#egTable"),
        rows: EG.bands.map((b) => [b.name, pct(b.real, 2), pct(b.sim, 2), sgn((b.sim - b.real) * 100, 2)])
          .concat([["simulated overtime rate", "–", pct(EG.simOvertimeRate, 2), "understated"]]),
        head: ["Final margin", "Real", "Simulated", "Gap (pts)"],
        caption: "Show the margin bands",
      },
    });
    host.insertAdjacentHTML("afterend", `
      <div class="legend">
        <span><i class="swatch" style="background:var(--series-1)"></i>real games (${EG.realGames.toLocaleString()})</span>
        <span><i class="swatch" style="background:var(--series-2)"></i>simulated (${EG.simGames.toLocaleString()}, same schedule)</span>
      </div>
      <p class="note">Watch the real line climb from one point to four and then fall away. The
      simulated line is almost flat through there. That bump is the endgame, and the engine does
      not have one.</p>`);
  } else {
    out.querySelector("#eg").closest("section").remove();
  }

  // ---- model comparison --------------------------------------------------------------------
  const COLORS = { engine: "var(--series-1)", ratingOnly: "var(--series-2)", homeAlways: "var(--series-3)" };
  barRows(out.querySelector("#models"), [
    { label: "40k possessions", value: E.brier, key: "engine" },
    { label: "rating + logistic", value: R.brier, key: "ratingOnly" },
    { label: "always the home team", value: H.brier, key: "homeAlways" },
  ], {
    width: 560, labelW: 150, max: 0.26,
    colorOf: (d) => COLORS[d.key],
    fmt: (v) => brier(v),
    aria: "Brier score by model, lower is better",
    // This figure's table is the six-column one already written into the markup above, which
    // carries more than the bars do; sharedWith points at it rather than duplicating it.
    table: { sharedWith: out.querySelector("#modelsTable") },
  });

  // ---- month by month ----------------------------------------------------------------------
  // Two charts, not two scales on one chart. A single axis carrying a percentage and a points
  // figure means rescaling one of them, and a rescaled axis is a way of making any two lines look
  // however you want. Small multiples say the same thing without the trick.
  const ms = A.byMonth.filter((m) => m.n >= 30);
  const monthPlot = (host, pick, { title, yDomain, fmtY, unit, table }) => {
    lineChart(out.querySelector(host), [{
      label: title, color: "var(--series-1)",
      points: ms.map((m, i) => ({ x: i, y: pick(m), m })),
    }], {
      width: 520, height: 300, xDomain: [-0.3, ms.length - 0.7], yDomain,
      xTicks: ms.length, yTicks: 4, title,
      fmtX: (v) => (ms[Math.round(v)] ? monthName(ms[Math.round(v)].month) : ""),
      fmtY, directLabel: false, aria: title,
      tipOf: (p) => `<b>${monthName(p.m.month)}</b><br>${fmtY(p.y)} ${unit}<br>
        <span class="dim">${p.m.n.toLocaleString()} games</span>`,
      table,
    });
  };
  // Small multiples, one table. The first plot owns it and carries both series, because a reader
  // comparing accuracy against margin error wants them on the same rows.
  monthPlot("#monthAcc", (m) => m.acc * 100, {
    title: "Picked the winner", yDomain: [55, 85], fmtY: (v) => `${v.toFixed(0)}%`, unit: "",
    table: {
      into: out.querySelector("#monthTable"),
      rows: A.byMonth.map((m) => [monthName(m.month), m.n.toLocaleString(), pct(m.acc), brier(m.brier), f1(m.marginMAE)]),
      head: ["Month", "Games", "Winner", "Brier", "Margin MAE"],
      caption: "Show every month",
    },
  });
  monthPlot("#monthMae", (m) => m.marginMAE, {
    title: "Margin error", yDomain: [7, 12], fmtY: (v) => v.toFixed(1), unit: "points off, on average",
    table: { sharedWith: out.querySelector("#monthTable") },
  });
}

// ---- small pieces ----------------------------------------------------------------------------
function tile(k, v, n) {
  return `<div class="tile"><div class="k">${k}</div><div class="v">${v}</div><div class="n">${n || ""}</div></div>`;
}

function modelRow(m, lead) {
  return `<tr${lead ? ' class="lead"' : ""}>
    <td>${esc(m.name)}${lead ? ' <span class="pill good">this site</span>' : ""}</td>
    <td class="num">${pct(m.acc)}</td>
    <td class="num">${brier(m.brier)}</td>
    <td class="num">${f2(m.logloss)}</td>
    <td class="num">${m.marginMAE == null ? "–" : f1(m.marginMAE)}</td>
    <td class="num">${m.marginBias == null ? "–" : sgn(m.marginBias)}</td></tr>`;
}

function sliceRow(s) {
  return `<tr><td>${esc(s.name)}</td><td class="num">${s.n.toLocaleString()}</td>
    <td class="num">${pct(s.acc)}</td><td class="num">${brier(s.brier)}</td>
    <td class="num">${f1(s.marginMAE)}</td><td class="num">${sgn(s.totalBias)}</td></tr>`;
}

function monthName(ym) {
  const [y, m] = ym.split("-").map(Number);
  return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1]} ${String(y).slice(2)}`;
}
