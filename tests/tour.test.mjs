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

test("every step is renderable and the important ones point somewhere real", () => {
  const steps = [...src.matchAll(/\{\s*\n\s*title: `?"?([^"`\n]+)/g)].length;
  assert.ok(steps >= 5, `expected a real tour, found ${steps} steps`);
  // A step that names a page must name one the nav actually has.
  const pages = fs.readFileSync(path.join(ROOT, "js/ui.js"), "utf8");
  for (const m of src.matchAll(/page:\s*"([^"]+)"/g)) {
    assert.ok(pages.includes(`"${m[1]}"`), `step points at ${m[1]}, which is not in PAGES`);
  }
  // And a step's selector must be one the nav can satisfy.
  for (const m of src.matchAll(/at:\s*"\.nav a\[href='([^']+)'\]"/g)) {
    assert.ok(pages.includes(`"${m[1]}"`), `step highlights ${m[1]}, which is not in the nav`);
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
