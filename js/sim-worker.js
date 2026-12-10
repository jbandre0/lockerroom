// Runs the 40,000 simulations off the main thread, so the page stays responsive and can show a
// progress bar. Post {rowA, rowB, venue, n, seed}; get progress messages then one result.

import { simulate } from "./sim.js";

self.onmessage = (e) => {
  const { rowA, rowB, venue = "neutral", n = 40000, seed = 1, id = 0 } = e.data || {};
  try {
    let lastSent = -1;
    const res = simulate(rowA, rowB, {
      n, venue, seed,
      onProgress(p) {
        const step = Math.floor(p * 20);
        if (step !== lastSent) { lastSent = step; self.postMessage({ id, progress: p }); }
      },
    });
    self.postMessage({ id, result: res });
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message ? err.message : err) });
  }
};
