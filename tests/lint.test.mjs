// Tests for tools/lint_hoisting.mjs.
//
// This lint guards the bug that has broken four pages: a helper written as `const f = () => ...`
// in a module that hands control to the renderer at a top-level `await` is still in its temporal
// dead zone when the page draws. The lint is therefore load-bearing, and it had a hole: its
// pattern required the whole declaration on one line, so a helper written across lines walked
// straight past it and the run still printed the reassuring message.
//
// A detector nobody tests is a detector nobody can trust, so these drive it directly.

import test from "node:test";
import assert from "node:assert/strict";
import { problemsIn, boundToFunction, statementAt } from "../tools/lint_hoisting.mjs";

const flags = (src) => problemsIn("f.js", src).length > 0;

test("it catches every shape of a helper bound to a const", () => {
  const bad = {
    "single-line arrow": "const f = (a) => a;",
    "bare parameter": "const f = x => x;",
    "async arrow": "const f = async (a) => a;",
    "function expression": "const f = function (a) { return a; };",
    "async function expression": "const f = async function (a) { return a; };",
    "arrow with a callback default": "const f = (cb = () => {}) => cb();",
    "let instead of const": "let f = (a) => a;",
    // The one that got through. Everything above was already caught; this is the regression.
    "arrow split across lines": "const sneaky = (\n  a,\n  b,\n) => a + b;",
    "function expression split across lines": "const g = function (\n  a,\n) {\n  return a;\n};",
  };
  for (const [what, src] of Object.entries(bad)) {
    assert.ok(flags(src), `should have been flagged: ${what}`);
  }
});

test("it leaves data alone, even data made of arrows", () => {
  // js/pages/rankings.js really does hold a `const VIEWS = { core: [["Team", (t) => chip(t)]] }`.
  // It is an object, it is safe, and a plain search for "=>" condemns it. The rule is about a
  // helper BOUND to a const, not about a const that happens to contain functions.
  const fine = {
    "object of arrows": 'const V = {\n  core: [["Team", (t) => t.name]],\n  off: [["Pts", (t) => t.p]],\n};',
    "array of arrows": "const R = [(t) => t, (t) => t];",
    "result of a map": "const rows = [1, 2].map((x) => x * 2);",
    "a string that looks like an arrow": 'const s = "a => b";',
    "a template holding an arrow": "const s = `a => b`;",
    "a plain value": "const n = 42;",
    "a hoisted declaration": "function f(a) { return a; }",
    "an indented inner const": "function outer() {\n  const inner = (a) => a;\n  return inner;\n}",
  };
  for (const [what, src] of Object.entries(fine)) {
    assert.ok(!flags(src), `should NOT have been flagged: ${what}`);
  }
});

test("it reports the line the declaration starts on", () => {
  const src = "// a\n// b\nconst f = (\n  a,\n) => a;\n";
  assert.deepStrictEqual(problemsIn("p.js", src), ["p.js:3 declares the helper f as a const"]);
});

test("brackets and semicolons inside strings do not end a statement early", () => {
  // statementAt counts brackets to find the end of a declaration. A `;` or a `)` inside a string
  // or a template would throw that count off and could hide the arrow that follows it.
  assert.ok(flags('const f = (\n  a = ");",\n) => a;'));
  assert.strictEqual(strip_(`const s = "a;b";`), 'const s = "";');
  function strip_(l) { return l.replace(/\/\/.*$/, "").replace(/'(?:\\.|[^'\\])*'/g, "''").replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/`(?:\\.|[^`\\])*`/g, "``"); }
});

test("boundToFunction and statementAt agree on the real page modules", async () => {
  // Belt and braces: whatever the unit cases say, the shipped pages must be clean, which is the
  // same thing `npm test` asserts by running the lint as a command.
  const fs = await import("node:fs");
  const path = await import("node:path");
  const dir = path.resolve(import.meta.dirname, "../js/pages");
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".js"))) {
    const found = problemsIn(`js/pages/${f}`, fs.readFileSync(path.join(dir, f), "utf8"));
    assert.deepStrictEqual(found, [], `${f} has a helper bound to a const`);
  }
});

test("the exported helpers behave as the lint describes them", () => {
  assert.ok(boundToFunction("const f = (a) => a;"));
  assert.ok(!boundToFunction("const f = { a: (x) => x };"));
  assert.strictEqual(statementAt(["const f = (", "  a,", ") => a;", "const g = 1;"], 0),
    "const f = (\n  a,\n) => a;");
});
