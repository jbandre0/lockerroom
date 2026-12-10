// One team: its rating, what it does well, how it got here, and who it plays next.

import { shell, teamChip, barRows, pct, f1, f2, sgn, esc, ord } from "../ui.js";
import { bootstrap, fail } from "../data.js";

shell({ page: "rankings.html" });
const out = document.querySelector("#out");

try {
  const { S, id } = await bootstrap();
  const slug = new URLSearchParams(location.search).get("t");
  const t = S.bySlug.get(slug) || S.teams[0];
  document.title = `${t.name} · Locker Room`;
  const preds = await fetch(`data/seasons/${id}-predictions.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  render(S, t, preds);
} catch (e) {
  fail(out, e);
}

function render(S, t, preds) {
  const n = S.teams.length;
  // percentile among all teams for a stat, where higher can be better or worse
  const rankOf = (get, higherBetter = true) => {
    const vals = S.teams.map(get).filter(Number.isFinite);
    const v = get(t);
    const better = vals.filter((x) => (higherBetter ? x > v : x < v)).length;
    return { rank: better + 1, pctile: 1 - better / vals.length };
  };

  const strengths = [
    ["Shooting (eFG%)", () => t.adj.efg, true],
    ["Two-point %", () => t.adj.p2, true],
    ["Three-point %", () => t.adj.p3, true],
    ["Free throw %", () => t.adj.ft, true],
    ["Offensive rebounding", () => t.adj.orpg, true],
    ["Ball security", () => t.adj.tov, false],
    ["Getting to the line", () => t.adj.ftr, true],
    ["Shot defence (eFG%)", () => t.adj.oefg, false],
    ["Two-point defence", () => t.adj.op2, false],
    ["Forcing turnovers", () => t.adj.otov, true],
  ].map(([label, get, hb]) => {
    const r = rankOf(get, hb);
    return { label, value: r.pctile, rank: r.rank, raw: get() };
  }).sort((a, b) => b.value - a.value);

  const upcoming = (preds?.upcoming || []).filter((g) => g.h === t.id || g.a === t.id).slice(0, 8);

  out.innerHTML = `
    <div class="row" style="gap:14px;margin-bottom:4px">
      ${teamChip(t, { link: false, short: false }).replace('class="team"', 'class="team" style="font:700 30px/1.1 \'Barlow Condensed\',sans-serif;gap:12px"').replace(/width: ?22px/g, "width:40px")}
    </div>
    <p class="sub">${esc(t.conf)} &middot; ${t.W}-${t.L} &middot; ${ord(t.rank)} of ${n}
      ${t.priorWeight > 0.05 ? `<br><span class="tiny">With ${t.G} games played, ${pct(t.priorWeight, 0)} of this team's profile is still last season's, because ${t.G} games is not yet enough to judge it on.</span>` : ""}</p>

    <div class="tiles" style="margin-bottom:16px">
      ${tile("Rating", f1(t.rating), "points better than average")}
      ${tile("Rank", ord(t.rank), `of ${n} teams`)}
      ${tile("Offence", f2(t.adj.ppp), `${ord(rankOf((x) => x.adj.ppp, true).rank)} &middot; points per possession`)}
      ${tile("Defence", f2(t.adj.oppp), `${ord(rankOf((x) => x.adj.oppp, false).rank)} &middot; allowed per possession`)}
      ${tile("Tempo", f1(t.adj.tempo), `${ord(rankOf((x) => x.adj.tempo, true).rank)} &middot; possessions a game`)}
      ${tile("Schedule", f1(t.sos), `${ord(rankOf((x) => x.sos, true).rank)} &middot; average opponent`)}
    </div>

    <div class="main-2">
      <div>
        <div class="card">
          <h2>What this team is good at</h2>
          <p class="tiny dim" style="margin:-6px 0 12px">Each bar is where the team sits among all ${n}, after adjusting for who it played.
          Longer is better, whichever direction the underlying stat runs.</p>
          <div id="strengths"></div>
        </div>

        <div class="card">
          <h2>Recent games</h2>
          <div class="tablewrap"><table><thead><tr>
            <th class="l">Date</th><th class="l">Opponent</th><th></th><th>Score</th><th>Margin</th>
          </tr></thead><tbody>
          ${(t.recent || []).map((g) => {
            const o = S.byId.get(g.opp);
            return `<tr>
              <td class="l dim tiny">${esc(g.date)}</td>
              <td class="l">${o ? teamChip(o) : "–"}</td>
              <td class="dim tiny">${g.venue === 1 ? "home" : g.venue === -1 ? "away" : "neutral"}</td>
              <td class="num">${g.pts}&ndash;${g.pa}</td>
              <td class="num"><span class="pill ${g.win ? "good" : "bad"}">${sgn(g.margin, 0)}</span></td>
            </tr>`;
          }).join("") || `<tr><td colspan="5" class="dim">No games on file.</td></tr>`}
          </tbody></table></div>
        </div>
      </div>

      <div>
        ${upcoming.length ? `<div class="card">
          <h2>Next up</h2>
          <div class="tablewrap"><table><tbody>${upcoming.map((g) => {
            const isHome = g.h === t.id;
            const o = S.byId.get(isHome ? g.a : g.h);
            if (!o) return "";
            const pMe = isHome ? g.p : 1 - g.p;
            return `<tr>
              <td class="l dim tiny" style="width:64px">${esc(g.date.slice(5))}</td>
              <td class="l">${g.n ? "vs" : isHome ? "vs" : "at"} ${teamChip(o)}</td>
              <td class="num" style="font-weight:600">${pct(pMe, 0)}</td>
              <td><a class="tiny" href="matchup.html?a=${encodeURIComponent(t.slug)}&b=${encodeURIComponent(o.slug)}&venue=${g.n ? "neutral" : isHome ? "A_home" : "B_home"}">run</a></td>
            </tr>`;
          }).join("")}</tbody></table></div>
          <p class="tiny dim" style="margin-top:8px">Win probability for ${esc(t.short || t.name)}.</p>
        </div>` : ""}

        <div class="card">
          <h2>The full line</h2>
          <p class="tiny dim" style="margin:-6px 0 8px">Adjusted is what the model runs on; raw is what the box scores said.</p>
          <div class="tablewrap"><table>
            <thead><tr><th class="l">Per possession unless noted</th><th>Adjusted</th><th>Raw</th></tr></thead>
            <tbody>
              ${line("Points per possession", f2(t.adj.ppp), f2(t.raw.ortg / 100))}
              ${line("Allowed per possession", f2(t.adj.oppp), f2(t.raw.drtg / 100))}
              ${line("Tempo", f1(t.adj.tempo), f1(t.raw.tempo))}
              ${line("eFG%", f1(t.adj.efg), f1(t.raw.efg))}
              ${line("eFG% allowed", f1(t.adj.oefg), f1(t.raw.oefg))}
              ${line("Two-point %", f1(t.adj.p2), f1(t.raw.p2))}
              ${line("Three-point %", f1(t.adj.p3), f1(t.raw.p3))}
              ${line("Three-point % allowed", f1(t.adj.op3), f1(t.raw.op3))}
              ${line("Free throw %", f1(t.adj.ft), f1(t.raw.ft))}
              ${line("Shots from three", pct(t.adj.tpr, 1), pct(t.raw.tpa / t.raw.fga, 1))}
              ${line("Free throw rate", f2(t.adj.ftr), f2(t.raw.fta / t.raw.fga))}
              ${line("Turnovers per possession", pct(t.adj.tov, 1), pct(t.raw.to / t.raw.tempo, 1))}
              ${line("Offensive rebounds a game", f1(t.adj.orpg), f1(t.raw.or))}
              ${line("Defensive rebounds a game", f1(t.adj.drpg), f1(t.raw.dr))}
            </tbody>
          </table></div>
        </div>
      </div>
    </div>`;

  barRows(document.querySelector("#strengths"), strengths.map((s) => ({ label: s.label, value: s.value, rank: s.rank })), {
    labelW: 186, max: 1,
    fmt: (v, d) => `${ord(d.rank)}`,
    colorOf: (d) => (d.value >= 0.66 ? "var(--series-3)" : d.value >= 0.33 ? "var(--series-1)" : "var(--series-2)"),
    aria: "Where this team ranks in each skill",
  });
}

function tile(k, v, n) { return `<div class="tile"><div class="k">${k}</div><div class="v">${v}</div><div class="n">${n || ""}</div></div>`; }
function line(k, a, b) { return `<tr><td class="l muted">${k}</td><td class="num">${a}</td><td class="num dim">${b}</td></tr>`; }
