// What a generated file was built from, recorded in the file itself.
//
// WHY THIS EXISTS. data/accuracy.json was once built, then data/calibration.json changed under
// it when tools/dispersion.mjs --write narrowed the steal input, and nothing rebuilt the
// accuracy file. The site went on publishing an out-of-sample record belonging to a model that
// had stopped existing, and every figure on the page was a little wrong in a direction nobody
// had chosen. It was invisible for one reason: a stale artifact looks exactly like a fresh one.
// Both are valid JSON, both have a `built` date, and the date only says when the tool last ran,
// not whether its inputs have moved since.
//
// So every tool that writes an artifact records the SHA-256 of each file it read. tools/doctor.mjs
// re-hashes them and says which artifacts are now describing something that no longer exists.
// Content, not timestamps: a rebuild that produces identical bytes is not drift, and a file
// touched without being changed is not drift either.

import { createHash } from "node:crypto";
import { readFileSync, existsSync, statSync } from "node:fs";
import path from "node:path";

export const ROOT = path.resolve(import.meta.dirname, "../..");

/** SHA-256 of a file's bytes, or null when it is not there. Paths are relative to `root`. */
export function hashOf(rel, root = ROOT) {
  const abs = path.join(root, rel);
  if (!existsSync(abs) || !statSync(abs).isFile()) return null;
  return `sha256:${createHash("sha256").update(readFileSync(abs)).digest("hex").slice(0, 32)}`;
}

/**
 * The `sources` block to write into an artifact: every input path mapped to its hash.
 *
 * Paths are repository-relative and recorded even when missing, as null, because "this was built
 * without the periods file" is itself worth knowing later.
 *
 * `identity` names inputs that supply labels rather than numbers. data/raw/teams.json is the
 * only one today: every season file is built from it, but it carries names, abbreviations and
 * logo urls, none of which move a rating by a thousandth. Hashing it like a data input made the
 * scheduled refresh unfixable. fetch_logos.mjs refetches a logo url, teams.json changes, the
 * doctor calls every finished season stale, npm test fails, and the workflow stops before the
 * commit step, so the next run cannot repair it either. Rebuilding the finished seasons is not
 * the answer: that changes their bytes, which makes the artifacts measured off them look stale,
 * and the cascade just moves downstream a step. The honest fix is to say what kind of input it
 * is. Identity drift is reported, and does not fail anything.
 */
export function stamp(paths, { identity = [], root = ROOT } = {}) {
  const files = {};
  for (const p of paths) files[p] = hashOf(p, root);
  for (const p of identity) files[p] = hashOf(p, root);
  return { at: new Date().toISOString(), files, identity: identity.length ? [...identity] : undefined };
}

/**
 * Check a recorded `sources` block against the files on disk now.
 *
 * Returns one row per input: ok (unchanged), changed (rebuilt or edited since), missing (was
 * there, is gone), or appeared (recorded as absent, now present). The last one matters for the
 * periods file: an endgame run from before tools/fetch_periods.mjs existed is not wrong, it is
 * just measuring less than it could.
 */
export function verify(sources, root = ROOT) {
  if (!sources || !sources.files) return null;                 // unstamped; the caller decides
  const identity = new Set(sources.identity || []);
  const rows = [];
  for (const [p, was] of Object.entries(sources.files)) {
    const now = hashOf(p, root);
    let status = "ok";
    if (was === null && now !== null) status = "appeared";
    else if (was !== null && now === null) status = "missing";
    else if (was !== now) status = identity.has(p) ? "relabelled" : "changed";
    rows.push({ path: p, status, was, now });
  }
  return rows;
}

/**
 * True when nothing that determines an artifact's NUMBERS has moved.
 *
 * `appeared` and `relabelled` are reported by the doctor and do not count as drift: one means an
 * input exists now that did not before, the other means a name or a logo changed.
 */
const SOFT = new Set(["ok", "appeared", "relabelled"]);
export const isFresh = (rows) => rows === null || rows.every((r) => SOFT.has(r.status));
