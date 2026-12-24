// Tests for tools/doctor.mjs and tools/lib/provenance.mjs.
//
// The doctor exists to catch one thing: an artifact in data/ that describes inputs which have
// since moved. That already happened once in a way nobody could see, so the detector itself has
// to be shown to work rather than assumed to.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { stamp, verify, isFresh, hashOf } from "../tools/lib/provenance.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const doctor = (args = []) => {
  try {
    return { code: 0, out: execFileSync("node", ["tools/doctor.mjs", ...args], { cwd: ROOT, encoding: "utf8" }) };
  } catch (e) {
    return { code: e.status, out: (e.stdout || "") + (e.stderr || "") };
  }
};

test("the shipped data passes its own doctor", () => {
  const r = doctor(["--quiet"]);
  assert.strictEqual(r.code, 0, `doctor reported a problem:\n${r.out}`);
});

test("every artifact that can carry a stamp does", () => {
  // data/calibration.json is the deliberate exception and the doctor says so rather than
  // pretending: re-running tools/calibrate.mjs refits corr, slope and z3 against a fresh random
  // draw, which would move every published number. Its provenance is checked by agreement
  // instead, because it copies the season's home-court figure and league averages into itself.
  for (const f of ["data/seasons/2026.json", "data/seasons/2027.json", "data/accuracy.json",
                   "data/separation.json", "data/dispersion.json", "data/endgame.json"]) {
    const d = JSON.parse(fs.readFileSync(path.join(ROOT, f), "utf8"));
    assert.ok(d.sources?.files, `${f} records no sources; rebuild it with its tool`);
    assert.ok(Object.keys(d.sources.files).length > 0, `${f} records an empty sources block`);
    assert.ok(isFresh(verify(d.sources)), `${f} is stale against what it was built from`);
  }
});

test("a changed input is detected, a rewritten identical file is not", () => {
  // Content, not timestamps: rebuilding a file byte for byte is not drift, and that distinction
  // is the reason this hashes rather than comparing mtimes.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "doc-"));
  const rel = path.relative(ROOT, path.join(tmp, "in.json"));
  const abs = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });

  fs.writeFileSync(abs, '{"a":1}');
  const s = stamp([rel]);
  assert.ok(isFresh(verify(s)), "unchanged input should be fresh");

  fs.writeFileSync(abs, '{"a":1}');                      // same bytes, new mtime
  assert.ok(isFresh(verify(s)), "an identical rewrite is not drift");

  fs.writeFileSync(abs, '{"a":2}');
  const rows = verify(s);
  assert.ok(!isFresh(rows), "a changed input must be caught");
  assert.strictEqual(rows[0].status, "changed");

  fs.rmSync(abs);
  assert.strictEqual(verify(s)[0].status, "missing");
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("an input that did not exist at build time reads as appeared, not as drift", () => {
  // data/endgame.json built before tools/fetch_periods.mjs existed is not wrong, it just measured
  // less than it could. That has to read differently from "your inputs changed under you".
  const s = { at: new Date().toISOString(), files: { "data/raw/0000-nope.json": null } };
  assert.strictEqual(verify(s)[0].status, "ok");
  const s2 = { at: new Date().toISOString(), files: { "data/calibration.json": null } };
  assert.strictEqual(verify(s2)[0].status, "appeared");
  assert.ok(isFresh(verify(s2)), "appeared is a note, not a failure");
});

test("an unstamped artifact reports as unknown rather than as broken", () => {
  assert.strictEqual(verify(undefined), null);
  assert.strictEqual(verify({}), null);
  assert.ok(isFresh(null), "no information is not the same as bad news");
  const r = doctor();
  assert.match(r.out, /no sources recorded/, "the report should name what it cannot check");
});

/** A throwaway copy of data/ and js/pages, so a test can break things without touching the repo. */
function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lr-doctor-"));
  for (const sub of ["data", "js/pages"]) {
    fs.cpSync(path.join(ROOT, sub), path.join(dir, sub), { recursive: true });
  }
  return dir;
}

test("it catches the exact failure it was written for", () => {
  // The real incident: tools/dispersion.mjs --write narrowed the steal input in
  // data/calibration.json and data/accuracy.json was never rebuilt, so the site published an
  // out-of-sample record for a model that had stopped existing.
  //
  // Run against a copy. `node --test` runs test files in parallel, so mutating the repo's own
  // data/ here would make a sibling test fail at random, which is a worse bug than the one being
  // tested for.
  const dir = sandbox();
  try {
    assert.strictEqual(doctor(["--root", dir, "--quiet"]).code, 0, "the copy should start clean");

    const calPath = path.join(dir, "data/calibration.json");
    const cal = JSON.parse(fs.readFileSync(calPath, "utf8"));
    cal.gain.stl = (cal.gain.stl ?? 1) * 0.76;
    fs.writeFileSync(calPath, JSON.stringify(cal, null, 1));

    const r = doctor(["--root", dir]);
    assert.strictEqual(r.code, 1, "a changed calibration must fail the doctor");
    assert.match(r.out, /a model that no longer exists/, "it should name the consequence, not just the diff");
    assert.match(r.out, /backtest\.mjs/, "it should say how to fix it");
    // And it should notice the other three artifacts built off that calibration, which the
    // original incident never did.
    for (const f of ["separation", "dispersion", "endgame"]) {
      assert.match(r.out, new RegExp(`data/${f}\\.json`), `${f} is built from the calibration too`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("it catches a raw feed that moved under the season files", () => {
  const dir = sandbox();
  try {
    const g = JSON.parse(fs.readFileSync(path.join(dir, "data/raw/2026-games.json"), "utf8"));
    g.games[0].home.pts += 1;
    fs.writeFileSync(path.join(dir, "data/raw/2026-games.json"), JSON.stringify(g));

    const r = doctor(["--root", dir]);
    assert.strictEqual(r.code, 1, "an edited raw feed must fail the doctor");
    assert.match(r.out, /data\/seasons\/2026\.json/, "the season built from it is now stale");
    assert.match(r.out, /aggregate\.mjs 2026/, "and it should say how to rebuild");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a relabelled identity input does not make an artifact stale", () => {
  // This nearly wedged the scheduled refresh for good. fetch_logos.mjs refetches a logo url,
  // data/raw/teams.json changes, every finished season is built from it, so the doctor called
  // them all stale and npm test failed. The workflow stops before its commit step, which means
  // the next run starts from the same broken state: the failure could never clear itself.
  //
  // teams.json carries names, abbreviations and logos, never a number. So it is stamped as an
  // identity input and drift in it is a note. Rebuilding the finished seasons instead is not a
  // fix; it changes their bytes and the artifacts measured off them go stale in turn.
  const dir = sandbox();
  try {
    assert.strictEqual(doctor(["--root", dir, "--quiet"]).code, 0, "the copy should start clean");
    const f = path.join(dir, "data/raw/teams.json");
    const teams = JSON.parse(fs.readFileSync(f, "utf8"));
    const list = Array.isArray(teams) ? teams : teams.teams;
    list[0].logo = `${list[0].logo || ""}?v=2`;
    fs.writeFileSync(f, JSON.stringify(teams));

    const r = doctor(["--root", dir]);
    assert.strictEqual(r.code, 0, `a changed logo must not fail the doctor:\n${r.out}`);
    assert.match(r.out, /only supplies names and logos/, "it should still say the file moved");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("every season file stamps teams.json as identity, not as data", () => {
  // If a future season file stamps it as a data input, the wedge above comes back.
  for (const f of fs.readdirSync(path.join(ROOT, "data/seasons")).filter((x) => /^\d{4}\.json$/.test(x))) {
    const d = JSON.parse(fs.readFileSync(path.join(ROOT, "data/seasons", f), "utf8"));
    assert.ok(d.sources?.identity?.includes("data/raw/teams.json"),
      `${f} must stamp data/raw/teams.json as an identity input`);
  }
});

test("hashOf is honest about files that are not there", () => {
  assert.strictEqual(hashOf("data/definitely-not-here.json"), null);
  assert.strictEqual(hashOf("data"), null, "a directory is not a file");
  assert.match(hashOf("data/calibration.json"), /^sha256:[0-9a-f]{32}$/);
});
