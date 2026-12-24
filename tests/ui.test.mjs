// The house rule that a table view sits behind every figure, enforced rather than written down.
//
// js/ui.js used to state the rule in a comment, and six figures broke it. Checking it from
// outside does not work (the reasoning is in tools/doctor.mjs), so the chart helpers now take
// the table as an argument and throw without one. These tests hold that door shut: they call the
// helpers with no DOM at all, which is enough, because the check runs before any drawing.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { distChart, barRows, lineChart } from "../js/ui.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const pageSrc = () => fs.readdirSync(path.join(ROOT, "js/pages"))
  .filter((f) => f.endsWith(".js"))
  .map((f) => [f, fs.readFileSync(path.join(ROOT, "js/pages", f), "utf8")]);

const HIST = { lo: 0, counts: [1, 2, 3] };
const ITEMS = [{ label: "a", value: 1 }];
const SERIES = [{ label: "s", color: "red", points: [{ x: 0, y: 0 }] }];
const LINE_OPTS = { xDomain: [0, 1], yDomain: [0, 1] };

// Each helper, and a call that should be rejected before it touches the DOM.
const CALLS = [
  ["distChart", (table) => distChart(null, HIST, { table })],
  ["barRows", (table) => barRows(null, ITEMS, { table })],
  ["lineChart", (table) => lineChart(null, SERIES, { ...LINE_OPTS, table })],
];

test("a figure cannot be drawn without saying where its table is", () => {
  for (const [name, call] of CALLS) {
    assert.throws(() => call(undefined), /needs a table view/, `${name} accepted no table`);
    assert.throws(() => call(null), /needs a table view/, `${name} accepted a null table`);
  }
});

test("the table spec has to name exactly one home for the table", () => {
  for (const [name, call] of CALLS) {
    assert.throws(() => call({}), /exactly one of/, `${name} accepted an empty spec`);
    assert.throws(() => call({ into: {}, sharedWith: {} }), /exactly one of/,
      `${name} accepted both into and sharedWith`);
  }
});

test("an exemption has to carry a reason worth reading", () => {
  // The escape hatch exists so the check does not get deleted by the first person it
  // inconveniences. It costs a sentence, which is the point.
  for (const [name, call] of CALLS) {
    assert.throws(() => call({ none: "no" }), /reason worth reading/, `${name} took a token excuse`);
  }
  // A real reason gets through, and draws nothing, since there is no DOM here.
  assert.throws(() => distChart(null, HIST, { table: { none: "decorative sparkline, no data to read" } }),
    (e) => !/table/.test(e.message), "a reasoned exemption should pass the table check");
});

test("no figure on the site claims an exemption", () => {
  // If this count ever moves, somebody decided a figure may be colour-only. That should be a
  // deliberate, visible change with a reason attached, not a drift.
  const claiming = [];
  for (const [file, src] of pageSrc()) {
    for (const m of src.matchAll(/table:\s*\{\s*none:\s*["'`]([^"'`]*)/g)) claiming.push(`${file}: ${m[1]}`);
  }
  assert.deepStrictEqual(claiming, [], `figures claiming no table view:\n  ${claiming.join("\n  ")}`);
});

test("every chart call on every page passes a table", () => {
  // Belt and braces over the runtime throw: a chart on a branch nobody exercised in a browser
  // would still ship, and this catches that at `npm test` instead.
  const missing = [];
  for (const [file, src] of pageSrc()) {
    for (const m of src.matchAll(/\b(distChart|barRows|lineChart)\(/g)) {
      const open = src.indexOf("(", m.index + m[0].length - 1);
      let depth = 0, end = open;
      for (; end < src.length; end++) {
        const c = src[end];
        if (c === "(" || c === "{" || c === "[") depth++;
        else if (c === ")" || c === "}" || c === "]") { depth--; if (depth === 0) break; }
      }
      const call = src.slice(open, end + 1);
      // `table,` is the shorthand a page uses when it forwards a caller's spec through a helper.
      if (!/\btable\s*:/.test(call) && !/\btable\s*,/.test(call)) {
        missing.push(`${file}: ${m[1]} near ${src.slice(0, m.index).split("\n").length}`);
      }
    }
  }
  assert.deepStrictEqual(missing, [], `chart calls with no table:\n  ${missing.join("\n  ")}`);
});
