// Loading and sharing the model's data across pages. Everything is static JSON fetched once and
// cached in memory, so a page that needs two seasons does not fetch either twice.

const cache = new Map();
const base = new URL(".", new URL(location.href)).pathname.replace(/\/js\/$/, "/");

async function getJSON(path) {
  if (cache.has(path)) return cache.get(path);
  const p = fetch(path, { cache: "no-cache" }).then(async (r) => {
    if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
    return r.json();
  });
  cache.set(path, p);
  return p;
}

/** Which seasons are built, newest first, and which one is current. */
export async function index() {
  return getJSON("data/index.json");
}

export async function season(id) {
  const s = await getJSON(`data/seasons/${id}.json`);
  if (!s.byId) {
    Object.defineProperty(s, "byId", { value: new Map(s.teams.map((t) => [t.id, t])), enumerable: false });
    Object.defineProperty(s, "bySlug", { value: new Map(s.teams.map((t) => [t.slug, t])), enumerable: false });
  }
  return s;
}

export const calibration = () => getJSON("data/calibration.json");
export const accuracy = () => getJSON("data/accuracy.json");
export const endgame = () => getJSON("data/endgame.json");
export const dispersion = () => getJSON("data/dispersion.json");
export const separation = () => getJSON("data/separation.json");
export const schedule = (id) => getJSON(`data/seasons/${id}-schedule.json`);

/** The current season's teams plus everything a page usually wants in one go. */
export async function bootstrap({ wantSchedule = false } = {}) {
  const idx = await index();
  const id = new URLSearchParams(location.search).get("season") || idx.current;
  const [S, cal] = await Promise.all([season(id), calibration()]);
  const sched = wantSchedule ? await schedule(id).catch(() => null) : null;
  return { idx, id, S, cal, sched };
}

/** A friendly error panel, so a failed fetch never leaves a blank page. */
export function fail(host, err) {
  console.error(err);
  host.innerHTML = `<div class="card note warnbox"><b>Could not load the model data.</b><br>
    ${String(err.message || err).replace(/[<>&]/g, "")}<br><br>
    If you are running this locally, serve the folder over HTTP rather than opening the file:
    <code>python3 -m http.server 8000</code></div>`;
}
