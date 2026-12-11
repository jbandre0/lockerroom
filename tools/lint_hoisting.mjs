// A tiny guard against one specific bug that has bitten this codebase five times.
//
// Every page module does its work at the top level with `await`, which means the module body has
// NOT finished running when render() is called. A helper written as `const f = () => ...` below
// that call is in its temporal dead zone at that moment, and the page dies with
// "Cannot access 'f' before initialization". Written as `function f() {}` it is hoisted and works.
//
// This used to check only whether a helper was USED on a line above its own declaration, which is
// the wrong test and let the fifth one through: the call that kills the page is the top-level
// `layout()` near the top of the file, and the helper it reaches is declared a hundred lines
// further down, so nothing is textually out of order. What matters is the ORDER OF EXECUTION. The
// module runs its top-level statements in order and `await` hands control to the renderer in the
// middle of them, so every const declared after that point is still empty.
//
// So the rule is the one CLAUDE.md states, enforced literally: in js/pages/*.js, a top-level const
// or let bound to a function is an error, full stop. A narrower rule was tried and is what let the
// fifth one through. Deciding whether a particular const is safe means knowing whether any call
// above it can reach it, directly or through a callback, which is whole-program analysis; a
// `function` declaration is safe unconditionally and costs four characters.
//
//   node tools/lint_hoisting.mjs

import fs from "node:fs";
import path from "node:path";

const dir = path.resolve(import.meta.dirname, "../js/pages");
const problems = [];

// A top-level const or let bound to an arrow or a function expression.
const DECL = /^(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>|^(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?function\b/;

for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".js"))) {
  const lines = fs.readFileSync(path.join(dir, file), "utf8").split("\n");

  const declared = new Map();
  lines.forEach((line, i) => {
    const m = DECL.exec(line);
    if (m) declared.set(m[1] || m[2], i + 1);
  });

  for (const [name, declLine] of declared) {
    problems.push(`js/pages/${file}:${declLine} declares the helper ${name} as a const`);
  }
}

if (problems.length) {
  console.error("Hoisting problems - rewrite these as `function name() {}`:\n");
  for (const p of problems) console.error(`  ${p}`);
  console.error("\nA page module hands control to the renderer at its top-level await, so a const "
    + "anywhere below that is not ready yet. `function` is hoisted and always is.");
  process.exit(1);
}
console.log("js/pages: every top-level helper is a hoisted function declaration.");
