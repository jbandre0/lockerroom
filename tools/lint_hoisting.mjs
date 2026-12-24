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
import { pathToFileURL } from "node:url";

const dir = path.resolve(import.meta.dirname, "../js/pages");

// The START of a top-level const or let. Deliberately not the whole declaration: the initialiser
// is examined separately, because it can span lines.
//
//   const sneaky = (
//     a,
//     b,
//   ) => a + b;
//
// The previous version required `const NAME = (...) =>` to match on ONE line, so the declaration
// above walked straight past the guard protecting a bug that has bitten this codebase five times.
// A detector with a hole in it is worse than no detector, because the passing message reads the
// same either way.
const DECL_START = /^(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(.*)$/;

/**
 * The text of a top-level declaration, from its first line to the end of the statement.
 *
 * "End of the statement" is the first `;` or the first line beginning a new top-level statement,
 * whichever comes first, counting brackets so that a `;` inside a function body or an object does
 * not end it early. Strings and comments are stripped first so that a bracket or a semicolon in a
 * template literal cannot throw the count off; this is a lint, not a parser, and stripping is
 * enough to make it honest about the shapes that actually appear in these files.
 */
export function statementAt(lines, i) {
  let depth = 0, out = [];
  for (let j = i; j < lines.length; j++) {
    const line = lines[j];
    if (j > i && depth === 0 && /^[A-Za-z_$}]/.test(line) && !/^(?:const|let|var)\b/.test(line)) break;
    const bare = strip(line);
    out.push(bare);
    for (const c of bare) {
      if ("([{".includes(c)) depth++;
      else if (")]}".includes(c)) depth--;
    }
    if (depth <= 0 && bare.includes(";")) break;
    if (j - i > 60) break;                       // a runaway is a bug in this lint, not a finding
  }
  return out.join("\n");
}

/** Line with string literals, template literals and comments blanked out. */
export function strip(line) {
  return line
    .replace(/\/\/.*$/, "")
    .replace(/'(?:\\.|[^'\\])*'/g, "''")
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/`(?:\\.|[^`\\])*`/g, "``");
}

/**
 * Is this declaration bound to a function, as opposed to merely containing one?
 *
 * The distinction matters and a plain /=>/ search gets it wrong. js/pages/rankings.js holds a
 * `const VIEWS = { core: [ ["Team", (t) => teamChip(t)] ... ] }`: an object full of arrows, and
 * perfectly safe, because it is data. What is unsafe is a HELPER bound to a const, which is what
 * CLAUDE.md actually forbids. So the test is whether the arrow belongs to the declaration itself
 * rather than to something nested inside it: an `=>` at bracket depth zero, or an initialiser
 * that simply opens with `function`.
 */
export function boundToFunction(stmt) {
  const init = stmt.slice(stmt.indexOf("=") + 1).trim();
  if (/^(?:async\s+)?function\b/.test(init)) return true;
  if (init.startsWith("{") || init.startsWith("[")) return false;   // object or array literal
  let depth = 0;
  for (let i = 0; i < init.length; i++) {
    const c = init[i];
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (c === "=" && init[i + 1] === ">" && depth === 0) return true;
  }
  return false;
}

/** Every bad declaration in one page module's source. Exported so tests can drive it directly. */
export function problemsIn(file, src) {
  const lines = src.split("\n");
  const out = [];
  lines.forEach((line, i) => {
    const m = DECL_START.exec(line);
    if (!m) return;
    const [, name] = m;
    if (boundToFunction(statementAt(lines, i))) {
      out.push(`${file}:${i + 1} declares the helper ${name} as a const`);
    }
  });
  return out;
}

const problems = [];
for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".js"))) {
  problems.push(...problemsIn(`js/pages/${file}`, fs.readFileSync(path.join(dir, file), "utf8")));
}

// Only when run as a command. The test imports the helpers above and must not trip the exit.
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (!isMain) { /* imported for testing */ } else if (problems.length) {
  console.error("Hoisting problems - rewrite these as `function name() {}`:\n");
  for (const p of problems) console.error(`  ${p}`);
  console.error("\nA page module hands control to the renderer at its top-level await, so a const "
    + "anywhere below that is not ready yet. `function` is hoisted and always is.");
  process.exit(1);
}
console.log("js/pages: every top-level helper is a hoisted function declaration.");
