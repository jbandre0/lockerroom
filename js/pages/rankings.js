// Rankings: all 365 teams, sortable, with four views onto the same adjusted numbers.

import { shell, teamChip, sortable, pct, f1, f2, esc } from "../ui.js";
import { bootstrap, fail } from "../data.js";

shell({ page: "rankings.html" });
function $(s) { return document.querySelector(s); }

const VIEWS = {
  core: [
    ["#", (t) => t.rank, "num"],
    ["Team", (t) => teamChip(t), "l", (t) => t.name],
    ["Conf", (t) => esc(t.confShort || ""), "l"],
    ["W-L", (t) => `${t.W}-${t.L}`, "num", (t) => t.W - t.L],
    ["Rating", (t) => f1(t.rating), "num"],
    ["Margin", (t) => f1(t.margin), "num"],
    ["SOS", (t) => f1(t.sos), "num"],
    ["Off", (t) => f2(t.adj.ppp), "num"],
    ["Def", (t) => f2(t.adj.oppp), "num"],
    ["Tempo", (t) => f1(t.adj.tempo), "num"],
  ],
  off: [
    ["#", (t) => t.rank, "num"],
    ["Team", (t) => teamChip(t), "l", (t) => t.name],
    ["Conf", (t) => esc(t.confShort || ""), "l"],
    ["Pts/poss", (t) => f2(t.adj.ppp), "num"],
    ["eFG%", (t) => f1(t.adj.efg), "num"],
    ["2P%", (t) => f1(t.adj.p2), "num"],
    ["3P%", (t) => f1(t.adj.p3), "num"],
    ["3PA share", (t) => pct(t.adj.tpr, 1), "num"],
    ["FT rate", (t) => f2(t.adj.ftr), "num"],
    ["TO/poss", (t) => pct(t.adj.tov, 1), "num"],
    ["Off reb", (t) => f1(t.adj.orpg), "num"],
  ],
  def: [
    ["#", (t) => t.rank, "num"],
    ["Team", (t) => teamChip(t), "l", (t) => t.name],
    ["Conf", (t) => esc(t.confShort || ""), "l"],
    ["Allowed/poss", (t) => f2(t.adj.oppp), "num"],
    ["eFG% allowed", (t) => f1(t.adj.oefg), "num"],
    ["2P% allowed", (t) => f1(t.adj.op2), "num"],
    ["3P% allowed", (t) => f1(t.adj.op3), "num"],
    ["TO forced", (t) => pct(t.adj.otov, 1), "num"],
    ["Off reb allowed", (t) => f1(t.adj.oorpg ?? NaN), "num"],
  ],
  style: [
    ["#", (t) => t.rank, "num"],
    ["Team", (t) => teamChip(t), "l", (t) => t.name],
    ["Conf", (t) => esc(t.confShort || ""), "l"],
    ["Tempo", (t) => f1(t.adj.tempo), "num"],
    ["3PA share", (t) => pct(t.adj.tpr, 1), "num"],
    ["FT rate", (t) => f2(t.adj.ftr), "num"],
    ["Off reb", (t) => f1(t.adj.orpg), "num"],
    ["TO/poss", (t) => pct(t.adj.tov, 1), "num"],
    ["Games", (t) => t.G, "num"],
  ],
};

try {
  const { S, idx, id } = await bootstrap();
  init(S, idx, id);
} catch (e) {
  fail(document.querySelector("#main"), e);
}

function init(S, idx, id) {
  const meta = idx.seasons.find((s) => String(s.season) === String(id));
  $("#meta").textContent = `${S.teams.length} teams, ${S.games.toLocaleString()} games, ${meta?.label || id}`;
  const confs = [...new Set(S.teams.map((t) => t.conf))].sort();
  $("#conf").innerHTML = `<option value="">All conferences</option>` + confs.map((c) => `<option>${esc(c)}</option>`).join("");

  const draw = () => {
    const view = VIEWS[$("#cols").value] || VIEWS.core;
    const q = $("#q").value.trim().toLowerCase();
    const conf = $("#conf").value;
    const rows = S.teams.filter((t) =>
      (!conf || t.conf === conf)
      && (!q || t.name.toLowerCase().includes(q) || (t.short || "").toLowerCase().includes(q) || (t.abbrev || "").toLowerCase().includes(q)));

    const tbl = $("#tbl");
    tbl.tHead.innerHTML = `<tr>${view.map(([h, , cls]) => `<th class="${cls === "l" ? "l" : "num"}">${esc(h)}</th>`).join("")}</tr>`;
    tbl.tBodies[0].innerHTML = rows.map((t) => `<tr>${view.map(([, get, cls, sortBy]) => {
      const v = get(t);
      const s = sortBy ? sortBy(t) : null;
      return `<td class="${cls === "l" ? "l" : "num"}"${s != null ? ` data-sort="${esc(s)}"` : ""}>${v}</td>`;
    }).join("")}</tr>`).join("");
    sortable(tbl);
    $("#meta").textContent = `${rows.length} of ${S.teams.length} teams`;
  };

  $("#q").oninput = draw;
  $("#conf").onchange = draw;
  $("#cols").onchange = draw;
  draw();
}
