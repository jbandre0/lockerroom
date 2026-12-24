// The first-visit tour.
//
// Seven pages, and the interesting ones are not the first ones you land on. Somebody arriving at
// the home page has no way to know that the whole argument of the site is on the accuracy page,
// so the tour exists to say that once and then get out of the way.
//
// WHEN IT OPENS. Once per browser session, not once per page load. This site has no router: every
// link is a full navigation, so "every load" would mean the tour reopening each time you clicked
// anything, which is how a tour becomes a thing people learn to close without reading. A session
// is the honest reading of "when someone opens the app". Two keys, on purpose:
//
//   localStorage   lr-tour-done    the box was ticked. Never show it again on this browser.
//   sessionStorage lr-tour-seen    it has been shown in this tab's visit. Show it again next time.
//
// Both are per-browser and per-device, because the site has no accounts. Clearing site data
// clears them. That is the right trade here but it does mean the tour can come back for somebody
// who thought they had dismissed it on their phone.
//
// Each step may name a selector. If that element is on the page you happen to be on, the step
// points at it and the page scrolls it into view; if not, the step still shows and simply says
// what lives where. That is what keeps one tour honest across seven different pages.

const DONE = "lr-tour-done";
const SEEN = "lr-tour-seen";

const STEPS = [
  {
    title: "This is a basketball simulator, not a prediction feed",
    body: `Every number here comes from playing the game out possession by possession, about
      40,000 times, from the box scores both teams have actually produced this season. Nothing is
      hand-set, and nothing is scraped from somebody else's model.`,
  },
  {
    title: "The home page is tonight",
    body: `Every game on the slate with a win probability, a spread and a total, next to the
      current top 25. If you only ever look at one page, it is probably this one.`,
    at: ".nav a[href='index.html']",
    page: "index.html",
  },
  {
    title: "Rankings are opponent-adjusted",
    body: `All 365 Division I teams, not a top 25 with everyone else lumped together. A team that
      has played nobody is not rewarded for it: ratings are solved jointly with home-court
      advantage, so beating a good team on the road counts for what it is worth.`,
    at: ".nav a[href='rankings.html']",
    page: "rankings.html",
  },
  {
    title: "Every team has its own page",
    body: `Click any team name, anywhere on the site. You get where they rank in each skill, what
      the schedule has actually been, and what the model expects next.`,
    at: "a.team",
    page: "team.html",
  },
  {
    title: "A matchup gives you the whole distribution",
    body: `Not just a winner and a spread. You get the shape of every plausible final score, which
      is the part a single number throws away. Pick any two teams.`,
    at: ".nav a[href='matchup.html']",
    page: "matchup.html",
  },
  {
    title: "The bracket is solved exactly, then checked",
    body: `Every path through the field is computed directly rather than sampled, and then a
      separate Monte Carlo run confirms the exact answer. Both are shown, because a number you
      cannot check is a number you should not trust.`,
    at: ".nav a[href='bracket.html']",
    page: "bracket.html",
  },
  {
    title: "Start here if you only read one page",
    body: `The accuracy page is the argument. It is walk-forward and out of sample, so the model
      is only ever scored on games it had not seen, and it lists what the engine gets
      <em>wrong</em> as plainly as what it gets right.`,
    at: ".nav a[href='accuracy.html']",
    page: "accuracy.html",
  },
  {
    title: "And the About page shows the working",
    body: `How a possession is simulated, which inputs are calibrated and which are left alone,
      how much of each statistic is real skill rather than luck, and where the numbers come from.`,
    at: ".nav a[href='about.html']",
    page: "about.html",
  },
  {
    title: "Two last things",
    body: `Every chart has a table behind it &mdash; open "Show the numbers" under any figure, as
      nothing here is colour-only. And this button switches between dark and light, which the
      browser remembers.`,
    at: "#themeBtn",
  },
];

/** Has the reader already said no, for good? */
export function tourDismissed() {
  try { return localStorage.getItem(DONE) === "1"; } catch { return false; }
}

/** Open the tour if this visit has not seen it and the reader has not turned it off. */
export function maybeStartTour() {
  if (tourDismissed()) return false;
  try {
    if (sessionStorage.getItem(SEEN) === "1") return false;
    sessionStorage.setItem(SEEN, "1");
  } catch {
    return false;                       // private mode with storage blocked: do not nag at all
  }
  startTour();
  return true;
}

/** Open the tour now, whatever the stored answers say. The footer link uses this. */
export function startTour() {
  if (document.querySelector(".tour")) return;
  let i = 0;
  const lastFocus = document.activeElement;

  const root = document.createElement("div");
  root.className = "tour";
  root.innerHTML = `
    <div class="tour-scrim" data-close="1"></div>
    <div class="tour-spot" hidden></div>
    <div class="tour-card" role="dialog" aria-modal="true" aria-labelledby="tourTitle">
      <p class="tour-step"></p>
      <h2 id="tourTitle"></h2>
      <div class="tour-body"></div>
      <a class="tour-go" hidden></a>
      <div class="tour-foot">
        <label class="tour-never"><input type="checkbox" id="tourNever"> Don't show this again</label>
        <div class="tour-btns">
          <button class="btn ghost" data-act="back">Back</button>
          <button class="btn" data-act="next">Next</button>
        </div>
      </div>
      <button class="tour-x" data-close="1" aria-label="Close the tour">&times;</button>
    </div>`;
  document.body.append(root);
  document.body.classList.add("tour-open");

  const $ = (s) => root.querySelector(s);
  const card = $(".tour-card"), spot = $(".tour-spot"), never = $("#tourNever");

  function close() {
    if (never.checked) { try { localStorage.setItem(DONE, "1"); } catch { /* storage off */ } }
    document.body.classList.remove("tour-open");
    root.remove();
    document.removeEventListener("keydown", onKey, true);
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  function onKey(e) {
    if (e.key === "Escape") { e.preventDefault(); close(); return; }
    if (e.key === "ArrowRight") { e.preventDefault(); go(1); return; }
    if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); return; }
    if (e.key !== "Tab") return;
    // Keep Tab inside the dialog, so the tour cannot be tabbed behind and lost.
    const f = [...card.querySelectorAll("button, input, a[href]")].filter((x) => !x.hidden && x.offsetParent !== null);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  function go(d) {
    const n = i + d;
    if (n < 0) return;
    if (n >= STEPS.length) { close(); return; }
    i = n;
    render();
  }

  function render() {
    const s = STEPS[i];
    $(".tour-step").textContent = `${i + 1} of ${STEPS.length}`;
    $("#tourTitle").textContent = s.title;
    $(".tour-body").innerHTML = s.body;
    $("[data-act='back']").disabled = i === 0;
    $("[data-act='next']").textContent = i === STEPS.length - 1 ? "Done" : "Next";

    // Named link, not `go`, which is the step function three lines up.
    const jump = $(".tour-go");
    if (s.page && !location.pathname.endsWith(s.page)) {
      jump.hidden = false;
      jump.href = s.page;
      jump.textContent = "Go to this page \u2192";
    } else jump.hidden = true;

    highlight(s.at);
  }

  function highlight(sel) {
    const t = sel && document.querySelector(sel);
    if (!t) { spot.hidden = true; card.classList.add("centred"); return; }
    card.classList.remove("centred");
    t.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    const r = t.getBoundingClientRect();
    spot.hidden = false;
    spot.style.cssText = `top:${r.top - 6}px;left:${r.left - 6}px;width:${r.width + 12}px;height:${r.height + 12}px`;
  }

  root.addEventListener("click", (e) => {
    if (e.target.dataset.close) { close(); return; }
    const act = e.target.dataset.act;
    if (act === "next") go(1);
    if (act === "back") go(-1);
  });
  document.addEventListener("keydown", onKey, true);
  addEventListener("resize", () => highlight(STEPS[i].at), { passive: true });

  render();
  $("[data-act='next']").focus();
}
