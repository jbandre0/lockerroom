// Shared ESPN fetch helpers. Public endpoints only, no key, no login.
//
// Season numbering: ESPN labels a season by the calendar year it ends in.
// season=2026 is the completed 2025-26 season; season=2027 is 2026-27.
//
// Three hosts are used:
//   site.api.espn.com      team list, scoreboard
//   site.web.api.espn.com  season stat totals for every team (incl. differentials)
//   sports.core.api.espn.com  per-team season statistics (fallback / cross-check)

export const HOSTS = {
  site: "https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball",
  web: "https://site.web.api.espn.com/apis/common/v3/sports/basketball/mens-college-basketball",
  core: "https://sports.core.api.espn.com/v2/sports/basketball/leagues/mens-college-basketball",
};

const UA = "lockerroom-sim/1.0 (static site data build)";

// Node's built-in fetch ignores HTTPS_PROXY unless asked (Node >= 22.21). Behind a proxy that
// matters; on a normal machine there is no proxy set and this changes nothing.
if (process.env.HTTPS_PROXY && !process.env.NODE_USE_ENV_PROXY) process.env.NODE_USE_ENV_PROXY = "1";

/** GET json with retry and polite pacing. Throws after the last attempt. */
export async function getJson(url, { tries = 4, timeout = 30000 } = {}) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    if (i) await sleep(400 * 2 ** i + Math.random() * 300);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeout);
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: ac.signal });
      if (res.status === 404) return null;              // missing resource is data, not an error
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      lastErr = e;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`fetch failed after ${tries} tries: ${url} (${lastErr?.message})`);
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Run `work` over `items` with at most `limit` in flight. Keeps result order. */
export async function pool(items, limit, work) {
  const out = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await work(items[i], i);
    }
  });
  await Promise.all(runners);
  return out;
}

/** A stable url-safe slug for a team, used for logo file names and page links. */
export function slugify(name) {
  return String(name)
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[().'’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Division I men's teams (ESPN group 50). Returns [{id, slug, name, short, abbrev, conf, confId, colors, logo}] */
export async function fetchTeams() {
  const d = await getJson(`${HOSTS.site}/teams?limit=500&groups=50`);
  const rows = d.sports[0].leagues[0].teams.map(({ team: t }) => ({
    id: String(t.id),
    slug: slugify(t.shortDisplayName || t.name || t.displayName),
    name: t.displayName,
    short: t.shortDisplayName || t.name,
    abbrev: t.abbreviation || "",
    color: t.color ? `#${t.color}` : null,
    alt: t.alternateColor ? `#${t.alternateColor}` : null,
    logo: t.logos?.[0]?.href || null,
  }));
  // slugs must be unique: fall back to the full display name, then the id
  const seen = new Map();
  for (const r of rows) {
    if (!seen.has(r.slug)) { seen.set(r.slug, r); continue; }
    r.slug = slugify(r.name);
    if (seen.has(r.slug)) r.slug = `${r.slug}-${r.id}`;
    seen.set(r.slug, r);
  }
  return rows;
}

/** Conference membership for a season, from the groups tree (group 50 -> conferences -> teams). */
export async function fetchConferences(season) {
  const d = await getJson(`${HOSTS.core}/seasons/${season}/types/2/groups/50/children?limit=100`);
  if (!d?.items) return new Map();
  const byTeam = new Map();
  await pool(d.items, 6, async (ref) => {
    const g = await getJson(withLang(ref.$ref));
    if (!g) return;
    const conf = { id: String(g.id), name: g.name, short: g.shortName || g.abbreviation || g.name };
    const teams = await getJson(withLang(`${HOSTS.core}/seasons/${season}/types/2/groups/${g.id}/teams?limit=100`));
    for (const t of teams?.items || []) {
      const m = /teams\/(\d+)/.exec(t.$ref);
      if (m) byTeam.set(m[1], conf);
    }
  });
  return byTeam;
}

const withLang = (u) => (u.includes("?") ? u : `${u}?lang=en&region=us`).replace(/^http:/, "https:");

/**
 * Season stat totals for every team, paged. Returns Map(teamId -> {stat -> number}).
 * Flattens every category; `differential` entries are kept under their own names so
 * opponent-allowed numbers can be derived as (own - differential).
 */
export async function fetchTeamStats(season) {
  const out = new Map();
  // Page until a page comes back empty: the reported page count has been seen to undercount.
  for (let page = 1; page <= 60; page++) {
    const d = await getJson(`${HOSTS.web}/statistics/byteam?season=${season}&seasontype=2&limit=100&page=${page}`);
    if (!d?.teams?.length) break;
    // stat names live once at the top level, per category; each team row carries values in the same order
    const namesByCat = new Map((d.categories || []).map((c) => [c.name, c.names || []]));
    for (const row of d.teams) {
      const vals = {};
      for (const c of row.categories || []) {
        const names = namesByCat.get(c.name) || c.names || [];
        const values = c.totals ?? c.values ?? [];
        names.forEach((n, i) => {
          const v = values[i];
          const num = typeof v === "number" ? v : parseFloat(String(v).replace(/,/g, ""));
          if (Number.isFinite(num)) vals[n] = num;
        });
      }
      out.set(String(row.team.id), vals);
    }
  }
  return out;
}

/** Every game on one date (YYYYMMDD). Returns [{id, date, neutral, home:{id,pts}, away:{id,pts}, status, postseason}] */
export async function fetchScoreboard(yyyymmdd) {
  const d = await getJson(`${HOSTS.site}/scoreboard?dates=${yyyymmdd}&groups=50&limit=400`);
  const games = [];
  for (const ev of d?.events || []) {
    const comp = ev.competitions?.[0];
    if (!comp) continue;
    const home = comp.competitors?.find((c) => c.homeAway === "home");
    const away = comp.competitors?.find((c) => c.homeAway === "away");
    if (!home || !away) continue;
    const status = comp.status || ev.status || {};
    const st = status.type || {};
    games.push({
      id: String(ev.id),
      date: (comp.date || ev.date || "").slice(0, 10),
      neutral: !!comp.neutralSite,
      conferenceGame: !!comp.conferenceCompetition,
      home: { id: String(home.team.id), pts: num(home.score) },
      away: { id: String(away.team.id), pts: num(away.score) },
      final: st.completed === true || st.state === "post",
      // How many periods the game took. Two is regulation, and every period past that is five
      // minutes of overtime. The accuracy page spent a while asserting that this feed carries
      // final scores and not periods, which is simply not true: `status.period` is in every
      // scoreboard row and so are per-period linescores. It was never read, which is a different
      // sentence with a different fix. tools/fetch_periods.mjs backfills it for a season already
      // on file without disturbing anything else in data/raw.
      periods: Number.isFinite(status.period) ? status.period : null,
      type: ev.seasonType?.type ?? comp.seasonType?.type ?? null,
      notes: comp.notes?.[0]?.headline || null,
    });
  }
  return games;
}

const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };

/** Inclusive list of YYYYMMDD strings between two ISO dates. */
export function dateRange(fromISO, toISO) {
  const out = [];
  const d = new Date(`${fromISO}T12:00:00Z`), end = new Date(`${toISO}T12:00:00Z`);
  while (d <= end) {
    out.push(d.toISOString().slice(0, 10).replace(/-/g, ""));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

/** Default season window (ESPN season N runs Nov of N-1 through Apr of N). */
export const seasonWindow = (season) => ({ from: `${season - 1}-11-01`, to: `${season}-04-10` });
