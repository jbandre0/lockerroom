// Home: where the season is, what is coming up, how the model called the last games.

import { shell, teamChip, teamPicker, wireRowLinks, pct, f1, sgn, esc, ord } from "../ui.js";
import { bootstrap, accuracy, fail } from "../data.js";

shell({ page: "index.html" });
function $(s) { return document.querySelector(s); }

try {
  const { idx, id, S } = await bootstrap();
  const [acc, preds] = await Promise.all([
    accuracy().catch(() => null),
    fetch(`data/seasons/${id}-predictions.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
  ]);
  render(idx, id, S, acc, preds);
} catch (e) {
  fail(document.querySelector("#main"), e);
}

function render(idx, id, S, acc, preds) {
  const meta = idx.seasons.find((s) => String(s.season) === String(id)) || idx.seasons[0];
  $("#hero").innerHTML = `
    <div class="row" style="gap:16px;align-items:center;margin-bottom:2px">
      <img class="hoopmark" src="assets/brand/hoop-256.png" alt="" decoding="async">
      <h1 style="font-size:34px;margin:0">Simulate the game, not the hunch</h1>
    </div>
    <p class="sub">Locker Room reads every Division I box score from the public ESPN feed, strips
    out the schedule a team happened to play, and turns what is left into a possession-level
    simulation. Pick two teams and it plays them 40,000 times.</p>
    <div class="tiles" style="margin-bottom:18px">
      ${tile("Season", esc(meta.label), meta.complete ? "complete" : `through ${esc(meta.lastDate || "")}`)}
      ${tile("Games read", meta.games.toLocaleString(), "with full box scores")}
      ${tile("Teams", String(meta.teams), "Division I")}
      ${tile("Home court", `${f1(meta.hfa)} pts`, hfaNote(meta, idx))}
      ${acc ? tile("Out-of-sample", pct(acc.models.engine.acc, 1), `${acc.n.toLocaleString()} games tested`) : ""}
      ${acc ? tile("Margin error", `${f1(acc.models.engine.marginMAE)} pts`, "average miss") : ""}
    </div>`;

  // ---- top 25 ----
  $("#top25").innerHTML = `<div class="tablewrap"><table><tbody>${S.teams.slice(0, 25).map((t) => `
    <tr>
      <td class="l dim num" style="width:26px">${t.rank}</td>
      <td class="l">${teamChip(t)}</td>
      <td class="dim tiny">${esc(t.confShort || "")}</td>
      <td class="num">${t.W}-${t.L}</td>
      <td class="num" style="font-weight:600">${f1(t.rating)}</td>
    </tr>`).join("")}</tbody></table></div>
    <p class="tiny dim" style="margin-top:8px">Rating is points better than an average team on a neutral floor.</p>`;

  // ---- upcoming ----
  const up = (preds?.upcoming || []).filter((g) => S.byId.has(g.h) && S.byId.has(g.a));
  const byDate = new Map();
  for (const g of up.slice(0, 60)) {
    if (!byDate.has(g.date)) byDate.set(g.date, []);
    byDate.get(g.date).push(g);
  }
  $("#upMeta").textContent = up.length ? `${preds.sims.toLocaleString()} sims per game` : "";
  $("#upcoming").innerHTML = byDate.size
    ? [...byDate.entries()].slice(0, 4).map(([d, gs]) => `
        <h3 style="margin:12px 0 6px;color:var(--text-2)">${fmtDate(d)}</h3>
        <div class="tablewrap"><table><tbody>${gs.slice(0, 14).map((g) => gameRow(S, g, false)).join("")}</tbody></table></div>`).join("")
    : `<p class="dim">No scheduled games on file yet. Re-run <code>tools/fetch_season.mjs</code> to pull the rest of the schedule.</p>`;

  // ---- recent ----
  const rec = (preds?.recent || []).filter((g) => S.byId.has(g.h) && S.byId.has(g.a) && g.hp != null).slice(0, 18);
  $("#recent").innerHTML = rec.length
    ? `<div class="tablewrap"><table><tbody>${rec.map((g) => gameRow(S, g, true)).join("")}</tbody></table></div>
       <p class="tiny dim" style="margin-top:8px">A tick means the model had the winner ahead. These games are inside the
       model's own season totals, so this is a glance, not a score: the measured number is on the
       <a href="accuracy.html">Accuracy</a> page.</p>`
    : `<p class="dim">No results yet.</p>`;

  for (const host of [$("#upcoming"), $("#recent")]) if (host) wireRowLinks(host);

  // ---- quick matchup ----
  const teams = [...S.teams].sort((a, b) => a.name.localeCompare(b.name));
  const pa = teamPicker($("#qa"), teams, () => {});
  const pb = teamPicker($("#qb"), teams, () => {});
  $("#qa").value = S.teams[0].name;
  $("#qb").value = S.teams[1].name;
  const go = () => {
    const A = pa.resolve(), B = pb.resolve();
    if (!A || !B) return;
    location.href = `matchup.html?a=${encodeURIComponent(A.slug)}&b=${encodeURIComponent(B.slug)}&venue=neutral`;
  };
  $("#qgo").onclick = go;
  for (const i of [$("#qa"), $("#qb")]) i.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });

  // ---- honesty card ----
  $("#healthCard").innerHTML = acc ? `
    <h2>Does it work?</h2>
    <p class="tiny dim" style="margin:-6px 0 10px">Measured on ${acc.n.toLocaleString()} games the model had not been shown.</p>
    <table><tbody>
      <tr><td class="l muted">Winner called</td><td class="num">${pct(acc.models.engine.acc, 1)}</td></tr>
      <tr><td class="l muted">Picking the home team</td><td class="num dim">${pct(acc.models.homeAlways.acc, 1)}</td></tr>
      <tr><td class="l muted">Average margin miss</td><td class="num">${f1(acc.models.engine.marginMAE)} pts</td></tr>
      <tr><td class="l muted">Brier score</td><td class="num">${acc.models.engine.brier.toFixed(4)}</td></tr>
    </tbody></table>
    <p class="tiny" style="margin-top:10px"><a href="accuracy.html">The full picture, including what it gets wrong &rarr;</a></p>`
    : `<h2>Accuracy</h2><p class="dim tiny">Run <code>node tools/backtest.mjs</code> to fill this in.</p>`;
}

/**
 * One scheduled or finished game.
 *
 * The whole row opens that matchup, with both teams and the floor already set, so a game on this
 * page is one click from its own 40,000-game simulation. The link in the last cell is the real
 * one: it has an href, so it tabs, it middle-clicks into a new tab, and a screen reader announces
 * it. The row only forwards a click to it. A click that lands on a team's own name still goes to
 * that team, which is why the handler steps aside for any anchor it finds.
 */
function gameRow(S, g, done) {
  const H = S.byId.get(g.h), A = S.byId.get(g.a);
  const homeFav = g.p >= 0.5;
  const favName = homeFav ? (H.short || H.name) : (A.short || A.name);
  const line = `${esc(favName)} ${f1(-Math.abs(g.m))}`;
  // A is the away side and H is the home side, so H is team B on the matchup page.
  const href = `matchup.html?a=${encodeURIComponent(A.slug)}&b=${encodeURIComponent(H.slug)}`
    + `&venue=${g.n ? "neutral" : "B_home"}`;
  const label = `Simulate ${A.short || A.name} against ${H.short || H.name}`;
  let result = "";
  if (done) {
    const homeWon = g.hp > g.ap;
    const right = homeFav === homeWon;
    result = `<td class="num" style="width:74px">${g.ap}&ndash;${g.hp}</td>
      <td style="width:22px">${right ? '<span class="pill good" title="model had the winner ahead">&#10003;</span>' : '<span class="pill bad" title="model had the other side ahead">&#10007;</span>'}</td>`;
  }
  return `<tr class="rowlink" data-href="${esc(href)}">
    <td class="l" style="min-width:0">
      <div style="display:flex;flex-direction:column;gap:2px">
        <span class="row" style="gap:6px">${teamChip(A)} <span class="dim tiny">${g.n ? "vs" : "at"}</span></span>
        <span>${teamChip(H)}</span>
      </div>
    </td>
    <td class="num tiny dim" style="width:86px">${line}<br>O/U ${f1(g.t)}</td>
    <td class="num" style="width:58px;font-weight:600">${pct(Math.max(g.p, 1 - g.p), 0)}</td>
    ${result}
    <td class="num" style="width:30px"><a class="golink" href="${esc(href)}" aria-label="${esc(label)}" title="${esc(label)}">&rarr;</a></td>
  </tr>`;
}

/**
 * Where the home-court number came from. It is only "fitted" when this season fitted it. While a
 * season is too thin to tell home court apart from schedule, tools/lib/season.mjs carries the
 * previous season's figure over rather than blending toward it, and the tile has to say so: the
 * caption used to read "fitted, not assumed" above a number that was mostly last year's.
 */
function hfaNote(meta, idx) {
  if (!meta.hfaSource || meta.hfaSource === "fitted") return "fitted, not assumed";
  const from = idx.seasons.find((s) => String(s.season) === String(meta.hfaSource));
  return `carried over from ${esc(from ? from.label : meta.hfaSource)}`;
}

function tile(k, v, n) { return `<div class="tile"><div class="k">${k}</div><div class="v">${v}</div><div class="n">${n || ""}</div></div>`; }
function fmtDate(d) {
  const dt = new Date(`${d}T12:00:00Z`);
  return dt.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" });
}
