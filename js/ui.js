// The app shell and the chart primitives. No framework, no build step.
//
// Charts are plain SVG built from the data, following the house rules: one axis, thin marks,
// recessive grid, a hover layer on every plot, a legend whenever two series share a chart, and a
// table view behind every figure so nothing is colour-only.
//
// The last of those is the only one the code enforces: every chart helper takes its table view as
// an argument and throws without one. The rest are still conventions you have to keep yourself.
// See "the table behind every figure" further down for why that one got teeth and the others
// have not.

export const PAGES = [
  ["index.html", "Home"],
  ["matchup.html", "Matchup"],
  ["bracket.html", "Bracket"],
  ["rankings.html", "Rankings"],
  ["accuracy.html", "Accuracy"],
  ["about.html", "About"],
];

const THEME_KEY = "lr-theme";

// The tour lives in its own module and hooks in here, so every page gets it without seven
// separate call sites to keep in step. It opens once per visit and never again once the reader
// ticks the box; js/tour.js explains the two storage keys.
import { maybeStartTour, startTour, tourDismissed } from "./tour.js";

export function shell({ page }) {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved) document.documentElement.dataset.theme = saved;

  const bar = document.createElement("header");
  bar.className = "topbar";
  bar.innerHTML = `
    <a class="brand" href="index.html">
      <img class="bmark" src="assets/brand/mark-64.png" alt="" width="28" height="28" decoding="async">
      <span class="bname">Locker<b>Room</b></span> <span class="btag">CBB model</span></a>
    <nav class="nav" aria-label="Main">
      ${PAGES.map(([h, t]) => `<a href="${h}"${h === page ? ' aria-current="page"' : ""}>${t}</a>`).join("")}
    </nav>
    <button class="iconbtn" id="themeBtn" title="Light or dark" aria-label="Switch between light and dark">◐</button>`;
  document.body.prepend(bar);
  const skip = document.createElement("a");
  skip.className = "skip"; skip.href = "#main"; skip.textContent = "Skip to content";
  document.body.prepend(skip);

  bar.querySelector("#themeBtn").onclick = () => {
    const now = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    document.documentElement.dataset.theme = now;
    localStorage.setItem(THEME_KEY, now);
    window.dispatchEvent(new Event("lr:theme"));
  };

  const f = document.createElement("footer");
  f.className = "foot";
  f.innerHTML = `<div class="wrap">Locker Room simulates real college basketball from public ESPN box scores.
    Team names and logos belong to their schools and are used only to identify teams.
    Every accuracy figure on this site comes from <a href="accuracy.html">out-of-sample testing</a>.
    <button type="button" class="linkbtn" id="tourBtn">Take the tour</button>${tourDismissed()
      ? ` <span class="dim">(it is switched off for this browser; this link still opens it)</span>` : ""}</div>`;
  document.body.append(f);
  f.querySelector("#tourBtn").onclick = startTour;

  maybeStartTour();
}

// ---- formatting ------------------------------------------------------------------------------
export const pct = (x, d = 1) => `${(x * 100).toFixed(d)}%`;
export const sgn = (x, d = 1) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(d)}`;
export const f1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : "–");
export const f2 = (x) => (Number.isFinite(x) ? x.toFixed(2) : "–");
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const el = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstElementChild; };

/**
 * A team's name with its logo, or a monogram when there is no logo.
 *
 * TWO ESCAPING BUGS LIVED ON THE LINE BELOW, both from escaping at the wrong moment.
 *
 * The logo used to carry an inline `onerror` that built the fallback badge, with the badge text
 * interpolated through esc(). esc() is an HTML escaper and that position is a JavaScript string
 * literal inside an HTML attribute: esc turns ' into &#39;, the HTML parser turns &#39; back into
 * ' before the JS engine ever sees it, and the string literal ends early. What the engine
 * received for an abbreviation starting with an apostrophe was `textContent:''+wi'}))`. It was
 * not exploitable, because .slice(0, 4) capped the attacker's text at four characters, which is
 * enough for a syntax error and not enough for a payload, and no team in either season has a
 * quote in the first four characters. It was still the wrong escaper for the context, and the
 * fix for that class is not a better escaper: it is not generating code from data. The badge text
 * now rides in a data attribute, where esc() is correct, and one delegated listener does the
 * replacing.
 *
 * The second was quieter. `name` was escaped and THEN sliced, so a four-character slice could cut
 * an HTML entity in half and the result was escaped a second time: a name beginning with "&"
 * became "&amp" and then "&amp;amp". Slice the raw text, escape once, at the point of insertion.
 */
export function teamChip(t, { link = true, short = true } = {}) {
  const raw = String((short ? (t.short || t.name) : t.name) ?? "");
  const badge = String(t.abbrev || raw).slice(0, 4);
  const mark = t.logo
    ? `<img src="${esc(t.logo)}" alt="" loading="lazy" data-badge="${esc(badge)}">`
    : `<span class="mono-badge">${esc(badge)}</span>`;
  const inner = `${mark}<span class="nm">${esc(raw)}</span>`;
  return link ? `<a class="team" href="team.html?t=${encodeURIComponent(t.slug)}">${inner}</a>` : `<span class="team">${inner}</span>`;
}

// One listener for every logo on the page, instead of one inline handler per chip. `error` does
// not bubble, so this listens in the capture phase; that is the whole reason delegation is not
// the obvious one-liner here. Installed when this module loads, which is before any chip exists,
// because every page imports shell() from here before it renders anything.
if (typeof document !== "undefined") {
  document.addEventListener("error", (e) => {
    const img = e.target;
    if (!img || img.tagName !== "IMG" || !img.hasAttribute("data-badge")) return;
    const span = document.createElement("span");
    span.className = "mono-badge";
    span.textContent = img.getAttribute("data-badge");   // textContent: no parsing, no escaping
    img.replaceWith(span);
  }, true);
}

/** Ordinal, for ranks. */
export const ord = (n) => {
  const s = ["th", "st", "nd", "rd"], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
};

// ---- chart helpers ---------------------------------------------------------------------------
const NS = "http://www.w3.org/2000/svg";
const mk = (name, attrs = {}) => {
  const n = document.createElementNS(NS, name);
  for (const k in attrs) if (attrs[k] != null) n.setAttribute(k, attrs[k]);
  return n;
};

/** Shared hover tooltip for a chart container. */
function tipFor(host) {
  let tip = host.querySelector(":scope > .tip");
  if (!tip) { tip = el('<div class="tip" role="status"></div>'); host.append(tip); }
  return {
    show(html, x, y) {
      tip.innerHTML = html;
      tip.classList.add("on");
      const r = host.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
      tip.style.left = `${Math.max(2, Math.min(r.width - w - 2, x - w / 2))}px`;
      tip.style.top = `${Math.max(2, y - h - 10)}px`;
    },
    hide() { tip.classList.remove("on"); },
  };
}

/**
 * A distribution of simulated outcomes as thin vertical bars.
 *
 * h        {lo, counts}
 * opts.color / opts.splitAt  bars at or past splitAt take colorHi (used to colour a win/loss split)
 * opts.markers  [{at, label, color}] vertical reference lines
 */
// ---- the table behind every figure -------------------------------------------------------------
//
// The house rules below this file's header have always said that a table view sits behind every
// figure so that nothing is colour-only. For a long time that was a wish. Six figures shipped
// without one, and the rule was only noticed when somebody read the comment and then read the
// pages. A rule written in prose is a rule nobody enforces.
//
// Two attempts were made to check it from outside, and a static pass over js/pages/*.js cannot
// do it: every version of "is there a table near this chart" produced false positives, because
// the real answer depends on intent the source text does not carry. The reasoning is written out
// in tools/doctor.mjs. So the check moved to the only place that knows the answer, which is the
// call itself. A chart helper now takes its table view as an argument and throws without one,
// which means a figure with no table cannot be written, let alone shipped.
//
// Three shapes, because three things are actually true on this site:
//
//   table: { into: el, ... }     this figure owns a table; the helper renders it
//   table: { sharedWith: el }    another figure owns it, on purpose. The two score charts on the
//                                matchup page share one table because reading them against each
//                                other is the point of having both.
//   table: { none: "reason" }    no table, and why. Deliberately awkward and deliberately
//                                countable: tests/ui.test.mjs asserts how many figures use this,
//                                so an exemption is a decision somebody makes rather than a
//                                default somebody drifts into. It is zero today.
//
// The escape hatch is here because a check with no way out gets deleted by the first person it
// inconveniences. One that costs a sentence gets used honestly.

let tableUid = 0;

/** Throws unless the caller said where this figure's table view is. Runs before any DOM work. */
function requireTableSpec(name, spec) {
  if (!spec || typeof spec !== "object") {
    throw new Error(`${name}: every figure needs a table view, so nothing is colour-only. `
      + `Pass table: { into }, table: { sharedWith } or table: { none: "why not" }.`);
  }
  const given = ["into", "sharedWith", "none"].filter((k) => spec[k] != null);
  if (given.length !== 1) {
    throw new Error(`${name}: table takes exactly one of into, sharedWith or none; got ${given.length ? given.join(" and ") : "nothing"}.`);
  }
  if (spec.none != null && String(spec.none).trim().length < 8) {
    throw new Error(`${name}: table: { none } needs a reason worth reading, not "${spec.none}".`);
  }
}

/** Renders the table view, or points at the figure that owns it, and links the two for a reader. */
function attachTable(host, spec, build) {
  if (spec.none != null) return;
  const target = spec.into ?? spec.sharedWith;
  if (!target || typeof target.innerHTML !== "string") {
    throw new Error("table: into/sharedWith must be the element the table lives in, not a selector.");
  }
  if (spec.into) target.innerHTML = build();
  // Tie the figure to its table for anyone not reading the colours.
  if (!target.id) target.id = `tableview-${++tableUid}`;
  if (host && host.setAttribute) host.setAttribute("aria-describedby", target.id);
}

export function distChart(host, h, opts = {}) {
  const {
    width = 640, height = 190, color = "var(--series-1)", colorHi = null, splitAt = null,
    markers = [], xLabel = "", fmt = (v) => v, clipLo = null, clipHi = null, label = "games",
    table,
  } = opts;
  requireTableSpec("distChart", table);
  const padL = 34, padR = 10, padT = 10, padB = 26;
  const total = h.counts.reduce((s, v) => s + v, 0) || 1;

  // trim empty tails so the shape fills the frame
  let i0 = 0, i1 = h.counts.length - 1;
  const floor = total * 0.00012;
  while (i0 < i1 && h.counts[i0] <= floor) i0++;
  while (i1 > i0 && h.counts[i1] <= floor) i1--;
  if (clipLo != null) i0 = Math.max(0, Math.min(i0, clipLo - h.lo));
  if (clipHi != null) i1 = Math.min(h.counts.length - 1, Math.max(i1, clipHi - h.lo));

  const n = i1 - i0 + 1;
  const maxC = Math.max(...h.counts.slice(i0, i1 + 1)) || 1;
  const iw = width - padL - padR, ih = height - padT - padB;
  const bw = iw / n;
  const x = (idx) => padL + (idx - i0) * bw;
  const y = (c) => padT + ih - (c / maxC) * ih;

  host.innerHTML = "";
  host.classList.add("chart");
  const svg = mk("svg", { viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": opts.aria || "Distribution of simulated outcomes" });

  // y grid: share of games
  for (let g = 0; g <= 3; g++) {
    const c = (maxC / 3) * g;
    svg.append(mk("line", { class: "gridline", x1: padL, x2: width - padR, y1: y(c), y2: y(c) }));
    const t = mk("text", { x: padL - 6, y: y(c) + 3.5, "text-anchor": "end" });
    t.textContent = `${((c / total) * 100).toFixed(1)}%`;
    svg.append(t);
  }

  const bars = mk("g");
  for (let i = i0; i <= i1; i++) {
    const v = h.lo + i, c = h.counts[i];
    const fill = colorHi && splitAt != null && v >= splitAt ? colorHi : color;
    const bh = Math.max(c > 0 ? 1 : 0, padT + ih - y(c));
    const r = mk("rect", {
      x: x(i) + Math.min(1, bw * 0.12), y: padT + ih - bh,
      width: Math.max(0.6, bw - Math.min(2, bw * 0.24)), height: bh,
      fill, rx: Math.min(2, bw / 3),
    });
    r.dataset.v = v; r.dataset.c = c;
    bars.append(r);
  }
  svg.append(bars);
  svg.append(mk("line", { class: "ax", x1: padL, x2: width - padR, y1: padT + ih, y2: padT + ih }));

  // x ticks at round numbers
  const span = (h.lo + i1) - (h.lo + i0);
  const stepX = span <= 20 ? 5 : span <= 60 ? 10 : span <= 120 ? 20 : 40;
  for (let v = Math.ceil((h.lo + i0) / stepX) * stepX; v <= h.lo + i1; v += stepX) {
    const px = x(v - h.lo) + bw / 2;
    const t = mk("text", { x: px, y: height - 9, "text-anchor": "middle" });
    t.textContent = fmt(v);
    svg.append(t);
  }
  if (xLabel) {
    const t = mk("text", { x: padL + iw / 2, y: height - 0.5, "text-anchor": "middle", class: "lbl" });
    t.textContent = xLabel;
    svg.append(t);
  }

  for (const mk2 of markers) {
    const px = x(mk2.at - h.lo) + bw / 2;
    svg.append(mk("line", { x1: px, x2: px, y1: padT, y2: padT + ih, stroke: mk2.color || "var(--text-2)", "stroke-width": 2, "stroke-dasharray": mk2.dash || "4 3" }));
    if (mk2.label) {
      const t = mk("text", { x: px, y: padT - 1, "text-anchor": "middle", class: "val" });
      t.textContent = mk2.label;
      svg.append(t);
    }
  }

  host.append(svg);
  const tip = tipFor(host);
  svg.addEventListener("pointermove", (e) => {
    const r = svg.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * width;
    const idx = Math.round((px - padL) / bw - 0.5) + i0;
    if (idx < i0 || idx > i1) return tip.hide();
    const v = h.lo + idx, c = h.counts[idx];
    tip.show(`<b>${fmt(v)}</b> &middot; ${((c / total) * 100).toFixed(2)}% of ${label}`,
      ((x(idx) + bw / 2) / width) * r.width, ((y(c)) / height) * r.height);
  });
  svg.addEventListener("pointerleave", tip.hide);
  // distChart already holds the histogram, so a figure that owns its table does not have to
  // restate the data or the formatter to get one.
  attachTable(host, table, () => (table.rows
    ? tableFold(table.rows, { head: table.head, caption: table.caption })
    : distTable(h, { fmt: table.fmt ?? fmt, label: table.label ?? label, caption: table.caption })));
  return svg;
}

/** Horizontal bars, one row per item. Used for key factors and four-factor comparisons. */
export function barRows(host, items, opts = {}) {
  const { width = 540, rowH = 26, max = null, fmt = (v) => f2(v), colorOf = () => "var(--series-1)", signed = false, table } = opts;
  requireTableSpec("barRows", table);
  const height = items.length * rowH + 10;
  const labelW = opts.labelW ?? 168;
  const padR = 52;
  const iw = width - labelW - padR;
  const m = max ?? Math.max(...items.map((d) => Math.abs(d.value)), 1e-9);

  host.innerHTML = ""; host.classList.add("chart");
  const svg = mk("svg", { viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": opts.aria || "Comparison" });
  const zero = signed ? labelW + iw / 2 : labelW;

  if (signed) svg.append(mk("line", { class: "ax", x1: zero, x2: zero, y1: 4, y2: height - 6 }));

  items.forEach((d, i) => {
    const cy = i * rowH + rowH / 2 + 2;
    const t = mk("text", { x: labelW - 9, y: cy + 4, "text-anchor": "end", class: "lbl" });
    t.textContent = d.label;
    svg.append(t);
    const w = (Math.abs(d.value) / m) * (signed ? iw / 2 : iw);
    const neg = d.value < 0;
    svg.append(mk("rect", {
      x: signed && neg ? zero - w : zero, y: cy - 6, width: Math.max(1.5, w), height: 12,
      rx: 4, fill: colorOf(d, i),
    }));
    const vt = mk("text", { x: width - padR + 6, y: cy + 4, class: "val" });
    vt.textContent = fmt(d.value, d);
    svg.append(vt);
  });
  host.append(svg);
  attachTable(host, table, () => tableFold(table.rows, { head: table.head, caption: table.caption }));
  return svg;
}

/** A line with a crosshair, for calibration and trend plots. One axis, always. */
export function lineChart(host, series, opts = {}) {
  const {
    width = 560, height = 260, xDomain, yDomain, xLabel = "", yLabel = "",
    diagonal = false, fmtX = (v) => String(v), fmtY = (v) => String(v), tipOf = null,
    xTicks = 5, yTicks = 5, title = "", table,
  } = opts;
  requireTableSpec("lineChart", table);
  const padL = 46, padR = 14, padT = 12, padB = 34;
  const iw = width - padL - padR, ih = height - padT - padB;
  const [x0, x1] = xDomain, [y0, y1] = yDomain;
  const X = (v) => padL + ((v - x0) / (x1 - x0)) * iw;
  const Y = (v) => padT + ih - ((v - y0) / (y1 - y0)) * ih;

  host.innerHTML = ""; host.classList.add("chart");
  const svg = mk("svg", { viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": opts.aria || "Line chart" });

  for (let g = 0; g < yTicks; g++) {
    const v = y0 + ((y1 - y0) / (yTicks - 1)) * g;
    svg.append(mk("line", { class: "gridline", x1: padL, x2: width - padR, y1: Y(v), y2: Y(v) }));
    const t = mk("text", { x: padL - 7, y: Y(v) + 3.5, "text-anchor": "end" });
    t.textContent = fmtY(v);
    svg.append(t);
  }
  for (let g = 0; g < xTicks; g++) {
    const v = xTicks === 1 ? (x0 + x1) / 2 : x0 + ((x1 - x0) / (xTicks - 1)) * g;
    const t = mk("text", { x: X(v), y: height - 13, "text-anchor": "middle" });
    t.textContent = fmtX(v);
    svg.append(t);
  }
  if (title) {
    const t = mk("text", { x: padL, y: 9, class: "lbl", "text-anchor": "start" });
    t.textContent = title;
    svg.append(t);
  }
  if (xLabel) { const t = mk("text", { x: padL + iw / 2, y: height - 1, "text-anchor": "middle", class: "lbl" }); t.textContent = xLabel; svg.append(t); }
  if (yLabel) { const t = mk("text", { x: 11, y: padT + ih / 2, "text-anchor": "middle", class: "lbl", transform: `rotate(-90 11 ${padT + ih / 2})` }); t.textContent = yLabel; svg.append(t); }

  if (diagonal) {
    svg.append(mk("line", {
      x1: X(Math.max(x0, y0)), y1: Y(Math.max(x0, y0)), x2: X(Math.min(x1, y1)), y2: Y(Math.min(x1, y1)),
      stroke: "var(--text-3)", "stroke-width": 2, "stroke-dasharray": "5 4",
    }));
  }

  for (const s of series) {
    const pts = s.points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
    if (pts.length > 1) {
      svg.append(mk("path", {
        d: pts.map((p, i) => `${i ? "L" : "M"}${X(p.x).toFixed(2)},${Y(p.y).toFixed(2)}`).join(""),
        fill: "none", stroke: s.color, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round",
      }));
    }
    for (const p of pts) {
      svg.append(mk("circle", { cx: X(p.x), cy: Y(p.y), r: 4.5, fill: s.color, stroke: "var(--surface-1)", "stroke-width": 2 }));
    }
    if (pts.length && s.label && opts.directLabel !== false) {
      const last = pts[pts.length - 1];
      const t = mk("text", { x: Math.min(width - 4, X(last.x) + 8), y: Y(last.y) - 8, class: "val", fill: s.color });
      t.textContent = s.label;
      svg.append(t);
    }
  }

  host.append(svg);
  if (tipOf) {
    const tip = tipFor(host);
    const flat = series.flatMap((s) => s.points.map((p) => ({ ...p, s })));
    svg.addEventListener("pointermove", (e) => {
      const r = svg.getBoundingClientRect();
      const px = ((e.clientX - r.left) / r.width) * width, py = ((e.clientY - r.top) / r.height) * height;
      let best = null, bd = Infinity;
      for (const p of flat) {
        const d = (X(p.x) - px) ** 2 + (Y(p.y) - py) ** 2;
        if (d < bd) { bd = d; best = p; }
      }
      if (!best || bd > 2600) return tip.hide();
      tip.show(tipOf(best), (X(best.x) / width) * r.width, (Y(best.y) / height) * r.height);
    });
    svg.addEventListener("pointerleave", tip.hide);
  }
  attachTable(host, table, () => tableFold(table.rows, { head: table.head, caption: table.caption }));
  return svg;
}

/** A searchable team picker backed by a datalist, so it works without any JS framework. */
export function teamPicker(input, teams, onPick) {
  const id = `dl-${Math.random().toString(36).slice(2, 8)}`;
  const dl = document.createElement("datalist");
  dl.id = id;
  dl.innerHTML = teams.map((t) => `<option value="${esc(t.name)}"></option>`).join("");
  input.after(dl);
  input.setAttribute("list", id);
  input.autocomplete = "off";
  const byName = new Map(teams.map((t) => [t.name.toLowerCase(), t]));
  const resolve = () => {
    const q = input.value.trim().toLowerCase();
    if (!q) return null;
    if (byName.has(q)) return byName.get(q);
    return teams.find((t) => t.name.toLowerCase().startsWith(q))
      || teams.find((t) => (t.short || "").toLowerCase() === q)
      || teams.find((t) => t.name.toLowerCase().includes(q)) || null;
  };
  input.addEventListener("change", () => { const t = resolve(); if (t) { input.value = t.name; onPick(t); } });
  return { resolve };
}

/**
 * Let a whole table row open a link: give the `tr` `class="rowlink"` and `data-href`.
 *
 * The row is a convenience, never the only way in. Put a real `<a>` with the same href in the row
 * too, so the destination tabs, middle-clicks into a new tab, and is announced by a screen reader;
 * this only forwards a stray click to it. It stands aside for a click that already landed on a
 * link or button, for a text selection, and for the modifier keys that mean "open this somewhere
 * else", which the browser handles better than any handler could. Delegated from a host element,
 * so it survives the table being re-rendered underneath it.
 */
export function wireRowLinks(host) {
  if (!host || host.dataset.rowlinks) return;
  host.dataset.rowlinks = "1";
  host.addEventListener("click", (e) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (e.target.closest("a, button, input, select, label")) return;
    const tr = e.target.closest("tr.rowlink");
    if (!tr || !host.contains(tr) || !tr.dataset.href) return;
    if (String(window.getSelection() || "").length > 1) return;
    location.href = tr.dataset.href;
  });
}

/** Make a table sortable by clicking its headers. Numeric columns get numeric order. */
export function sortable(table) {
  const ths = [...table.tHead.rows[0].cells];
  ths.forEach((th, i) => {
    if (th.dataset.nosort != null) return;
    th.classList.add("sortable");
    th.tabIndex = 0;
    const go = () => {
      const dir = th.getAttribute("aria-sort") === "descending" ? 1 : -1;
      ths.forEach((o) => o.removeAttribute("aria-sort"));
      th.setAttribute("aria-sort", dir === -1 ? "descending" : "ascending");
      const body = table.tBodies[0];
      const rows = [...body.rows];
      const key = (tr) => {
        const c = tr.cells[i];
        const raw = c.dataset.sort ?? c.textContent;
        const n = parseFloat(String(raw).replace(/[^0-9.\-+eE]/g, ""));
        return Number.isFinite(n) && /[0-9]/.test(String(raw)) ? n : String(raw).toLowerCase();
      };
      rows.sort((a, b) => { const ka = key(a), kb = key(b); return ka < kb ? dir : ka > kb ? -dir : 0; });
      rows.forEach((r) => body.append(r));
    };
    th.onclick = go;
    th.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } };
  });
}

/** A table view for a chart, so no figure is colour-only. */
/**
 * The table view behind a distribution figure.
 *
 * The house rules in this file have always said "a table view behind every figure so nothing is
 * colour-only", and six figures did not have one: the margin, total and two score distributions
 * on the matchup page, the upset distribution on the bracket page, and the strengths bars on the
 * team page. A reader who cannot separate the two series, or who is on a screen reader, got the
 * aria summary and nothing else. Four of those six are distributions of exactly this shape, so
 * the table belongs here next to tableFold rather than copied into each page.
 *
 * Empty tails are trimmed on the same rule distChart uses, so the table covers the bars actually
 * drawn rather than a hundred rows of zero.
 */
export function distTable(h, { fmt = (v) => String(v), label = "games", caption = "Show the numbers" } = {}) {
  const total = h.counts.reduce((s, v) => s + v, 0) || 1;
  const floor = total * 0.00012;
  let i0 = 0, i1 = h.counts.length - 1;
  while (i0 < i1 && h.counts[i0] <= floor) i0++;
  while (i1 > i0 && h.counts[i1] <= floor) i1--;

  let run = 0;
  for (let i = 0; i < i0; i++) run += h.counts[i];
  const rows = [];
  for (let i = i0; i <= i1; i++) {
    const n = h.counts[i];
    run += n;
    // Empty bins are counted into the cumulative column and then left out of the table, because
    // the chart does not draw a bar for them either and a row is read as a thing that happened.
    // On the matchup page that put a row labelled "tie" in a table of 40,000 simulated games,
    // every one of which was played to a winner.
    if (n === 0) continue;
    rows.push([esc(fmt(h.lo + i)), n.toLocaleString(), pct(n / total, 2), pct(run / total, 1)]);
  }
  return tableFold(rows, { head: ["Value", label[0].toUpperCase() + label.slice(1), "Share", "Cumulative"], caption });
}

export function tableFold(rows, { head, caption = "Show the numbers" }) {
  return `<details class="tablefold"><summary>${esc(caption)}</summary>
    <div class="tablewrap"><table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div></details>`;
}
