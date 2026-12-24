// The first-visit tour. These are the things that are easy to get wrong and invisible when they
// are: the storage contract, and whether every step can actually be rendered.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const src = fs.readFileSync(path.join(ROOT, "js/tour.js"), "utf8");

test("the two storage keys do different jobs", () => {
  // localStorage is the reader's answer and outlives the visit; sessionStorage is only "already
  // shown in this tab". Swapping them would either nag forever or silence the tour after one
  // visit without anyone asking for that.
  assert.match(src, /localStorage\.getItem\(DONE\)/, "the permanent answer must come from localStorage");
  assert.match(src, /localStorage\.setItem\(DONE, "1"\)/, "ticking the box must write to localStorage");
  assert.match(src, /sessionStorage\.getItem\(SEEN\)/, "the once-per-visit check must use sessionStorage");
  assert.ok(!/sessionStorage\.(get|set)Item\(DONE/.test(src), "the permanent answer must not live in sessionStorage");
  assert.ok(!/localStorage\.(get|set)Item\(SEEN/.test(src), "the per-visit flag must not live in localStorage");
});

test("blocked storage silences the tour rather than breaking the page", () => {
  // Private browsing can throw on any storage access. A tour is not worth a blank page, and a
  // tour that cannot remember a no must not ask twice.
  const guards = src.match(/try\s*\{/g) || [];
  assert.ok(guards.length >= 3, `every storage access should be guarded; found ${guards.length} try blocks`);
  assert.match(src, /catch\s*\{\s*return false;\s*\}/, "a storage failure should mean: do not show it");
});

test("the tour covers the entire site", () => {
  // This is the condition the tour opens once per visit rather than once per page load: if it
  // only covered some of the site, a reader who dismissed it would never be shown the rest.
  // So coverage is asserted here instead of being a claim in a commit message. Adding an eighth
  // page without a step for it fails this test, which is the point.
  const pages = fs.readdirSync(ROOT).filter((f) => f.endsWith(".html"));
  const covered = new Set([...src.matchAll(/page:\s*"([^"]+)"/g)].map((m) => m[1]));
  const missing = pages.filter((f) => !covered.has(f));
  assert.deepStrictEqual(missing, [], `pages the tour never mentions: ${missing.join(", ")}`);
  // And nothing claims to cover a page that is not there.
  const ghosts = [...covered].filter((f) => !pages.includes(f));
  assert.deepStrictEqual(ghosts, [], `tour points at pages that do not exist: ${ghosts.join(", ")}`);
});

test("every step is renderable and the important ones point somewhere real", () => {
  const steps = [...src.matchAll(/\{\s*\n\s*title: `?"?([^"`\n]+)/g)].length;
  assert.ok(steps >= 5, `expected a real tour, found ${steps} steps`);
  // A step may point at any real page. team.html is deliberately one of them and deliberately
  // not in the nav: you reach a team by clicking its name, which is what that step says.
  const files = fs.readdirSync(ROOT).filter((f) => f.endsWith(".html"));
  for (const m of src.matchAll(/page:\s*"([^"]+)"/g)) {
    assert.ok(files.includes(m[1]), `step points at ${m[1]}, which is not a page`);
  }
  // A step that rings a nav link, though, must ring one the nav really has.
  const ui = fs.readFileSync(path.join(ROOT, "js/ui.js"), "utf8");
  const nav = [...ui.matchAll(/\["([a-z0-9]+\.html)",/g)].map((m) => m[1]);
  for (const m of src.matchAll(/at:\s*"\.nav a\[href='([^']+)'\]"/g)) {
    assert.ok(nav.includes(m[1]), `step rings a nav link for ${m[1]}, which is not in PAGES`);
  }
});

test("a hidden element in the tour is actually hidden", () => {
  // The `hidden` attribute is how the tour hides its "Go to this page" link, but an author
  // `display` rule beats the user agent's [hidden] { display: none }, so the link showed on the
  // last step, which points at no page. Property said hidden, screen said otherwise.
  const css = fs.readFileSync(path.join(ROOT, "css/app.css"), "utf8");
  for (const m of css.matchAll(/^\.(tour-[a-z]+)\s*\{[^}]*\bdisplay:/gm)) {
    const sel = m[1];
    if (!new RegExp(`\\.${sel}\\[hidden\\]`).test(css) && new RegExp(`\\.${sel}[^]*?hidden`).test(src)) {
      assert.fail(`.${sel} sets display and the tour hides it with [hidden]; add .${sel}[hidden] { display: none }`);
    }
  }
});

test("it can be closed without a mouse", () => {
  assert.match(src, /e\.key === "Escape"/, "Escape must close it");
  assert.match(src, /e\.key !== "Tab"/, "focus has to be kept inside the dialog");
  assert.match(src, /aria-modal="true"/, "it is a modal and should say so");
  assert.match(src, /aria-labelledby="tourTitle"/, "the dialog needs an accessible name");
});

test("the footer can always reopen it, even once it is switched off", () => {
  // Otherwise ticking the box is a one-way door, and the only way back is clearing site data.
  const ui = fs.readFileSync(path.join(ROOT, "js/ui.js"), "utf8");
  assert.match(ui, /id="tourBtn"/, "the footer needs a way back in");
  assert.match(ui, /#tourBtn"\)\.onclick = startTour/, "and it must call startTour, not maybeStartTour");
});
