// The bracket page. Pick a field the way a selection committee does, then find out what happens
// to it.
//
// Who is in the field and where they are seeded is in js/bracket-field.js, including why the
// automatic bids matter and what changed for 2027. The heavy lifting is in js/bracket-worker.js,
// including why the simulations are allocated rather than spread evenly. This file is the editor
// and the read-out.

import { bootstrap, fail } from "../data.js";
import { rowsFor } from "../model.js";
import { ROUND_NAMES } from "../bracket-worker.js";
import { FORMATS, buildField, confOf, slotsOf, fieldProblems } from "../bracket-field.js";
import { shell, pct, f1, f2, esc, el, teamChip, distChart, barRows, tableFold, distTable, sortable } from "../ui.js";

shell({ page: "bracket.html" });
const out = document.getElementById("out");

// Budgets are in simulated games. A browser gets through roughly ten thousand a second, so these
// land near the times on the labels; a fast machine beats them. A 76-team field has a third more
// reachable matchups than a 68-team one, so the same budget buys slightly fewer sims per matchup.
const PRECISION = {
  quick: { label: "Quick (about 10 seconds)", budget: 110000, minSims: 40, maxSims: 1200, tournaments: 20000 },
  standard: { label: "Standard (about 30 seconds)", budget: 310000, minSims: 90, maxSims: 3000, tournaments: 40000 },
  deep: { label: "Deep (a minute or two)", budget: 900000, minSims: 200, maxSims: 8000, tournaments: 80000 },
};

let S, cal, rows, byRating, bySlug;
let formatKey = "f76", champions = {}, built = null, field = null;
let worker = null, running = false;

try {
  const boot = await bootstrap();
  S = boot.S; cal = boot.cal;
  const rowMap = rowsFor(S.teams, cal, { hfa: S.hfa });
  rows = {};
  for (const t of S.teams) rows[t.slug] = rowMap.get(t.id);
  byRating = S.teams.slice().sort((a, b) => b.rating - a.rating);
  bySlug = new Map(S.teams.map((t) => [t.slug, t]));
  rebuild();
  layout();
} catch (e) {
  fail(out, e);
}

// ---- the field -------------------------------------------------------------------------------
/** Re-pick the whole field from the current format and the current set of conference champions. */
function rebuild() {
  built = buildField(byRating, { format: formatKey, overrides: champions });
  field = built.regions;
}

function nameOf(slug) { return bySlug.get(slug)?.name || ""; }
function shortOf(slug) { return bySlug.get(slug)?.short || bySlug.get(slug)?.name || slug; }

/** Conferences, best first, each with its teams best first. Drives the champion pickers. */
function conferences() {
  const m = new Map();
  for (const t of byRating) {
    const c = confOf(t);
    if (!m.has(c)) m.set(c, []);
    m.get(c).push(t);
  }
  return [...m].sort((a, b) => b[1][0].rating - a[1][0].rating);
}

// ---- layout ----------------------------------------------------------------------------------
function layout() {
  out.innerHTML = `
    <div class="filters">
      <label>Format
        <select id="fmt">${Object.values(FORMATS).map((f) =>
          `<option value="${f.key}"${f.key === formatKey ? " selected" : ""}>${esc(f.label)}</option>`).join("")}</select>
      </label>
      <label>Precision
        <select id="prec">${Object.entries(PRECISION).map(([k, v]) =>
          `<option value="${k}"${k === "standard" ? " selected" : ""}>${esc(v.label)}</option>`).join("")}</select>
      </label>
      <button class="primary" id="run">Run the tournament</button>
      <button id="auto">Re-pick the field</button>
      <span class="note" id="fieldNote"></span>
    </div>
    <div id="prog"></div>
    <details class="card" id="selection">
      <summary><b>How this field was picked</b> <span class="dim" id="selSum"></span></summary>
      <div id="selBody"></div>
    </details>
    <details class="card" id="editor" open>
      <summary><b>The bracket</b> <span class="dim" id="editSum"></span></summary>
      <p class="note" id="editNote"></p>
      <div id="grid" class="bracket-grid"></div>
    </details>
    <div id="results"></div>`;

  const dl = document.createElement("datalist");
  dl.id = "all-teams";
  dl.innerHTML = byRating.map((t) => `<option value="${esc(t.name)}"></option>`).join("");
  out.append(dl);

  drawSelection();
  drawGrid();
  out.querySelector("#run").onclick = go;
  out.querySelector("#auto").onclick = () => { rebuild(); drawSelection(); drawGrid(); noteField(); };
  out.querySelector("#fmt").onchange = (e) => {
    formatKey = e.target.value;
    rebuild();
    layout();
  };
  noteField();
}

/** The selection: who got an automatic bid, who got in on merit, and who just missed. */
function drawSelection() {
  const F = FORMATS[formatKey];
  const games = F.size - 64;
  const confs = conferences();
  const inPlayIn = new Set(built.playIn.flat().map((t) => t.slug));
  const bidRank = new Map(built.seedList.map((t, i) => [t.slug, i + 1]));

  out.querySelector("#selSum").textContent =
    `\u2014 ${built.bids.length} automatic bids, ${built.atLarge.length} at-large, `
    + `${games} ${F.playInName} games`;

  out.querySelector("#selBody").innerHTML = `
    <p class="note">${esc(F.note)} ${esc(F.playInName === "Opening Round"
      ? "The twelve weakest conference champions play six of those games for the 15 and 16 lines, "
        + "and the twelve last at-large teams play the other six."
      : "The last two automatic bids play two of those games for the 16 line, and the last four "
        + "at-large teams play the other two.")}</p>
    <p class="note warnbox">An automatic bid belongs to whoever wins a conference tournament in
    March, which is a different question from who is best. Each bid below defaults to its
    conference's highest-rated team, which is the single most likely winner and will be wrong in
    most conferences. Change any of them and the whole field is re-seeded around your pick.</p>
    <div class="confgrid">${confs.map(([conf, list]) => {
      const champ = built.bids.find((t) => confOf(t) === conf);
      return `<label class="confpick"><span class="cname">${esc(list[0].confShort || conf)}</span>
        <select data-conf="${esc(conf)}">${list.map((t) =>
          `<option value="${esc(t.slug)}"${t.slug === champ?.slug ? " selected" : ""}>${esc(t.short || t.name)}</option>`).join("")}</select>
        <span class="dim seedline">${champ ? `#${bidRank.get(champ.slug)}${inPlayIn.has(champ.slug) ? " \u00b7 play-in" : ""}` : ""}</span>
      </label>`;
    }).join("")}</div>
    <div class="bubble">
      <div><h4>Last ${built.lastIn.length} in</h4><ol class="tight">${built.lastIn.map((t) =>
        `<li>${esc(t.name)} <span class="dim">${esc(t.confShort || "")} &middot; #${bidRank.get(t.slug)}</span></li>`).join("")}</ol></div>
      <div><h4>First ${built.firstOut.length} out</h4><ol class="tight">${built.firstOut.map((t) =>
        `<li>${esc(t.name)} <span class="dim">${esc(t.confShort || "")}</span></li>`).join("")}</ol></div>
    </div>`;

  for (const sel of out.querySelectorAll("#selBody select[data-conf]")) {
    sel.addEventListener("change", () => {
      champions[sel.dataset.conf] = sel.value;
      rebuild();
      drawSelection();
      drawGrid();
      noteField();
    });
  }
}

function drawGrid() {
  const F = FORMATS[formatKey];
  const games = F.size - 64;
  out.querySelector("#editSum").textContent =
    `\u2014 ${F.size} teams. Edit any slot.`;
  out.querySelector("#editNote").textContent =
    `Each region runs 1 through 16. A line with two names is ${/^[AEIOU]/.test(F.playInName) ? "an" : "a"} `
    + `${F.playInName} pair, and there are ${games} of them across the four regions. Type any team `
    + `into any slot, including one the selection left out.`;

  const grid = out.querySelector("#grid");
  grid.innerHTML = field.map((region, r) => `
    <div class="region">
      <h3>${esc(region.name)}</h3>
      ${region.seeds.map((line, i) => `
        <div class="slot${line.teams.length > 1 ? " playin" : ""}">
          <span class="seedno">${line.seed}</span>
          <div class="slotins">
            ${line.teams.map((slug, j) => `<input list="all-teams" data-r="${r}" data-i="${i}" data-j="${j}"
               value="${esc(nameOf(slug))}"
               aria-label="${esc(region.name)} ${line.seed} seed${line.teams.length > 1 ? `, play-in team ${j + 1}` : ""}">`).join("")}
          </div>
        </div>`).join("")}
    </div>`).join("");

  const byName = new Map(byRating.map((t) => [t.name.toLowerCase(), t]));
  for (const inp of grid.querySelectorAll("input")) {
    inp.addEventListener("change", () => {
      const q = inp.value.trim().toLowerCase();
      const t = byName.get(q)
        || byRating.find((x) => x.name.toLowerCase().startsWith(q))
        || byRating.find((x) => (x.short || "").toLowerCase() === q)
        || byRating.find((x) => x.name.toLowerCase().includes(q));
      const { r, i, j } = inp.dataset;
      if (t) { inp.value = t.name; field[+r].seeds[+i].teams[+j] = t.slug; }
      else { field[+r].seeds[+i].teams[+j] = null; }
      noteField();
    });
  }
}

function noteField() {
  const F = FORMATS[formatKey];
  const { missing, total, dupes } = fieldProblems(field);
  const note = out.querySelector("#fieldNote");
  const run = out.querySelector("#run");
  const names = dupes.map(shortOf);
  if (missing || names.length) {
    note.innerHTML = `<span class="pill bad">${missing ? `${missing} slot${missing > 1 ? "s" : ""} empty` : ""}${missing && names.length ? " &middot; " : ""}${names.length ? `${esc(names.slice(0, 3).join(", "))} twice` : ""}</span>`;
    run.disabled = true;
  } else {
    note.innerHTML = `<span class="dim">${total} teams, no duplicates</span>`;
    run.disabled = false;
  }
}

// ---- running ---------------------------------------------------------------------------------
function go() {
  if (running) return;
  running = true;
  const prec = PRECISION[out.querySelector("#prec").value];
  const prog = out.querySelector("#prog");
  prog.innerHTML = `<div class="card"><div class="row"><span class="spinner"></span>
    <span id="progMsg">Simulating every matchup the bracket could produce&hellip;</span></div>
    <div class="bar-track"><div class="bar-fill" id="progBar" style="width:2%"></div></div>
    <p class="note" id="progNote"></p></div>`;
  out.querySelector("#run").disabled = true;
  out.querySelector("#editor").open = false;

  const ratings = {};
  for (const t of S.teams) ratings[t.slug] = t.rating;

  worker?.terminate();
  worker = new Worker(new URL("../bracket-worker.js", import.meta.url), { type: "module" });
  worker.onmessage = (e) => {
    const { progress, result, error } = e.data || {};
    if (progress != null) {
      out.querySelector("#progBar").style.width = `${Math.max(2, progress * 100).toFixed(1)}%`;
      out.querySelector("#progNote").textContent = `${pct(progress, 0)} of the matchups measured`;
      return;
    }
    running = false;
    out.querySelector("#run").disabled = false;
    if (error) { prog.innerHTML = `<div class="card note warnbox">The bracket run failed: ${esc(error)}</div>`; return; }
    prog.innerHTML = "";
    show(result, prec);
  };
  worker.onerror = (err) => {
    running = false;
    out.querySelector("#run").disabled = false;
    prog.innerHTML = `<div class="card note warnbox">The bracket run failed: ${esc(err.message || "worker error")}</div>`;
  };
  worker.postMessage({
    rows, ratings, slots: slotsOf(field),
    budget: prec.budget, minSims: prec.minSims, maxSims: prec.maxSims,
    tournaments: prec.tournaments, seed: 12,
    logisticScale: 5.1,
  });
}

// ---- the read-out ----------------------------------------------------------------------------
function show(R, prec) {
  const T = (slug) => S.bySlug.get(slug) || { slug, name: slug, short: slug };
  const keys = Object.keys(R.reach).sort((a, b) => R.reach[b][7] - R.reach[a][7]);
  const fav = keys[0];
  const seedOf = R.mc.seedOf, regionOf = R.mc.regionOf;

  // the biggest gap between a team's odds and what its seed line usually gets
  const lineAvg = {};
  for (const k of keys) {
    const s = seedOf[k];
    lineAvg[s] = lineAvg[s] || { n: 0, sum: 0 };
    lineAvg[s].n++; lineAvg[s].sum += R.reach[k][5];
  }
  const value = keys
    .filter((k) => seedOf[k] >= 5)
    .map((k) => ({ k, edge: R.reach[k][5] - lineAvg[seedOf[k]].sum / lineAvg[seedOf[k]].n }))
    .sort((a, b) => b.edge - a.edge)[0];

  const res = out.querySelector("#results");
  res.innerHTML = `
    <div class="tiles">
      ${tile("Favourite", esc(T(fav).short), `${pct(R.reach[fav][7])} to win it &middot; ${seedOf[fav]} seed`)}
      ${tile("A 1 seed wins it", pct(R.mc.topSeedChamp), "all four combined")}
      ${tile("Chalk Final Four", pct(R.mc.chalkF4, 2), "all four 1 seeds survive")}
      ${tile("Upsets to expect", f1(R.mc.upsetsMean), `games the better seed loses, of ${R.mc.seedable}`)}
    </div>

    <section class="card">
      <h2>Everyone's odds</h2>
      <p class="note">Exact, not sampled. Once every possible matchup has a simulated win
      probability, the bracket can be solved outright: there is no tournament-level Monte Carlo
      noise in this table. Click a column to sort.</p>
      <div class="tablewrap">
        <table id="oddsTable"><thead><tr>
          <th class="l">Team</th><th class="num">Seed</th><th class="l">Region</th>
          <th class="num">Rating</th>
          ${[2, 3, 4, 5, 6, 7].map((r) => `<th class="num">${esc(shortRound(r))}</th>`).join("")}
        </tr></thead><tbody>
          ${keys.map((k) => {
            const t = T(k), r = R.reach[k];
            return `<tr>
              <td class="l">${teamChip(t)}</td>
              <td class="num">${seedOf[k]}${r[0] > 0 ? `<span class="dim" title="plays in the ${esc(FORMATS[formatKey].playInName)}">*</span>` : ""}</td>
              <td class="l">${esc(regionOf[k] || "")}</td>
              <td class="num">${f1(t.rating)}</td>
              ${[2, 3, 4, 5, 6, 7].map((rr) => `<td class="num" data-sort="${r[rr]}">${oddsCell(r[rr])}</td>`).join("")}
            </tr>`;
          }).join("")}
        </tbody></table>
      </div>
      <p class="note">* enters through a ${esc(FORMATS[formatKey].playInName)} game, so its odds already include
      having to win that first.</p>
    </section>

    <section class="card">
      <h2>What the seed lines are worth</h2>
      <p class="note">Combined odds for each seed line, which is a different question from any one
      team's odds. This is the chart to look at before you decide a 12 seed is "due".</p>
      <div id="seedChart"></div>
      <div id="seedTable"></div>
    </section>

    <section class="card">
      <h2>How chalky is your bracket going to be?</h2>
      <p class="note">${R.mc.T.toLocaleString()} whole tournaments, counting every one of the
      ${R.mc.seedable} seeded games in which the better seed lost. A perfect-chalk bracket is zero. Nobody gets zero.</p>
      <div id="upsetChart"></div>
      <div id="upsetTable" style="margin-top:10px"></div>
      <p class="note">The single most likely Final Four is
      <b>${R.mc.mostLikelyF4.teams.map((k) => esc(T(k).short)).join(", ")}</b>, and it comes up
      ${pct(R.mc.mostLikelyF4.p, 2)} of the time. That is the most likely one out of
      ${R.mc.distinctF4.toLocaleString()} different Final Fours that actually occurred in this run.
      Keep that in mind the next time somebody tells you their bracket is locked in.</p>
    </section>

    <section class="card">
      <h2>First round, game by game</h2>
      <p class="note">Every opening-round matchup with the simulated win probability, and how many
      simulations that number is built from. These get the most simulations because they are the
      only games certain to be played.</p>
      <div id="r1"></div>
    </section>

    <section class="card">
      <h2>Underpriced by its seed</h2>
      <p class="note">${value ? `<b>${esc(T(value.k).short)}</b>, a ${seedOf[value.k]} seed, reaches the
        Final Four ${pct(R.reach[value.k][5])} of the time, against
        ${pct(lineAvg[seedOf[value.k]].sum / lineAvg[seedOf[value.k]].n)} for the rest of its seed line.
        That is the biggest gap in the field between a team's actual chances and what sitting on
        that line would suggest.` : "No seed line beyond the top four had a standout."}</p>
      <p class="note">This is only interesting because the seeding here is by rating. In a real
      bracket the committee seeds by résumé, which is a different thing, and the gaps get much
      bigger. Reseed the field above to the real bracket and this section starts earning its keep.</p>
    </section>

    <section class="card">
      <h2>How this run was made</h2>
      <ul class="note bullets">
        <li><b>${R.matchups.toLocaleString()} matchups</b> were possible in this bracket.
        <b>${R.measured.toLocaleString()}</b> of them were simulated, with
        <b>${R.simulated.toLocaleString()} games</b> spread across them in proportion to how likely
        each matchup was to actually happen, so the games that matter are measured most precisely.</li>
        <li>The other ${R.fallback.toLocaleString()} matchups are pairings so unlikely to occur
        that simulating them would be wasted work: a 15 seed meeting a 14 seed in the final is a
        real bracket path and it is also not going to happen. Those fall back to a rating curve,
        and together they account for <b>${(R.fallbackWeight * 100).toPrecision(2)}%</b> of the
        probability at a typical round. If that number were large this would be a cheat. It is not.</li>
        <li>Every one of those games is the same possession-level simulation the
        <a href="matchup.html">matchup page</a> runs, on a neutral floor, with no home edge for
        anybody.</li>
        <li>The round-by-round table is solved exactly from those matchups. The field-level numbers
        come from ${R.mc.T.toLocaleString()} whole tournaments, which is also a check on the exact
        solution: if the two disagreed by more than sampling error, one of them is wrong.</li>
        <li>Finished in ${f1(R.ms / 1000)} seconds at <b>${esc(prec.label.split(" (")[0].toLowerCase())}</b> precision.</li>
        <li>None of this knows who is injured. See the <a href="accuracy.html">accuracy page</a>
        for everything else it does not know.</li>
      </ul>
    </section>`;

  sortable(res.querySelector("#oddsTable"));

  // ---- seed lines --------------------------------------------------------------------------
  const lines = [];
  for (let s = 1; s <= 16; s++) {
    const ks = keys.filter((k) => seedOf[k] === s);
    if (!ks.length) continue;
    lines.push({
      label: `${s} seed${ks.length !== 4 ? ` (${ks.length})` : ""}`,
      value: ks.reduce((a, k) => a + R.reach[k][7], 0),
      f4: ks.reduce((a, k) => a + R.reach[k][5], 0),
      s16: ks.reduce((a, k) => a + R.reach[k][3], 0),
      seed: s,
    });
  }
  barRows(res.querySelector("#seedChart"), lines, {
    width: 600, labelW: 110, rowH: 24,
    colorOf: (d) => (d.seed <= 4 ? "var(--series-1)" : d.seed <= 8 ? "var(--series-3)" : "var(--series-4)"),
    fmt: (v) => pct(v, 1),
    aria: "Combined odds of winning the tournament by seed line",
  });
  res.querySelector("#seedChart").insertAdjacentHTML("afterend",
    `<div class="legend"><span>Bars are the combined chance that <b>some</b> team on that seed line wins the whole thing.</span></div>`);
  res.querySelector("#seedTable").innerHTML = tableFold(
    lines.map((d) => [d.label, pct(d.s16, 1), pct(d.f4, 1), pct(d.value, 1)]),
    { head: ["Seed line", "Sweet 16", "Final Four", "Champion"], caption: "Show the seed-line numbers" },
  );

  // ---- upset distribution ------------------------------------------------------------------
  const hist = R.mc.upsetsHist;
  let lo = 0; while (lo < hist.length - 1 && hist[lo] === 0) lo++;
  let hi = hist.length - 1; while (hi > lo && hist[hi] === 0) hi--;
  distChart(res.querySelector("#upsetChart"), { lo, counts: hist.slice(lo, hi + 1) }, {
    width: 620, height: 200, color: "var(--series-2)",
    xLabel: `games the better seed lost, of ${R.mc.seedable}`, label: "brackets",
    markers: [{ at: Math.round(R.mc.upsetsMean), label: "average", color: "var(--text-2)" }],
    aria: "Distribution of the number of upsets per simulated tournament",
  });
  // The table behind the figure, per the house rules in js/ui.js.
  res.querySelector("#upsetTable").innerHTML = distTable({ lo, counts: hist.slice(lo, hi + 1) }, {
    label: "brackets", caption: "Show every upset count",
  });

  // ---- first round -------------------------------------------------------------------------
  const r1 = res.querySelector("#r1");
  const byRound = new Map();
  for (const n of R.first) {
    if (!byRound.has(n.round)) byRound.set(n.round, []);
    byRound.get(n.round).push(...n.games);
  }
  const groups = [...byRound.entries()].sort((a, b) => a[0] - b[0]).map(([round, games]) => ({ round, games }));
  r1.innerHTML = groups.map((g) => `
    <h3 class="rh">${esc(roundName(g.round))} <span class="dim">${g.games.length} game${g.games.length > 1 ? "s" : ""}, closest first</span></h3>
    <div class="gamelist">
      ${g.games.slice().sort((a, b) => Math.abs(0.5 - a.p) - Math.abs(0.5 - b.p)).map((m) => {
        const A = T(m.a), B = T(m.b);
        const favA = m.p >= 0.5;
        return `<div class="game">
          <a class="gname" href="matchup.html?a=${encodeURIComponent(A.slug)}&b=${encodeURIComponent(B.slug)}&venue=neutral">
            <span class="${favA ? "strong" : "dim"}">${seedOf[m.a] ? `<i class="sd">${seedOf[m.a]}</i>` : ""}${esc(A.short)}</span>
            <span class="vs">v</span>
            <span class="${favA ? "dim" : "strong"}">${seedOf[m.b] ? `<i class="sd">${seedOf[m.b]}</i>` : ""}${esc(B.short)}</span>
          </a>
          <div class="minibar" title="${esc(A.short)} ${pct(m.p)} / ${esc(B.short)} ${pct(1 - m.p)}">
            <i style="width:${(m.p * 100).toFixed(1)}%"></i>
          </div>
          <span class="gp num">${pct(Math.max(m.p, 1 - m.p))}</span>
          <span class="gn num dim">${m.n.toLocaleString()} sims</span>
        </div>`;
      }).join("")}
    </div>`).join("");
}

// ---- small pieces ----------------------------------------------------------------------------
function tile(k, v, n) {
  return `<div class="tile"><div class="k">${k}</div><div class="v">${v}</div><div class="n">${n || ""}</div></div>`;
}

function oddsCell(p) {
  if (!(p > 0)) return `<span class="dim">–</span>`;
  if (p < 0.001) return `<span class="dim">&lt;0.1%</span>`;
  return p >= 0.1 ? `<b>${pct(p, 1)}</b>` : pct(p, 1);
}

/** Round 0 is called the Opening Round from 2027 and was the First Four before it. */
function roundName(r) {
  return r === 0 ? FORMATS[formatKey].playInName : ROUND_NAMES[r];
}

function shortRound(r) {
  return ["", "R64", "R32", "S16", "E8", "F4", "Final", "Champ"][r] || roundName(r) || `R${r}`;
}
