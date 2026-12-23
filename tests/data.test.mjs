// Tests for the built data files themselves, and for the two pipeline rules that keep them honest.
//
// These do not test the model. They test that what the site is handed describes games that were
// actually played, and that one tool's fit cannot quietly delete another's. Both of those shipped
// broken: the home page announced a season running through a date on which nothing had been
// played, and the documented rebuild order removed a correction the accuracy page claimed was
// applied.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8"));
const exists = (p) => fs.existsSync(path.join(ROOT, p));
const idx = read("data/index.json");

test("no season claims to have been played past its last real game", () => {
  // ESPN flags cancelled and postponed games `final` with a 0-0 score and no box score. There are
  // seven in the 2026-27 feed. tools/build_site_data.mjs filtered on `pts != null`, which lets all
  // seven through because 0 is not null, and `lastDate` was then read off the last element of the
  // array rather than the largest date, so one cancelled game dated 16 days into the future became
  // the season's headline "through" date on the home page.
  for (const s of idx.seasons) {
    const gamesPath = `data/raw/${s.id}-games.json`;
    if (!exists(gamesPath)) continue;
    const { games } = read(gamesPath);
    const box = exists(`data/raw/${s.id}-box.json`) ? read(`data/raw/${s.id}-box.json`) : null;
    const known = new Set(read(`data/seasons/${s.id}.json`).teams.map((t) => t.id));
    const played = games.filter((g) => g.final && box?.[g.id]
      && known.has(g.home.id) && known.has(g.away.id));
    const truly = played.reduce((m, g) => (m === null || g.date > m ? g.date : m), null);
    assert.equal(s.lastDate, truly,
      `season ${s.id}: index says the season ran through ${s.lastDate}, the last played game is ${truly}`);
  }
});

test("nothing the site calls a result is a 0-0 game", () => {
  for (const s of idx.seasons) {
    const p = `data/seasons/${s.id}-schedule.json`;
    if (!exists(p)) continue;
    const { recent } = read(p);
    const zeros = recent.filter((g) => g.hp === 0 && g.ap === 0);
    assert.deepEqual(zeros, [],
      `season ${s.id}: ${zeros.length} cancelled games are being shown as results`);
    // and the list really is the most recent games, in date order
    const dates = recent.map((g) => g.date);
    assert.deepEqual(dates, dates.slice().sort().reverse(),
      `season ${s.id}: the recent list is not in date order, so "the last N games" is not what it is`);
  }
});

test("the home-court figure on file says where it came from", () => {
  // The home page captions this number. It may only read "fitted, not assumed" when this season
  // fitted it; a season too thin to separate home court from schedule carries the prior's figure.
  for (const s of idx.seasons) {
    assert.ok(s.hfaSource, `season ${s.id} does not record where its home-court figure came from`);
    if (s.hfaSource === "fitted") continue;
    const from = idx.seasons.find((x) => String(x.season) === String(s.hfaSource));
    assert.ok(from, `season ${s.id} carries a figure from ${s.hfaSource}, which is not on file`);
    assert.ok(Math.abs(s.hfa - from.hfa) < 1e-9,
      `season ${s.id} says it carried ${from.hfaSource === "fitted" ? "" : ""}${s.hfaSource}'s figure but the two differ`);
  }
});

test("calibrate and dispersion write different keys of the same file", () => {
  // They fit two different things: `corr` is the level correction and `gain`/`mu` are the spread
  // correction. tools/calibrate.mjs used to build a fresh object and so deleted `gain` and `mu`,
  // which meant following README.md's rebuild order dropped the steal correction while the
  // accuracy page went on claiming it was applied.
  const src = fs.readFileSync(path.join(ROOT, "tools/calibrate.mjs"), "utf8");
  assert.ok(/gain,\s*mu,/.test(src) || /gain\b[\s\S]{0,40}\bmu\b/.test(src),
    "tools/calibrate.mjs must carry gain and mu forward, not drop them");
  assert.ok(src.includes('readFileSync("data/calibration.json"'),
    "tools/calibrate.mjs must read the calibration it is about to replace");

  const cal = read("data/calibration.json");
  assert.ok(cal.gain && cal.mu, "the calibration on file should carry both spread-correction keys");
  for (const k of Object.keys(cal.gain)) {
    assert.ok(Number.isFinite(cal.mu[k]), `gain ${k} has no mean to pivot around`);
  }
});

test("the dispersion measurement does not read its own last answer", () => {
  // The bug: the tool read the input spread AFTER its own stored gain, judged `correctable` on
  // that, and so declared every knob it had just corrected "input too narrow" and deleted the
  // correction on the next --write. The run after that put it back. Measured on 2025-26 the two
  // readings are 1.157 and 0.661, which is 1.06 against 0.61 of true skill: one side of the gate,
  // then the other.
  const src = fs.readFileSync(path.join(ROOT, "tools/dispersion.mjs"), "utf8");
  assert.ok(src.includes("rowsRaw"),
    "tools/dispersion.mjs must measure the input spread on rows with any stored gain removed");
  assert.ok(/inputRatio\s*=\s*sdInput\s*\/\s*sdTrue/.test(src),
    "input/true must be computed from the ungained input spread");
  assert.ok(/engineGain\s*=\s*sdSim\s*\/\s*sdFed/.test(src),
    "the engine's gain must be computed from the column as fed, which is what produced sdSim");
  assert.ok(/cal\.gain\[knob\]\s*=\s*prior\s*\/\s*o\.netRatio/.test(src),
    "a new gain must be composed against the end-to-end ratio, or the second run overshoots");

  const D = read("data/dispersion.json");
  const cal = read("data/calibration.json");
  for (const knob of Object.keys(cal.gain)) {
    const o = D.knobs[knob];
    if (!o) continue;
    assert.equal(o.correctable, true,
      `${knob} carries a gain but the current measurement calls it "${o.verdict}", so the next `
      + "--write would delete it; the diagnosis and the correction on file must agree");
  }
});
