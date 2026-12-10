// The accuracy page. Every number here comes from walk-forward testing: at each cutoff date the
// whole season is rebuilt from games played strictly BEFORE that date, with no prior-season blend
// and no reliability estimates borrowed from the full year, and then the next slice of games is
// predicted. Nothing on this page was scored on data the model had already seen.
//
// This page exists to make the model falsifiable. If a number here is bad, it says so.

import { accuracy, calibration, endgame, index, fail } from "../data.js";
import { shell, pct, f1, f2, sgn, esc, lineChart, barRows, tableFold, el } from "../ui.js";

/** Brier scores read better without the leading zero: .198, not 0.198. */
function brier(v) { return Number.isFinite(v) ? v.toFixed(3).replace(/^0/, "") : "–"; }

shell({ page: "accuracy.html" });
const out = document.getElementById("out");

try {
  const [A, C, idx] = await Promise.all([accuracy(), calibration(), index()]);
  const E = await endgame().catch(() => null);
  render(A, C, idx, E);
} catch (e) {
  fail(out, e);
}

function render(A, C, idx, EG) {
  const E = A.models.engine, R = A.models.ratingOnly, H = A.models.homeAlways;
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
      ${A.highConfidence.upsets} of them, ${pct(A.highConfidence.rate)}. That is roughly what
      "80% sure" is supposed to mean, which is the point.</p>
    </section>

    <section class="card">
      <h2>Compared to the alternatives</h2>
      <p class="note">A simulation is only worth the CPU if it beats the cheap thing. Two cheap
      things: a plain rating difference pushed through a logistic curve (fitted at every cutoff on
      the games before it), and picking the home team every single time. Brier score, so shorter is
      better.</p>
      <div id="models"></div>
      <div class="tablewrap" style="margin-top:14px">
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
      <p class="note">What that costs: <b>overtime is understated</b>, so the overtime figure on a
      matchup page is roughly half of what it should be, and margins of exactly one or two points
      are slightly too common while three to five are too rare. What it does <i>not</i> cost is the
      win probability, because the misallocation is close to symmetric. Modelling the endgame is
      the single biggest improvement left in this thing, and until somebody does it this section
      stays here.</p>
    </section>

    <section class="card warnbox">
      <h2>What is still wrong with it</h2>
      <p class="note">Found by comparing 40,000 simulated games against the real league, not by
      hoping. These are live defects, not historical notes.</p>
      <ul class="note bullets">
        <li><b>Rebounds are mis-split.</b> The engine hands every missed shot to a rebounder, but
        real box scores lose 5&ndash;7% of misses to team rebounds and dead balls. Offensive rebounds
        come out ${sgn(C.check.orb.pctErr)}% and defensive rebounds ${sgn(C.check.dr.pctErr)}% off the
        real league. Scoring is corrected for this; the rebound columns themselves are not.</li>
        <li><b>Steals are over-differentiated.</b> Simulated teams spread
        ${f2(C.spread.st.sdSim)} steals per game around the mean when real teams spread
        ${f2(C.spread.st.sdReal)}. Steal-heavy teams look more distinctive in here than they are.</li>
        <li><b>Three-point and free-throw percentage are under-differentiated.</b> Simulated spread
        is ${pct(C.spread.p3.sdSim / C.spread.p3.sdReal - 1, 0)} and
        ${pct(C.spread.ft.sdSim / C.spread.ft.sdReal - 1, 0)} against real spread. The engine pulls
        shooters toward the league mean more than reality does. This is partly correct, since most
        measured shooting spread is luck, and partly an error.</li>
        <li><b>It produces too many blowouts.</b> Simulated margins spread wider than real ones:
        ${EG ? `${pct(EG.bands[3].sim, 1)} of simulated games end by eleven or more against
        ${pct(EG.bands[3].real, 1)} in reality` : "about four percentage points too many games end by eleven or more"}.
        A projected margin is reliable; the extreme tails around it are a little too fat.</li>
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
      <p class="note">Built ${esc(new Date(A.built).toISOString().slice(0, 10))} from
      <code>tools/backtest.mjs</code>. The raw output is
      <a href="data/accuracy.json">data/accuracy.json</a>. Rerun it yourself and the numbers
      should reproduce.</p>
    </section>
  `;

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
  });
  out.querySelector("#calTable").innerHTML = tableFold(
    A.calibration.map((b) => [`${b.lo}–${b.hi}%`, b.n.toLocaleString(), pct(b.said), pct(b.got), sgn((b.got - b.said) * 100)]),
    { head: ["Band", "Games", "Model said", "Actually won", "Miss (pts)"], caption: "Show the calibration numbers" },
  );

  // ---- the endgame -----------------------------------------------------------------------
  if (EG) {
    const host = out.querySelector("#eg");
    const show = EG.margins.filter((m) => m.margin <= 16);
    lineChart(host, [
      { label: "real", color: "var(--series-1)", points: show.map((m) => ({ x: m.margin, y: m.real * 100, m, which: "real" })) },
      { label: "simulated", color: "var(--series-2)", points: show.map((m) => ({ x: m.margin, y: m.sim * 100, m, which: "sim" })) },
    ], {
      width: 620, height: 270, xDomain: [1, 16], yDomain: [2.5, 6.5],
      xLabel: "final margin (points)", yLabel: "share of games (%)",
      fmtX: (v) => String(Math.round(v)), fmtY: (v) => v.toFixed(1),
      directLabel: false,
      aria: "Share of games ending at each final margin, real against simulated",
      tipOf: (p) => `<b>${p.m.margin} point${p.m.margin > 1 ? "s" : ""}</b><br>
        real ${pct(p.m.real, 2)}<br>simulated ${pct(p.m.sim, 2)}`,
    });
    host.insertAdjacentHTML("afterend", `
      <div class="legend">
        <span><i class="swatch" style="background:var(--series-1)"></i>real games (${EG.realGames.toLocaleString()})</span>
        <span><i class="swatch" style="background:var(--series-2)"></i>simulated (${EG.simGames.toLocaleString()}, same schedule)</span>
      </div>
      <p class="note">Watch the real line climb from one point to four and then fall away. The
      simulated line is almost flat through there. That bump is the endgame, and the engine does
      not have one.</p>`);
    out.querySelector("#egTable").innerHTML = tableFold(
      EG.bands.map((b) => [b.name, pct(b.real, 2), pct(b.sim, 2), sgn((b.sim - b.real) * 100, 2)])
        .concat([["simulated overtime rate", "–", pct(EG.simOvertimeRate, 2), "understated"]]),
      { head: ["Final margin", "Real", "Simulated", "Gap (pts)"], caption: "Show the margin bands" },
    );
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
  });

  // ---- month by month ----------------------------------------------------------------------
  // Two charts, not two scales on one chart. A single axis carrying a percentage and a points
  // figure means rescaling one of them, and a rescaled axis is a way of making any two lines look
  // however you want. Small multiples say the same thing without the trick.
  const ms = A.byMonth.filter((m) => m.n >= 30);
  const monthPlot = (host, pick, { title, yDomain, fmtY, unit }) => {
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
    });
  };
  monthPlot("#monthAcc", (m) => m.acc * 100, {
    title: "Picked the winner", yDomain: [55, 85], fmtY: (v) => `${v.toFixed(0)}%`, unit: "",
  });
  monthPlot("#monthMae", (m) => m.marginMAE, {
    title: "Margin error", yDomain: [7, 12], fmtY: (v) => v.toFixed(1), unit: "points off, on average",
  });
  out.querySelector("#monthTable").innerHTML = tableFold(
    A.byMonth.map((m) => [monthName(m.month), m.n.toLocaleString(), pct(m.acc), brier(m.brier), f1(m.marginMAE)]),
    { head: ["Month", "Games", "Winner", "Brier", "Margin MAE"], caption: "Show every month" },
  );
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
