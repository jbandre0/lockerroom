// A tiny guard against one specific bug that has bitten this codebase three times.
//
// Every page module does its work at the top level with `await`, which means the module body has
// NOT finished running when render() is called. A helper written as `const f = () => ...` below
// render() is in its temporal dead zone at that moment, and the page dies with
// "Cannot access 'f' before initialization". Written as `function f() {}` it is hoisted and works.
//
// So: in js/pages/*.js, a top-level const arrow function that is referenced earlier in the file
// than it is declared is an error. Say so, with the line numbers.
//
//   node tools/lint_hoisting.mjs

import fs from "node:fs";
import path from "node:path";

const dir = path.resolve(import.meta.dirname, "../js/pages");
const problems = [];

for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".js"))) {
  const src = fs.readFileSync(path.join(dir, file), "utf8");
  const lines = src.split("\n");
  // top-level (column zero) const/let bound to a function
  const declared = new Map();
  lines.forEach((line, i) => {
    const m = /^(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>|^(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?function\b/.exec(line);
    if (m) declared.set(m[1] || m[2], i + 1);
  });
  for (const [name, declLine] of declared) {
    const use = new RegExp(`\\b${name}\\s*\\(`);
    for (let i = 0; i < declLine - 1; i++) {
      // skip comments and the declaration itself
      const l = lines[i];
      if (/^\s*(\/\/|\*|\/\*)/.test(l)) continue;
      if (use.test(l)) {
        problems.push(`js/pages/${file}:${i + 1} uses ${name}(), declared as a const at line ${declLine}`);
        break;
      }
    }
  }
}

if (problems.length) {
  console.error("Hoisting problems - rewrite these as `function name() {}`:\n");
  for (const p of problems) console.error(`  ${p}`);
  console.error("\nA page module runs top-level await, so a const declared below the call is not ready yet.");
  process.exit(1);
}
console.log(`js/pages: no top-level const helper is used before it is declared.`);
