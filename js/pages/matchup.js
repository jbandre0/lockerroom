// The matchup page: two teams, 40,000 simulated games, and everything readable off them.

import { shell, teamChip, teamPicker, distChart, barRows, pct, f1, f2, sgn, esc, el, ord, tableFold } from "../ui.js";
import { bootstrap, fail, accuracy } from "../data.js";
import { rowFor } from "../model.js";
import { coverProb, overProb, quantile, marginBetween, odds, shape, keyFactors } from "../sim.js";

shell({ page: "matchup.html" });

function $(s) { return document.querySelector(s); }
// a stable seed per matchup, so the same pairing always gives the same 40,000 games
function hash(s) { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h; }
const out = $("#out");
let S, cal, A, B, worker, lastRes = null, reqId = 0, ACC = null;

try {
  const boot = await bootstrap();
  S = boot.S; cal = boot.cal;
  // The disclaimer under every matchup quotes the out-of-sample record. It used to quote it from
  // memory: a hardcoded "about 69% of the time", a hardcoded 4,249 games and a hardcoded nine
  // points, none of which move when a backtest does. Three of the four were already stale against
  // data/accuracy.json. A failed fetch leaves the sentence without its numbers rather than with
  // wrong ones, which is the whole point of reading them.
  ACC = await accuracy().catch(() => null);
  init();
} catch (e) {
  fail(out, e);
}

function init() {
  const teams = [...S.teams].sort((a, b) => a.name.localeCompare(b.name));
  const pa = teamPicker($("#teamA"), teams, (t) => { A = t; showPicked(); });
  const pb = teamPicker($("#teamB"), teams, (t) => { B = t; showPicked(); });

  // deep link: ?a=duke-blue-devils&b=houston-cougars&venue=neutral
  const q = new URLSearchParams(location.search);
  A = S.bySlug.get(q.get("a")) || S.teams[0];
  B = S.bySlug.get(q.get("b")) || S.teams[1];
  if (q.get("venue")) $("#venue").value = q.get("venue");
  $("#teamA").value = A.name;
  $("#teamB").value = B.name;
  showPicked();

  $("#run").onclick = () => { A = pa.resolve() || A; B = pb.resolve() || B; showPicked(); run(); };
  $("#swap").onclick = () => {
    [A, B] = [B, A];
    $("#teamA").value = A.name; $("#teamB").value = B.name;
    const v = $("#venue").value;
    $("#venue").value = v === "A_home" ? "B_home" : v === "B_home" ? "A_home" : "neutral";
    showPicked(); run();
  };
  $("#venue").onchange = run;
  for (const i of [$("#teamA"), $("#teamB")]) i.addEventListener("keydown", (e) => { if (e.key === "Enter") $("#run").click(); });
  run();
}

function showPicked() {
  $("#picked").innerHTML = `<div class="row" style="margin-top:4px">
    <span class="pill a">A</span> ${teamChip(A, { short: false })}
    <span class="dim">${esc(A.confShort || "")} &middot; ${A.W}-${A.L} &middot; rated ${f1(A.rating)} (${ord(A.rank)})</span>
    <span class="dim" style="margin:0 6px">vs</span>
    <span class="pill b">B</span> ${teamChip(B, { short: false })}
    <span class="dim">${esc(B.confShort || "")} &middot; ${B.W}-${B.L} &middot; rated ${f1(B.rating)} (${ord(B.rank)})</span>
  </div>`;
  const q = new URLSearchParams({ a: A.slug, b: B.slug, venue: $("#venue").value });
  history.replaceState(null, "", `?${q}`);
}

function run() {
  if (!A || !B) return;
  if (A.id === B.id) { out.innerHTML = `<div class="card note warnbox">Pick two different teams.</div>`; return; }
  const n = Number($("#nsims").value) || 40000;
  const venue = $("#venue").value;
  const rowA = rowFor(A, cal, { hfa: S.hfa });
  const rowB = rowFor(B, cal, { hfa: S.hfa });
  const id = ++reqId;

  $("#status").innerHTML = `<span class="spinner"></span> simulating ${n.toLocaleString()} games`;
  if (!worker) {
    worker = new Worker("js/sim-worker.js", { type: "module" });
    worker.onmessage = (e) => {
      const d = e.data;
      if (d.id !== reqId) return;                       // a newer request has started
      if (d.progress != null) { $("#status").innerHTML = `<span class="spinner"></span> ${Math.round(d.progress * 100)}%`; return; }
      if (d.error) { $("#status").textContent = ""; out.innerHTML = `<div class="card note warnbox">Simulation failed: ${esc(d.error)}</div>`; return; }
      $("#status").textContent = "";
      lastRes = d.result;
      render(d.result, venue);
    };
    worker.onerror = (err) => { $("#status").textContent = ""; out.innerHTML = `<div class="card note warnbox">Worker error: ${esc(err.message)}</div>`; };
  }
  worker.postMessage({ id, rowA, rowB, venue, n, seed: (hash(A.id + B.id + venue) >>> 0) || 1 });
}

// -------------------------------------------------------------------------------------------------
function render(r, venue) {
  const nameA = A.short || A.name, nameB = B.short || B.name;
  const sh = shape(r);
  const medMargin = quantile(r.hist.margin, 0.5);
  const medTotal = quantile(r.hist.total, 0.5);
  const lo = quantile(r.hist.margin, 0.1), hi = quantile(r.hist.margin, 0.9);
  const tLo = quantile(r.hist.total, 0.1), tHi = quantile(r.hist.total, 0.9);
  const fav = r.pA >= 0.5 ? A : B, dog = r.pA >= 0.5 ? B : A;
  const pFav = Math.max(r.pA, r.pB);
  const oFav = odds(pFav), oDog = odds(1 - pFav);
  const where = venue === "neutral" ? "on a neutral floor" : venue === "A_home" ? `at ${esc(nameA)}` : `at ${esc(nameB)}`;
  const spreadFav = -Math.abs(r.margin.mean);

  out.innerHTML = `
  <div class="card">
    <div class="spread" style="align-items:flex-start;margin-bottom:12px">
      <div>
        <h2 style="margin-bottom:6px">Win probability</h2>
        <div class="dim tiny">${r.n.toLocaleString()} simulated games ${where} &middot; margin of error &plusmn;${(r.pSE * 196).toFixed(1)} percentage points</div>
      </div>
      <div style="text-align:right">
        <div class="dim tiny">PROJECTED SCORE</div>
        <div style="font:700 25px/1.1 'Barlow Condensed',sans-serif" class="num">
          ${esc(nameA)} ${f1(r.scoreA.mean)} &ndash; ${f1(r.scoreB.mean)} ${esc(nameB)}
        </div>
      </div>
    </div>
    <div class="probbar" role="img" aria-label="${esc(nameA)} ${pct(r.pA)}, ${esc(nameB)} ${pct(r.pB)}">
      <div class="pa" style="flex:${Math.max(0.0001, r.pA)}">${r.pA > 0.12 ? pct(r.pA) : ""}</div>
      <div class="pb" style="flex:${Math.max(0.0001, r.pB)}">${r.pB > 0.12 ? pct(r.pB) : ""}</div>
    </div>
    <div class="legend">
      <span><span class="swatch" style="background:var(--series-1)"></span> ${esc(nameA)} ${pct(r.pA)}</span>
      <span><span class="swatch" style="background:var(--series-2)"></span> ${esc(nameB)} ${pct(r.pB)}</span>
    </div>
    <div class="tiles" style="margin-top:14px">
      ${tile("Favourite", esc(fav.short || fav.name), `${pct(pFav)} &middot; fair odds ${oFav.american > 0 ? "+" : ""}${oFav.american}`)}
      ${tile("Underdog", esc(dog.short || dog.name), `${pct(1 - pFav)} &middot; fair odds ${oDog.american > 0 ? "+" : ""}${oDog.american}`)}
      ${tile("Model spread", `${esc(fav.short || fav.name)} ${f1(spreadFav)}`, `median margin ${sgn(medMargin, 0)} for ${esc(nameA)}`)}
      ${tile("Model total", f1(r.total.mean), `median ${medTotal} &middot; 80% of games ${tLo}–${tHi}`)}
      ${tile("Pace", f1(r.pace.mean), "possessions each")}
      ${tile("Overtime", pct(sh.overtime), '<a href="accuracy.html#endgame">at least one OT &middot; runs low</a>')}
    </div>
  </div>

  <div class="main-2">
    <div>
      <div class="card">
        <h2>How the margin lands</h2>
        <p class="tiny dim" style="margin:-6px 0 10px">Every simulated final margin, from ${esc(nameB)}'s best night on the left to ${esc(nameA)}'s on the right. The dashed line is a tie.</p>
        <div id="marginChart"></div>
        <div id="marginTable" style="margin-top:10px"></div>
        <div class="legend">
          <span><span class="swatch" style="background:var(--series-2)"></span> ${esc(nameB)} wins (${pct(r.pB)})</span>
          <span><span class="swatch" style="background:var(--series-1)"></span> ${esc(nameA)} wins (${pct(r.pA)})</span>
        </div>
        <div class="tiles" style="margin-top:12px">
          ${tile("One possession", pct(sh.nailBiter), "decided by 4 or fewer")}
          ${tile("15+ margin", pct(sh.blowout15), "either direction")}
          ${tile("20+ margin", pct(sh.blowout20), "either direction")}
          ${tile("Middle 80%", `${sgn(lo, 0)} to ${sgn(hi, 0)}`, `margin for ${esc(nameA)}`)}
        </div>
      </div>

      <div class="card">
        <h2>How the total lands</h2>
        <div id="totalChart"></div>
        <div id="totalTable" style="margin-top:10px"></div>
        <p class="tiny dim" style="margin-top:8px">Mean ${f1(r.total.mean)}, median ${medTotal}, standard deviation ${f1(r.total.sd)}.</p>
      </div>

      <div class="card">
        <h2>Test a line</h2>
        <p class="tiny dim" style="margin:-6px 0 12px">Move either line to read the model's probability straight off the 40,000 games. These are the model's own numbers, not a market price, and not advice.</p>
        <div class="grid cols-2">
          <div>
            <label class="field" style="margin-bottom:8px">Spread on ${esc(nameA)}
              <div class="row"><input id="spreadIn" type="range" min="-30" max="30" step="0.5" value="${(-Math.round(r.margin.mean * 2) / 2).toFixed(1)}" style="flex:1">
              <span id="spreadVal" class="mono" style="width:56px;text-align:right"></span></div>
            </label>
            <div id="spreadOut"></div>
          </div>
          <div>
            <label class="field" style="margin-bottom:8px">Total
              <div class="row"><input id="totalIn" type="range" min="100" max="200" step="0.5" value="${(Math.round(r.total.mean * 2) / 2).toFixed(1)}" style="flex:1">
              <span id="totalVal" class="mono" style="width:56px;text-align:right"></span></div>
            </label>
            <div id="totalOut"></div>
          </div>
        </div>
      </div>

      <div class="card">
        <h2>What decides it</h2>
        <p class="tiny dim" style="margin:-6px 0 12px">How strongly each stat line moved the result across the 40,000 games, as a correlation with
        ${esc(nameA)} winning. Bars to the right mean ${esc(nameA)} needs it to go up; bars to the left mean ${esc(nameA)} needs it to go down.
        This is what swings <em>this</em> matchup, not a general ranking of what wins basketball games.</p>
        <div id="factorChart"></div>
        <div id="factorTable" style="margin-top:10px"></div>
      </div>

      <div class="card">
        <h2>If this happens</h2>
        <p class="tiny dim" style="margin:-6px 0 12px">Win rate across the simulated games in which a stat landed on a given value. The honest
        version of "they need a big night from three".</p>
        <div id="condBox"></div>
      </div>
    </div>

    <div>
      <div class="card">
        <h2>Shape of the game</h2>
        <table>
          <tbody>
            ${rowKV("Lead changes", f1(r.leadChanges.mean))}
            ${rowKV(`Time ${esc(nameA)} leads`, pct(r.timeLeading.A))}
            ${rowKV(`Time ${esc(nameB)} leads`, pct(r.timeLeading.B))}
            ${rowKV("Time tied", pct(r.timeLeading.tied))}
            ${rowKV(`Biggest lead, ${esc(nameA)}`, f1(r.maxLeadA.mean))}
            ${rowKV(`Biggest lead, ${esc(nameB)}`, f1(r.maxLeadB.mean))}
            ${rowKV("Possessions each", f1(r.pace.mean))}
          </tbody>
        </table>
      </div>

      <div class="card">
        <h2>Projected box score</h2>
        <p class="tiny dim" style="margin:-6px 0 8px">Averages over the simulated games.</p>
        <div class="tablewrap">
          <table>
            <thead><tr><th class="l">Per game</th><th>${esc(nameA)}</th><th>${esc(nameB)}</th></tr></thead>
            <tbody>${boxRows(r)}</tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <h2>Scores</h2>
        <div id="scoreA"></div>
        <div id="scoreB" style="margin-top:14px"></div>
        <div id="scoreTable" style="margin-top:10px"></div>
        <div class="legend">
          <span><span class="swatch" style="background:var(--series-1)"></span> ${esc(nameA)}</span>
          <span><span class="swatch" style="background:var(--series-2)"></span> ${esc(nameB)}</span>
        </div>
      </div>

      <div class="card">
        <h2>The two teams</h2>
        <p class="tiny dim" style="margin:-6px 0 8px">Opponent-adjusted season numbers, which is what the model actually runs on.</p>
        <div id="cmp"></div>
      </div>
    </div>
  </div>

  <div class="card note">
    <b>Read this before you trust a number above.</b> ${accNote()} A 70% favourite loses roughly
    three times in ten. Full measurements, including where it does worst, are on the
    <a href="accuracy.html">Accuracy</a> page.
  </div>`;

  // ---- charts ----
  // Each figure names its table view. js/ui.js throws without one.
  distChart($("#marginChart"), r.hist.margin, {
    color: "var(--series-2)", colorHi: "var(--series-1)", splitAt: 1,
    xLabel: `final margin for ${nameA}`,
    fmt: (v) => (v > 0 ? `+${v}` : String(v)),
    markers: [{ at: 0, label: "tie", color: "var(--text-2)" }],
    aria: `Distribution of simulated final margins for ${nameA}`,
    table: {
      into: $("#marginTable"),
      // The table spells the margin out, where the axis only has room for a sign.
      fmt: (v) => (v > 0 ? `${nameA} by ${v}` : v < 0 ? `${nameB} by ${-v}` : "tie"),
      caption: "Show every margin",
    },
  });
  distChart($("#totalChart"), r.hist.total, {
    color: "var(--series-3)", xLabel: "combined points", height: 170,
    markers: [{ at: Math.round(r.total.mean), label: f1(r.total.mean), color: "var(--text-2)" }],
    aria: "Distribution of simulated game totals",
    table: { into: $("#totalTable"), caption: "Show every total" },
  });
  // The two score distributions share one table on purpose: both teams in one five-column view,
  // because reading them against each other is the point of drawing both.
  $("#scoreTable").innerHTML = scoreTable(r.hist.scoreA, r.hist.scoreB, nameA, nameB);
  distChart($("#scoreA"), r.hist.scoreA, {
    color: "var(--series-1)", height: 120, xLabel: `${nameA} points`,
    aria: `${nameA} score distribution`, table: { sharedWith: $("#scoreTable") },
  });
  distChart($("#scoreB"), r.hist.scoreB, {
    color: "var(--series-2)", height: 120, xLabel: `${nameB} points`,
    aria: `${nameB} score distribution`, table: { sharedWith: $("#scoreTable") },
  });

  const factors = keyFactors(r, { labelA: nameA, labelB: nameB }).slice(0, 10);
  barRows($("#factorChart"), factors.map((f) => ({ label: f.label, value: f.r })), {
    signed: true, labelW: 180,
    colorOf: (d) => (d.value >= 0 ? "var(--series-1)" : "var(--series-2)"),
    fmt: (v) => (v >= 0 ? `+${v.toFixed(2)}` : v.toFixed(2)),
    aria: "Correlation between each stat line and winning",
    table: {
      into: $("#factorTable"),
      rows: factors.map((f) => [esc(f.label), f.r >= 0 ? `+${f.r.toFixed(3)}` : f.r.toFixed(3), f2(f.mean)]),
      head: ["Stat", `Correlation with ${nameA} winning`, "Average"],
    },
  });

  renderConditional(r, nameA, nameB);
  renderCompare();
  wireLines(r, nameA, nameB);
}

/**
 * The one sentence of record on this page, read from data/accuracy.json rather than remembered.
 * Everything in it is a walk-forward figure: at each cutoff the season is rebuilt from games
 * played strictly before that date, so none of it is a score on data the model had seen.
 */
function accNote() {
  const E = ACC?.models?.engine;
  if (!E) {
    return `On games it had never seen this model called winners well above chance and its stated
      probabilities matched reality closely, but it misses the final margin by several points.
      The measured figures are on the Accuracy page.`;
  }
  return `On ${E.n.toLocaleString()} games it had never seen, this model called winners
    ${pct(E.acc, 1)} of the time and its stated probabilities matched reality closely, but its
    average miss on the final margin was ${f1(E.marginMAE)} points.`;
}

/**
 * One table for both score distributions, because the figure is two charts about one question
 * and splitting them into two folds would make them harder to compare than the picture is.
 * Shares are each team's own, so each column sums to 100%.
 */
function scoreTable(a, b, nameA, nameB) {
  const sum = (h) => h.counts.reduce((s, v) => s + v, 0) || 1;
  const tA = sum(a), tB = sum(b);
  const at = (h, v) => (v < h.lo ? 0 : h.counts[v - h.lo] ?? 0);
  const lo = Math.min(a.lo, b.lo);
  const hi = Math.max(a.lo + a.counts.length, b.lo + b.counts.length) - 1;
  const rows = [];
  for (let v = lo; v <= hi; v++) {
    const na = at(a, v), nb = at(b, v);
    if (na === 0 && nb === 0) continue;
    rows.push([String(v), na.toLocaleString(), pct(na / tA, 2), nb.toLocaleString(), pct(nb / tB, 2)]);
  }
  return tableFold(rows, {
    head: ["Points", `${nameA} games`, `${nameA} share`, `${nameB} games`, `${nameB} share`],
    caption: "Show every score",
  });
}

function tile(k, v, n) {
  return `<div class="tile"><div class="k">${k}</div><div class="v">${v}</div><div class="n">${n || ""}</div></div>`;
}
function rowKV(k, v) {
  return `<tr><td class="l muted">${k}</td><td class="num">${v}</td></tr>`;
}

function boxRows(r) {
  const defs = [
    ["Points", (b, side) => f1(side === "A" ? r.scoreA.mean : r.scoreB.mean)],
    ["Field goals", (b) => `${f1(b.FGM.mean)}/${f1(b.FGA.mean)}`],
    ["Field goal %", (b) => `${f1((b.FGM.mean / b.FGA.mean) * 100)}%`],
    ["Threes", (b) => `${f1(b.TPM.mean)}/${f1(b.TPA.mean)}`],
    ["Three %", (b) => `${f1((b.TPM.mean / b.TPA.mean) * 100)}%`],
    ["Free throws", (b) => `${f1(b.FTM.mean)}/${f1(b.FTA.mean)}`],
    ["Offensive rebounds", (b) => f1(b.OR.mean)],
    ["Defensive rebounds", (b) => f1(b.DR.mean)],
    ["Turnovers", (b) => f1(b.TO.mean)],
    ["Steals", (b) => f1(b.ST.mean)],
  ];
  return defs.map(([label, g]) => `<tr><td class="l muted">${label}</td><td class="num">${g(r.box.A, "A")}</td><td class="num">${g(r.box.B, "B")}</td></tr>`).join("");
}

/** "When A makes N threes they win X%" lines, built only where there are enough games behind them. */
function renderConditional(r, nameA, nameB) {
  const want = [
    ["threesA", `${nameA} threes made`, (v) => `${v} threes`, "A"],
    ["threesB", `${nameB} threes made`, (v) => `${v} threes`, "B"],
    ["toA", `${nameA} turnovers`, (v) => `${v} turnovers`, "A"],
    ["orbA", `${nameA} offensive rebounds`, (v) => `${v} offensive rebounds`, "A"],
  ];
  const blocks = [];
  for (const [key, title, fmt, side] of want) {
    const d = r.drivers[key];
    if (!d?.levels?.length) continue;
    // show a spread of levels rather than every one: low, below, average, above, high
    const ls = d.levels.filter((l) => l.n >= r.n / 160);
    if (ls.length < 3) continue;
    const pick = [0, 0.25, 0.5, 0.75, 1].map((q) => ls[Math.min(ls.length - 1, Math.round(q * (ls.length - 1)))]);
    const uniq = [...new Map(pick.map((p) => [p.level, p])).values()];
    blocks.push(`<div style="margin-bottom:14px">
      <h3>${esc(title)} <span class="dim tiny" style="font-weight:400">average ${f1(d.mean)}</span></h3>
      <table><tbody>${uniq.map((l) => {
        const wr = side === "A" ? l.winRate : l.winRate;
        const who = nameA;
        return `<tr>
          <td class="l muted">${esc(fmt(l.level))}</td>
          <td style="width:45%"><div class="bar-track"><div class="bar-fill" style="width:${(wr * 100).toFixed(1)}%;background:var(--series-1)"></div></div></td>
          <td class="num">${pct(wr)}</td>
          <td class="dim tiny num">${l.n.toLocaleString()} games</td>
        </tr>`;
      }).join("")}</tbody></table>
      <div class="tiny dim">share of those games ${esc(nameA)} won</div>
    </div>`);
  }
  $("#condBox").innerHTML = blocks.join("") || `<p class="dim">Not enough spread in the simulated games to break this down.</p>`;
}

function renderCompare() {
  const rows = [
    ["Rating", (t) => f1(t.rating), true],
    ["Record", (t) => `${t.W}-${t.L}`, false],
    ["Strength of schedule", (t) => f1(t.sos), true],
    ["Tempo (possessions)", (t) => f1(t.adj.tempo), true],
    ["Points per possession", (t) => f2(t.adj.ppp), true],
    ["Allowed per possession", (t) => f2(t.adj.oppp), false],
    ["eFG%", (t) => f1(t.adj.efg), true],
    ["eFG% allowed", (t) => f1(t.adj.oefg), false],
    ["Two-point %", (t) => f1(t.adj.p2), true],
    ["Three-point %", (t) => f1(t.adj.p3), true],
    ["Shots from three", (t) => pct(t.adj.tpr), true],
    ["Free throw rate", (t) => f2(t.adj.ftr), true],
    ["Turnovers per possession", (t) => pct(t.adj.tov, 1), false],
    ["Offensive rebounds", (t) => f1(t.adj.orpg), true],
  ];
  $("#cmp").innerHTML = `<div class="tablewrap"><table>
    <thead><tr><th class="l">Adjusted</th><th>${esc(A.short || A.name)}</th><th>${esc(B.short || B.name)}</th></tr></thead>
    <tbody>${rows.map(([label, g]) => `<tr><td class="l muted">${label}</td><td class="num">${g(A)}</td><td class="num">${g(B)}</td></tr>`).join("")}</tbody>
  </table></div>`;
}

/** The two line sliders read straight off the stored histograms, so they never re-simulate. */
function wireLines(r, nameA, nameB) {
  const sIn = $("#spreadIn"), tIn = $("#totalIn");
  const upS = () => {
    const line = Number(sIn.value);
    $("#spreadVal").textContent = line > 0 ? `+${line.toFixed(1)}` : line.toFixed(1);
    // "A -4.5" means A must win by more than 4.5
    const need = -line;
    const p = coverProb(r, need);
    const push = marginBetween(r, Math.ceil(need), Math.floor(need));
    $("#spreadOut").innerHTML = `
      <div class="probbar" aria-hidden="true">
        <div class="pa" style="flex:${Math.max(0.0001, p)}">${p > 0.14 ? pct(p) : ""}</div>
        <div class="pb" style="flex:${Math.max(0.0001, 1 - p)}">${1 - p > 0.14 ? pct(1 - p) : ""}</div>
      </div>
      <p class="tiny" style="margin-top:8px">
        <b>${esc(nameA)} ${line > 0 ? `+${line.toFixed(1)}` : line.toFixed(1)}</b> covers in <b>${pct(p)}</b> of games;
        ${esc(nameB)} ${line > 0 ? `−${line.toFixed(1)}` : `+${Math.abs(line).toFixed(1)}`} covers in <b>${pct(1 - p)}</b>.
        ${Number.isInteger(need) && push > 0 ? `Exactly on the number in ${pct(push)}.` : ""}
        Fair price ${fairStr(p)}.
      </p>`;
  };
  const upT = () => {
    const line = Number(tIn.value);
    $("#totalVal").textContent = line.toFixed(1);
    const p = overProb(r, line);
    $("#totalOut").innerHTML = `
      <div class="probbar" aria-hidden="true">
        <div class="pa" style="flex:${Math.max(0.0001, p)};background:var(--series-3)">${p > 0.14 ? pct(p) : ""}</div>
        <div class="pb" style="flex:${Math.max(0.0001, 1 - p)};background:var(--series-4)">${1 - p > 0.14 ? pct(1 - p) : ""}</div>
      </div>
      <p class="tiny" style="margin-top:8px">Over <b>${line.toFixed(1)}</b> in <b>${pct(p)}</b> of games, under in <b>${pct(1 - p)}</b>. Fair price ${fairStr(p)}.</p>`;
  };
  sIn.oninput = upS; tIn.oninput = upT;
  upS(); upT();
}
function fairStr(p) {
  const o = odds(p);
  return `${o.american > 0 ? "+" : ""}${o.american}`;
}
