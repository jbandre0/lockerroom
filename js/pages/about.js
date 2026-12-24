// The how-it-works page. Written so that someone who disagrees with the model has enough
// information to argue with it specifically, rather than vaguely. Every claim on this page either
// points at a file in the repository or at a number in data/.

import { calibration, accuracy, index, season, fail } from "../data.js";
import { shell, pct, f1, f2, sgn, esc, barRows } from "../ui.js";

shell({ page: "about.html" });
const out = document.getElementById("out");

try {
  const [C, A, idx] = await Promise.all([calibration(), accuracy(), index()]);
  const S = await season(String(C.season));
  render(C, A, idx, S);
} catch (e) {
  fail(out, e);
}

/**
 * What the season currently on the site borrows from a finished one. A split-half reliability
 * estimate needs a team to have played enough games to split in half, and a season in December
 * has not, so tools/aggregate.mjs carries the previous season's shares over. That is a borrowed
 * constant, not a measurement of the season being shown, and the numbers on this page describe
 * the calibration season rather than the live one. Both facts belong on the page.
 */
function liveBorrows(idx) {
  const cur = idx.seasons.find((s) => String(s.season) === String(idx.current));
  if (!cur || !cur.reliabilityFrom || String(cur.reliabilityFrom) === String(cur.season)) return "";
  return ` The shares above are ${esc(seasonLabel(idx, idx.current))}'s only by inheritance:
    that season is still being played, so it carries ${esc(seasonLabel(idx, cur.reliabilityFrom))}'s
    shares unchanged rather than measuring its own off a tenth of a season.`;
}

/** A season's display label ("2025-26") from its id, so a number can say which season it is. */
function seasonLabel(idx, season) {
  const s = idx.seasons.find((x) => String(x.season) === String(season));
  return s ? s.label : String(season);
}

function render(C, A, idx, S) {
  const rel = S.reliability;
  const relRows = [
    ["3-point percentage allowed", rel.p3.rel.def, "p3", "def"],
    ["Free-throw percentage allowed", rel.ft.rel.def, "ft", "def"],
    ["Opponent offensive-rebound rate", rel.orb.rel.def, "orb", "def"],
    ["3-point percentage taken", rel.p3.rel.off, "p3", "off"],
    ["Free-throw percentage", rel.ft.rel.off, "ft", "off"],
    ["Turnover rate", rel.tov.rel.off, "tov", "off"],
    ["2-point percentage", rel.p2.rel.off, "p2", "off"],
    ["Pace", rel.tempo.rel.off, "tempo", "off"],
    ["Offensive-rebound rate", rel.orb.rel.off, "orb", "off"],
    ["Points per possession", rel.ppp.rel.off, "ppp", "off"],
    ["Share of shots from three", rel.tpr.rel.off, "tpr", "off"],
  ].sort((a, b) => a[1] - b[1]);

  out.innerHTML = `
    <img class="lockup" src="assets/brand/lockup-512.png"
         alt="Locker Room: a basketball under a distribution curve">
    <h1 style="text-align:center">How it works</h1>
    <p class="sub">Locker Room takes public ESPN box scores, turns them into a per-team profile of
    how a team actually plays, and then plays the game out one possession at a time, forty thousand
    times. There is no machine learning in it, no neural net, and no hand-tuned "power rating" that
    somebody felt was about right. Every number is derived, and the derivation is in this
    repository.</p>

    <section class="card">
      <h2>The short version</h2>
      <ol class="note bullets">
        <li><b>Pull the games.</b> Every Division I box score ESPN has for the season, through its
        public scoreboard and summary endpoints. ${S.games.toLocaleString()} games and
        ${S.teams.length} teams for ${esc(seasonLabel(idx, S.season))}, the season the engine is
        calibrated on. The live season's own counts are on the home page.</li>
        <li><b>Adjust for opponent.</b> Raw stats are mostly schedule. Every rate is decomposed into
        a league average, an offensive effect per team, a defensive effect per team, and a venue
        effect, by alternating weighted least squares until it stops moving.</li>
        <li><b>Shrink each rate by how much of it is real.</b> Measured per stat from the data
        itself using split-half reliability, not guessed.${liveBorrows(idx)}</li>
        <li><b>Rate the teams.</b> A ridge-regularised margin model solved by conjugate gradient,
        with home-court advantage fitted jointly rather than assumed.</li>
        <li><b>Translate the profile into engine inputs</b> and calibrate those inputs until the
        simulated league reproduces the real league to within a tenth of a percent.</li>
        <li><b>Simulate.</b> Possession by possession, in a Web Worker so the page stays alive.</li>
      </ol>
    </section>

    <section class="card">
      <h2>Why raw stats are a trap</h2>
      <p class="note">A team that shoots 54% might have great shooters or a soft schedule, and the
      box score cannot tell you which. So every rate is fitted as</p>
      <p class="formula"><code>observed = league average + offence(team) + defence(opponent) + venue × home</code></p>
      <p class="note">solved by alternating weighted least squares, weighting each game by its
      possession count, until the effects stop moving. The same machinery produces home-court
      advantage, and that detail matters more than it sounds. The raw home scoring margin in
      ${esc(seasonLabel(idx, C.season))} was about 5.7 points, which is wrong, because strong teams
      host weak opponents more often than the reverse. Fitting the home effect <i>jointly with the
      ratings</i> so that schedule is held constant gives
      <b>${f1(C.hfa)} points for ${esc(seasonLabel(idx, C.season))}</b>, which is what college
      basketball actually is.</p>
      <p class="note">That figure is the one the engine is calibrated on, and it comes from a
      <b>completed</b> season. A season still being played cannot produce its own: home court and
      schedule are not separable until there is enough conference play to link the teams together,
      and the December fit for ${esc(seasonLabel(idx, idx.current))} came out around 6 points, which
      is schedule. So until a team has twenty games the model carries the last completed season's
      figure over unchanged rather than blending toward it, and the home page says which it is
      showing. An estimate this site cannot yet make is better refused than diluted.</p>
    </section>

    <section class="card">
      <h2>How much of a stat is real</h2>
      <p class="note">Shrinking a noisy estimate toward the league average is standard. The usual
      way to do it is to pick a shrinkage constant that feels sensible, which is a polite way of
      saying make it up. Instead, each stat is split in half by game: odd games against even games,
      opponent-adjusted separately. If a stat is a real skill, a team's two halves agree. If it is
      luck, they do not.</p>
      <p class="formula"><code>signal = cov(half A, half B)</code> &nbsp;·&nbsp;
      <code>noise = (var(half) − signal) × weight</code> &nbsp;·&nbsp;
      <code>keep<sub>team</sub> = possessions / (possessions + noise/signal)</code></p>
      <p class="note">That is James-Stein shrinkage with the constant measured rather than chosen,
      and the results are a sanity check on the whole method, because they land where basketball
      analytics already knows they should.</p>
      <div id="rel"></div>
      <p class="note">Read the bottom of that chart. <b>Free-throw percentage allowed is
      ${pct(rel.ft.rel.def, 0)} signal</b>, which is to say almost none: you cannot defend a free
      throw, and a team whose opponents shot badly from the line was lucky, not good. <b>Three-point
      percentage allowed is ${pct(rel.p3.rel.def, 0)}</b>, the single most abused stat in bracket
      analysis. Meanwhile <b>how often a team shoots threes is ${pct(rel.tpr.rel.off, 0)} signal</b>,
      because that is a decision, not an outcome. Nobody told the model this. It measured it.</p>
      <div id="relTable"></div>
    </section>

    <section class="card">
      <h2>The engine</h2>
      <p class="note">The simulation core is carried over unchanged from Hardwood, a possession
      engine that was tuned by hand over a long time and whose internal probability tables are not
      something to casually re-derive. It runs a game clock, tracks shot clock and fouls and
      bonus, handles and-ones and one-and-ones, rebounds every miss, and plays overtime until
      somebody wins. Locker Room pins that core and makes exactly <b>five</b> additions. The first
      two are there because the core was built to simulate hypothetical teams rather than real
      ones; the last three were added after measuring what it gets wrong, and each one has a tool
      in this repository that measures it.</p>
      <ol class="note bullets">
        <li><b>Pace.</b> The core engine's possession count is effectively fixed near
        70 regardless of input, because its clock constants are hard-coded. Real teams run
        anywhere from about 60 to 76 possessions. So the engine's time-per-event table is scaled by
        <code>reference pace ÷ matchup pace</code>, which makes realised possessions land on the
        requested number within a tenth. Fast teams now actually play fast.</li>
        <li><b>Shot selection.</b> The core takes a league-constant share of its shots from three,
        so every team in it shot about ${pct(C.league.tpr, 0)} of its attempts from deep. Real teams
        range from roughly 25% to 52%. That column is now per-team, and mapped onto the engine's
        internal scale by fitting a straight line through five measured probes
        (<code>r.m.s. error ${f1(C.z3.rms)}</code> on a scale of thousands).</li>
        <li><b>The end of a close game.</b> The core runs the clock at 0:12 the way it runs it at
        12:00. Real basketball does not: a trailing team fouls on purpose, a leading team milks the
        shot clock, and a team down three shoots threes. Those three rules are now in the loop,
        built out of pieces the core already has. A deliberate foul is the core's own two-shot free
        throw outcome at the core's own free-throw probability, on a five-second clock instead of
        thirteen. It closes about a third of the gap in the shape of the margin distribution, and
        <a href="accuracy.html#endgame">the accuracy page</a> says plainly how much is left.</li>
        <li><b>Playing to the score.</b> Teams twenty points apart stop behaving like the teams
        they were at 0-0: the bench comes in and the two units on the floor become more alike.
        Each possession, both sides are pulled toward the midpoint of the pair by an amount that
        grows with the margin. This one is deliberately mild, and the reason is on the accuracy
        page: a setting strong enough to fix the blowout rate makes the predictions worse, so it
        is not used.</li>
        <li><b>Team rebounds.</b> The core credits a rebounder for every miss. A real box score
        does not, because a ball off the shooter and out of bounds, a buzzer, and every free throw
        that is not the last of its trip all end in a team rebound credited to nobody. Measured on
        2025-26, real box scores credit 1.077 rebounds per field-goal miss and the core credited
        1.162, all of the excess on the defensive glass. That share is now reported as team
        rebounds, which puts defensive rebounds and the offensive rebound rate both on the real
        numbers. It is a counting convention, not a probability: no possession changed.</li>
      </ol>
      <p class="note">All five extensions live in <code>js/engine-lr.js</code> so the pinned core in
      <code>js/engine.js</code> stays byte-comparable, and there is a test that fails if the core's
      output drifts. Every one of them can be switched off, and
      <code>tests/engine-lr.test.mjs</code> runs each matchup twice to assert both what the core
      does without it and what it changes. Being able to say exactly what was changed is the whole
      reason it was done this way.</p>
    </section>

    <section class="card">
      <h2>Calibration, and one thing that went badly wrong</h2>
      <p class="note">Nine engine inputs are solved by a damped fixed-point loop until the simulated
      league matches the real league. The first attempt diverged spectacularly, with simulated
      scoring swinging from 59 to 82 points a game while steals and turnovers collapsed to nothing.
      The cause was embarrassing and worth writing down: the inputs had been <i>assumed</i> to
      control the outputs that share their names.</p>
      <p class="note">They do not. A sensitivity matrix was measured
      (<code>tools/jacobian.mjs</code>) and it turns out effective field-goal percentage, offensive
      rebound rate, and points per possession are <b>emergent</b> in this engine. Pushing on them
      directly does almost nothing, because they are consequences of shot mix, shooting rates and
      rebounding, not knobs. Calibration now only turns the knobs the matrix says are actually
      diagonal, and lets the rest fall out.</p>
      <div id="knobs"></div>
      <p class="note">The nine tuned inputs land within 0.1% of the real league. The untuned
      consequences come out at ${sgn(C.check.pts.pctErr, 2)}% on points,
      ${sgn(C.check.ppp.pctErr, 2)}% on points per possession and
      ${sgn(C.check.efg.pctErr, 2)}% on effective field-goal percentage, which is as close to free
      as this gets. The two that are still wrong are on the
      <a href="accuracy.html">accuracy page</a>, where they belong.</p>
    </section>

    <section class="card">
      <h2>What one simulation actually does</h2>
      <p class="note">A possession picks a shot type from the offence's shot mix, resolves a turnover
      or steal first, then a foul, then the attempt, then the rebound, then runs the clock forward
      by a sampled amount. The matchup's rates are not either team's rates: each stat is blended
      from one team's offence and the other's defence relative to league average, so a great offence
      against a great defence produces something in between instead of whichever number was listed
      first.</p>
      <p class="note">The site runs 40,000 of those games and keeps the whole distribution, not
      just the average. That is the actual product. A projected margin is one number and a rating
      model will give you one about as well. What a rating model cannot give you is how often this
      specific game goes to overtime, how the win probability moves if the underdog hits
      14 threes, or what the spread of final margins looks like when one team is volatile and the
      other is metronomic. The standard error on a win probability from 40,000 games is about
      0.25 percentage points, so the number is stable enough to quote.</p>
    </section>

    <section class="card">
      <h2>How the tournament field is picked</h2>
      <p class="note">The bracket page does not take the best 76 teams. That is not what a
      tournament is. Every Division I conference sends its conference tournament champion whatever
      its record, which is 32 of the places, and most of those teams would never be picked on
      merit. A field chosen purely on rating has eleven teams from one league in it and no 16 seeds
      worth the name, and it answers a question nobody is asking.</p>
      <p class="note">So the page gives each conference an automatic bid, fills the rest from the
      best teams left over, orders the whole field on a seed list, and snakes it into four regions
      with a pass that keeps a conference's first three teams apart. The play-in round is built the
      way the real one is: the weakest automatic qualifiers play each other at the bottom of the
      bracket, the last at-large teams in play each other much further up, and the two halves never
      meet. On this season's numbers that puts four 15 seeds and eight 16 seeds into the automatic
      half, which is the structure the NCAA published.</p>
      <p class="note">The default is the <b>76-team format</b> the men's and women's committees
      adopted on 7 May 2026, in force from this season: 32 automatic bids, 44 at-large, 52 teams
      straight into the round of 64, and 24 in a 12-game Opening Round at Dayton and Wichita. The
      68-team format that ran from 2011 to 2026 is in the dropdown.</p>
      <p class="note warnbox">The one thing this cannot know is who actually wins a conference
      tournament in March, which is a different question from who is best. Each automatic bid
      defaults to its conference's highest-rated team, and across 32 conferences that default will
      be wrong more often than it is right. Every bid is a dropdown, and changing one re-seeds the
      whole field around it.</p>
    </section>

    <section class="card">
      <h2>Honest limits</h2>
      <ul class="note bullets">
        <li>It is a <b>season-to-date box-score model</b>. No lineups, no injuries, no rest, no
        travel, no coaching. A team missing its leading scorer is rated as if he plays.</li>
        <li>It does not know about rivalry, revenge, a 9 p.m. tip in a half-empty gym, or a team
        that has quit on its season.</li>
        <li>Early in a year the ratings are blended toward the previous season and they move a lot.
        The live ${esc(idx.current)} numbers should be treated as provisional until teams have
        played twenty-odd games.</li>
        <li>Tested accuracy is ${pct(A.models.engine.acc)} on
        ${A.n.toLocaleString()} out-of-sample games. On games it calls close it is
        ${pct(A.slices.find((s) => /close/i.test(s.name))?.acc ?? NaN)}, barely better than a coin
        flip, because those games are close. Anyone promising much more than this is selling
        something.</li>
      </ul>
    </section>

    <section class="card">
      <h2>Data, and being a good guest</h2>
      <p class="note">All of it comes from ESPN's public endpoints, fetched once into
      <code>data/raw/</code> and never hit live from your browser, so loading this site makes no
      request to ESPN at all. Logos are downloaded and shrunk locally rather than hotlinked, which
      means visiting this page does not leak your IP address to a third party. Team names, marks and
      colours belong to their schools and are used only to identify teams.</p>
      <p class="note">The fetchers back off and retry rather than hammering, and run incrementally
      so a rebuild re-fetches only what is new. The pipeline is
      <code>tools/fetch_season.mjs</code> &rarr; <code>tools/fetch_boxscores.mjs</code> &rarr;
      <code>tools/aggregate.mjs</code> &rarr; <code>tools/calibrate.mjs</code> &rarr;
      <code>tools/backtest.mjs</code> &rarr; <code>tools/build_site_data.mjs</code>.</p>
    </section>
  `;

  barRows(out.querySelector("#rel"), relRows.map(([label, v, k, side]) => ({
    label, value: v, k, side,
  })), {
    width: 620, labelW: 230, max: 1, rowH: 25,
    colorOf: (d) => (d.value < 0.35 ? "var(--series-2)" : d.value < 0.6 ? "var(--series-4)" : "var(--series-3)"),
    fmt: (v) => pct(v, 0),
    aria: "Share of each statistic that is real repeatable skill rather than luck",
    table: {
      into: out.querySelector("#relTable"),
      rows: relRows.map(([label, v]) => [label, pct(v, 1)]),
      head: ["Statistic", "Share that is real skill"],
      caption: "Show every reliability number",
    },
  });
  out.querySelector("#rel").insertAdjacentHTML("afterend", `
    <div class="legend">
      <span><i class="swatch" style="background:var(--series-2)"></i>mostly luck (under 35%)</span>
      <span><i class="swatch" style="background:var(--series-4)"></i>mixed</span>
      <span><i class="swatch" style="background:var(--series-3)"></i>mostly skill (over 60%)</span>
    </div>`);

  const NICE = {
    tempo: "possessions per game", p2: "2-point %", p3: "3-point %", ft: "free-throw %",
    to: "turnovers", st: "steals", ftr: "free-throw rate", tpr: "3-point attempt share",
    or: "offensive rebounds",
  };
  const tuned = Object.entries(C.check).filter(([, v]) => v.tuned);
  const untuned = Object.entries(C.check).filter(([, v]) => !v.tuned);
  out.querySelector("#knobs").innerHTML = `
    <div class="tablewrap">
      <table><thead><tr><th>Engine input</th><th class="num">Real league</th><th class="num">Simulated</th><th class="num">Error</th><th>Tuned?</th></tr></thead>
      <tbody>
        ${tuned.map(([k, v]) => knobRow(k, v, NICE, true)).join("")}
        ${untuned.map(([k, v]) => knobRow(k, v, NICE, false)).join("")}
      </tbody></table>
    </div>`;
}

function knobRow(k, v, NICE, tuned) {
  const big = Math.abs(v.pctErr) > 2;
  return `<tr><td>${esc(NICE[k] || k)}</td>
    <td class="num">${fmtStat(k, v.real)}</td>
    <td class="num">${fmtStat(k, v.sim)}</td>
    <td class="num"><span class="pill ${big ? "bad" : "good"}">${sgn(v.pctErr, 2)}%</span></td>
    <td class="${tuned ? "" : "dim"}">${tuned ? "yes" : "emergent"}</td></tr>`;
}

function fmtStat(k, v) {
  if (k === "tpr" || k === "ftr" || k === "orb") return pct(v, 1);
  if (k === "ppp") return f2(v);
  return f1(v);
}
