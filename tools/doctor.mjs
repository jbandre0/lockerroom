// Is anything on this site describing something that is no longer true?
//
//   node tools/doctor.mjs                 report, exit 1 on a problem
//   node tools/doctor.mjs --quiet         only the problems
//   node tools/doctor.mjs --root DIR      check a copy of the tree instead of this one
//
// This exists because of one specific failure that nobody could have seen. data/accuracy.json was
// built, then tools/dispersion.mjs --write narrowed the steal input in data/calibration.json, and
// the accuracy file was never rebuilt. For weeks the Accuracy page published an out-of-sample
// record belonging to a model that had stopped existing. Nothing was broken, no test failed, no
// page threw: a stale artifact is valid JSON with a plausible date on it, and the only way to
// notice was to re-run a two-minute backtest and compare by hand.
//
// The same shape of mistake is available everywhere else in data/. Every artifact here is derived
// from some other file, and any of those can move afterwards. So:
//
//   FRESHNESS   Every tool that writes an artifact records the SHA-256 of what it read
//               (tools/lib/provenance.mjs). The doctor re-hashes and reports what has moved.
//               An artifact written before stamping existed is reported as unstamped rather than
//               as broken, because "I cannot tell" and "it is wrong" are different answers.
//
//   AGREEMENT   Checks that need no stamp, because one file copies a value out of another. These
//               cover the artifacts that cannot simply be rebuilt to get a stamp: re-running
//               tools/calibrate.mjs refits the model and would move every published number, so
//               data/calibration.json is checked by what it carries rather than by a hash.
//
//   HOUSE RULES The rules js/ui.js states about charts. It has claimed for a long time that a
//               table view sits behind every figure so that nothing is colour-only, while six
//               figures had no table at all. A rule written in a comment is a wish.
//
// What this does NOT do is re-run anything or check whether a number is CORRECT. It checks that
// the files agree with each other and with what they claim about themselves. Correctness is what
// npm test and the measurement tools are for.

import fs from "node:fs";
import path from "node:path";
import { verify, isFresh, ROOT as REPO } from "./lib/provenance.mjs";

const QUIET = process.argv.includes("--quiet");
// --root lets tests drive this over a throwaway copy. Without it the suite would have to mutate
// the real data/ to prove the detector fires, and `node --test` runs files in parallel, so a
// sibling test reading data/calibration.json mid-mutation would fail for no reason.
const rootArg = process.argv.indexOf("--root");
const ROOT = rootArg > -1 ? path.resolve(process.argv[rootArg + 1]) : REPO;
const rel = (p) => path.join(ROOT, p);
const exists = (p) => fs.existsSync(rel(p));
const read = (p) => JSON.parse(fs.readFileSync(rel(p), "utf8"));

const problems = [], notes = [], fine = [];
const bad = (what, detail, fix) => problems.push({ what, detail, fix });
const note = (what, detail) => notes.push({ what, detail });
const ok = (what, detail) => fine.push({ what, detail });

// ---- 1. freshness ------------------------------------------------------------------------------
// Everything in data/ that some tool generates, and the command that rebuilds it.
const ARTIFACTS = [
  ["data/calibration.json", "node tools/calibrate.mjs <season>"],
  ["data/accuracy.json", "node tools/backtest.mjs <season> --sims 1200"],
  ["data/separation.json", "node tools/separation.mjs <season> --variants"],
  ["data/dispersion.json", "node tools/dispersion.mjs <season>"],
  ["data/endgame.json", "node tools/endgame.mjs <season>"],
];
for (const s of (exists("data/index.json") ? read("data/index.json").seasons : [])) {
  ARTIFACTS.push([`data/seasons/${s.season}.json`, `node tools/aggregate.mjs ${s.season}`]);
}

for (const [p, fix] of ARTIFACTS) {
  if (!exists(p)) { note(p, "not built yet"); continue; }
  const rows = verify(read(p).sources, ROOT);
  if (rows === null) { note(p, `no sources recorded; rebuild to enable checking (${fix})`); continue; }
  if (isFresh(rows)) {
    const appeared = rows.filter((r) => r.status === "appeared");
    const relabelled = rows.filter((r) => r.status === "relabelled");
    ok(p, appeared.length || relabelled.length ? "fresh in its numbers" : "fresh");
    for (const a of appeared) note(p, `${a.path} appeared since this was built; rebuilding would use it (${fix})`);
    // A name or a logo moved. Worth saying, never worth failing: see tools/lib/provenance.mjs.
    for (const r of relabelled) note(p, `${r.path} changed, but only supplies names and logos; numbers unaffected`);
    continue;
  }
  for (const r of rows.filter((x) => x.status !== "ok" && x.status !== "appeared")) {
    bad(p, `built from ${r.path}, which has ${r.status === "missing" ? "been deleted" : "changed"} since`, fix);
  }
}

// ---- 2. agreement ------------------------------------------------------------------------------
// calibration.json copies the season's home-court figure and league averages into itself, so the
// two can be compared directly. This is the check that covers the one artifact the doctor must
// never suggest rebuilding casually.
if (exists("data/calibration.json")) {
  const C = read("data/calibration.json");
  const sp = `data/seasons/${C.season}.json`;
  if (!exists(sp)) {
    bad("data/calibration.json", `calibrated on season ${C.season}, whose season file is missing`, "node tools/aggregate.mjs " + C.season);
  } else {
    const S = read(sp);
    const near = (a, b) => Math.abs(a - b) < 1e-9;
    if (!near(C.hfa, S.hfa)) {
      bad("data/calibration.json",
        `calibrated at a home-court figure of ${C.hfa.toFixed(4)}, but ${sp} now says ${S.hfa.toFixed(4)}`,
        "node tools/calibrate.mjs " + C.season);
    } else {
      const drift = ["tempo", "ppp", "efg"].filter((k) => !near(C.league[k], k === "efg" ? S.league.efg.league * 100 : S.league[k]?.league ?? C.league[k]));
      if (drift.length) {
        bad("data/calibration.json", `league ${drift.join(", ")} no longer matches ${sp}`, "node tools/calibrate.mjs " + C.season);
      } else {
        ok("data/calibration.json", `agrees with ${sp} on home court and league averages`);
      }
    }
  }
}

// accuracy.json records the calibration it measured against. This is the exact pairing that went
// wrong, so it is checked by content as well as by hash.
if (exists("data/accuracy.json") && exists("data/calibration.json")) {
  const A = read("data/accuracy.json"), C = read("data/calibration.json");
  if (!A.calibration_used) {
    note("data/accuracy.json", "records no calibration fingerprint; rebuild to enable checking");
  } else {
    const round = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, Number(v.toFixed(9))]));
    const same = A.calibration_used.built === (C.built ?? null)
      && JSON.stringify(A.calibration_used.gain) === JSON.stringify(round(C.gain))
      && JSON.stringify(A.calibration_used.mu) === JSON.stringify(round(C.mu));
    if (same) ok("data/accuracy.json", "measured on the calibration that is shipping");
    else bad("data/accuracy.json",
      "measured on a different calibration than the one shipping; every figure on the Accuracy page is a model that no longer exists",
      `node tools/backtest.mjs ${A.season} --sims ${A.sims}`);
  }
}

// index.json and the light files are copies of the season files, so they can drift silently.
if (exists("data/index.json")) {
  const idx = read("data/index.json");
  for (const s of idx.seasons) {
    const sp = `data/seasons/${s.season}.json`;
    if (!exists(sp)) { bad("data/index.json", `lists season ${s.season} with no season file`, "node tools/build_site_data.mjs"); continue; }
    const S = read(sp);
    const fields = [["hfa", 1e-9], ["games", 0]];
    const off = fields.filter(([k, tol]) => Math.abs((s[k] ?? 0) - (S[k] ?? 0)) > tol).map(([k]) => k);
    const meta = ["hfaSource", "reliabilityFrom"].filter((k) => String(s[k] ?? "") !== String(S[k] ?? (k === "hfaSource" ? "fitted" : "")));
    if (off.length || meta.length) {
      bad("data/index.json", `season ${s.season} disagrees with ${sp} on ${[...off, ...meta].join(", ")}`, "node tools/build_site_data.mjs");
    } else ok("data/index.json", `season ${s.season} agrees with its season file`);
  }
}

// ---- 3. what this deliberately does NOT check -------------------------------------------------
//
// js/ui.js states a house rule that a table view sits behind every figure so nothing is
// colour-only, and six figures had been breaking it. A check for it was written here and then
// removed, which is worth recording so nobody writes it again expecting better.
//
// Statically, the question "does this figure have a table" has no exact answer. Three attempts:
// matching an id convention reported six false positives, because the tables are #marginTable
// beside #marginChart and #seedTable beside #seedChart; a character-distance window reported
// about.js #rel, whose table is 613 characters away and perfectly fine; and "between this chart
// and the next" breaks on the matchup page, where two score charts deliberately share one table
// because reading them against each other is the point. Each fix was the detector being bent to
// agree with reality rather than reality being tested, and a check tuned until it passes has a
// green that means nothing.
//
// The exact version of this check needs the DOM, where containment is real: load each page, find
// every rendered .chart, and look inside its card. That needs a browser, and this project has no
// build step and no dependencies, so it does not belong in `npm test`. The other exact version is
// to make the rule structural instead of aspirational, by having the chart helpers in js/ui.js
// take the table as an argument, so a figure without one cannot be written. That is a change to
// twelve call sites and a decision about the house style, not something to slip into a linter.

// ---- report ------------------------------------------------------------------------------------
if (!QUIET) {
  console.log("Locker Room doctor: do the files still agree with each other?\n");
  for (const o of fine) console.log(`  ok    ${o.what.padEnd(34)} ${o.detail}`);
  if (notes.length) console.log("");
  for (const n of notes) console.log(`  note  ${n.what.padEnd(34)} ${n.detail}`);
}
if (problems.length) {
  console.error(`\n${problems.length} problem${problems.length > 1 ? "s" : ""}:\n`);
  for (const p of problems) {
    console.error(`  ${p.what}`);
    console.error(`    ${p.detail}`);
    console.error(`    fix: ${p.fix}\n`);
  }
  process.exit(1);
}
if (!QUIET) console.log(`\nnothing stale. ${fine.length} checks passed, ${notes.length} note${notes.length === 1 ? "" : "s"}.`);
