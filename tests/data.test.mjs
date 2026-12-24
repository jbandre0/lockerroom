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

test("the documented rebuild command reproduces the published accuracy file", () => {
  // data/accuracy.json was built at --sims 1200 while the tool's default is 1500, and the README
  // gave the command without the flag. Following the documented rebuild would therefore move
  // every figure on the Accuracy page a little, with nothing on the page or in the file saying a
  // different command had been run. The file records the count; the README now passes it; this
  // asserts the two still agree, in either direction.
  const acc = read("data/accuracy.json");
  const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
  const m = readme.match(/node tools\/backtest\.mjs\s+(\d{4})(?:\s+--sims\s+(\d+))?/);
  assert.ok(m, "README must document how to rebuild data/accuracy.json");

  const documented = m[2] ? Number(m[2]) : null;
  assert.ok(documented !== null,
    `README runs backtest without --sims, so it would use the tool default, not the ${acc.sims} that built the file`);
  assert.strictEqual(documented, acc.sims,
    `README says --sims ${documented}; data/accuracy.json was built at ${acc.sims}`);
  assert.strictEqual(Number(m[1]), Number(acc.season), "README rebuilds a different season than the file holds");
});

test("the high-confidence claim is read against the probability the model actually stated", () => {
  // The page compared the observed upset rate in the "80%+ sure" bucket against a flat 20%. The
  // average stated probability in that bucket is far above 80, so 20% was never the prediction
  // the model made for itself. Both the figure and the baseline have to be on file.
  const acc = read("data/accuracy.json");
  const H = acc.highConfidence;
  assert.ok(typeof H.said === "number" && typeof H.expected === "number",
    "accuracy.json must carry the stated probability, not just the outcome");
  assert.ok(H.said >= 0.8, `the 80%+ bucket cannot average below 80%, got ${H.said}`);
  assert.ok(Math.abs(H.expected - (1 - H.said)) < 1e-9, "expected upsets must be 1 minus the stated probability");

  // And the bucket agrees with the calibration table it is drawn from.
  const hi = acc.calibration.filter((b) => b.lo >= 80);
  const n = hi.reduce((s, b) => s + b.n, 0);
  assert.strictEqual(n, H.n, `calibration bins above 80 hold ${n} games, highConfidence says ${H.n}`);
  const said = hi.reduce((s, b) => s + b.said * b.n, 0) / n;
  assert.ok(Math.abs(said - H.said) < 1e-6, `bucket-weighted stated probability ${said} against ${H.said}`);
});

test("the overtime rate on file is measured, not left out", () => {
  // tools/endgame.mjs used to print that the real rate was not measurable because the feed
  // "carries final scores, not periods". Every scoreboard row carries status.period; it was never
  // read. If the periods file is present the comparison must actually be made.
  const eg = read("data/endgame.json");
  if (!exists("data/raw/2026-periods.json")) return;
  assert.ok(typeof eg.realOvertimeRate === "number" && eg.realOvertimeRate > 0,
    "endgame.json must carry the measured real overtime rate when the periods file exists");
  assert.ok(eg.realOvertimeRate > eg.simOvertimeRate,
    "the engine is known to under-produce overtime; if that flipped, say so on the accuracy page");
  assert.ok(eg.realOvertimeKnown > 0.95 * eg.realGames,
    `period counts cover only ${eg.realOvertimeKnown} of ${eg.realGames} games; too thin to quote`);
});

test("the refusals argued from a slope have that slope on file", () => {
  // Two numbers justified two deliberate refusals and neither had ever been run: that strong
  // reversion drags the slope to 1.39, and that the turnover correction pushes it to 1.05.
  // tools/separation.mjs --variants measures both. A refusal with no measurement behind it is
  // exactly what this project says it does not do.
  const sep = read("data/separation.json");
  if (!sep.variants) return;                       // built without --variants; nothing to check
  const V = sep.variants;
  for (const k of ["baseline", "revert55", "revert95", "tovCorrected"]) {
    assert.ok(V[k] && typeof V[k].slope === "number", `separation.json is missing the ${k} variant`);
  }
  // The measured finding, pinned because it contradicts what the site used to say: stronger
  // reversion costs slope and does NOT buy back the blowout band. If somebody makes the band move,
  // this fails and the accuracy page needs rewriting rather than this test loosening.
  assert.ok(V.revert95.slope > V.revert55.slope,
    "stronger reversion should cost slope; if it does not, the refusal needs re-arguing");
  assert.ok(Math.abs(V.revert95.blowoutSim - V.revert55.blowoutSim) < 0.02,
    `reversion moved the blowout band from ${V.revert55.blowoutSim} to ${V.revert95.blowoutSim}; `
    + "the accuracy page says no setting buys the chart, so update the page, not this bound");
});

test("the published accuracy was measured on the model that is actually shipping", () => {
  // THE DEFECT THIS PINS, because it already happened and nothing caught it. data/accuracy.json
  // was built before tools/dispersion.mjs --write put `gain.stl` into data/calibration.json and
  // was never rebuilt. The steal input narrowed, the engine got slightly less confident, and the
  // site went on publishing an out-of-sample record belonging to a model that no longer existed:
  // 873 predictions at 80%+ where the shipping model makes 748, and a 90-100% bucket of 289
  // against 221. Every figure on the Accuracy page was off by a little, in a direction nobody
  // had chosen, and a stale file looks exactly like a fresh one.
  //
  // Rebuilding is `node tools/backtest.mjs 2026 --sims 1200`, which takes a couple of minutes.
  const acc = read("data/accuracy.json");
  const cal = read("data/calibration.json");

  assert.ok(acc.calibration_used,
    "accuracy.json predates the fingerprint; rebuild it so it records what it measured");

  assert.strictEqual(acc.calibration_used.built, cal.built ?? null,
    "data/calibration.json has been rebuilt since the backtest ran; the Accuracy page is stale");

  const round = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, Number(v.toFixed(9))]));
  assert.deepStrictEqual(acc.calibration_used.gain, round(cal.gain),
    "the spread corrections changed after the backtest; re-run it or the accuracy claims are not this model's");
  assert.deepStrictEqual(acc.calibration_used.mu, round(cal.mu),
    "the spread-correction centres changed after the backtest; re-run it");
});
