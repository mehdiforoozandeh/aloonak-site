// Site entry: loads data, keeps state, routes by hash, mounts views.
// No access to document, window or L at import time: start() runs only in a browser.
// The hash carries the route and the shared filters: "#/map?score=5~&beds=1".
import * as table from "./table.mjs";
import * as detail from "./detail.mjs";
import { normalize, splitHash, fromQuery, toQuery, buildHash, normVerdict } from "./filters.mjs";
import { setMotion, frameBatch, debounce, loadLeaflet } from "./ui.mjs";

export function createState(init) {
  const subs = new Set();
  const state = {
    listings: [], market: { pool: [], external: {} }, rejected: [], filters: normalize({}), selectedId: null, hoverId: null,
    ...init,
    subscribe(fn) { subs.add(fn); state._scope && state._scope.push(fn); return () => subs.delete(fn); },
    // Subscribers get (state, patch) so they can skip unrelated changes.
    set(patch) { Object.assign(state, patch); for (const fn of [...subs]) { try { fn(state, patch); } catch (e) { console.error(e); } } },
    setFilters(patch) { state.set({ filters: normalize({ ...state.filters, ...patch }) }); },
    filterQuery() { return toQuery(state.filters); },
    _drop(fns) { fns.forEach((f) => subs.delete(f)); },
    _scope: null,
  };
  return state;
}

// "#/l/<id>" -> {view: "detail", id}; "#/listing/<id>" is an alias. A "?query"
// after the path carries filters and is ignored here. A malformed %-escape
// keeps the raw id (decodeURIComponent would throw).
export function parseRoute(hash) {
  const h = splitHash(hash).path;
  const m = h.match(/^\/(?:l|listing)\/(.+)$/);
  if (m) {
    let id = m[1];
    try { id = decodeURIComponent(id); } catch { /* keep raw */ }
    return { view: "detail", id, alias: h.startsWith("/listing/") };
  }
  if (h === "/stats") return { view: "stats" };
  if (h === "/map") return { view: "map" };
  if (h === "/needs-info") return { view: "needs" };
  return { view: "table" };
}

const PATHS = { table: "/", needs: "/needs-info", map: "/map", stats: "/stats" };

// URL of a data file. listings.json is always revalidated (it names the
// snapshot); the other files carry the snapshot time as a query, so a new
// export never pairs with a stale cached copy and an unchanged one is reused.
export function dataUrl(name, generatedAt) {
  return generatedAt ? `data/${name}.json?v=${encodeURIComponent(String(generatedAt))}` : `data/${name}.json`;
}

async function getJson(url, init) {
  const r = await fetch(url, init);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}

// Normalize the export documents; tolerant of missing or malformed parts.
export function prepare(listingsDoc) {
  const doc = listingsDoc && typeof listingsDoc === "object" ? listingsDoc : {};
  const raw = Array.isArray(doc.listings) ? doc.listings : [];
  return {
    listings: raw.filter((l) => l && typeof l === "object" && l.id !== null && l.id !== undefined)
      .map((l) => ({ ...l, id: String(l.id), verdict: normVerdict(l.verdict) })),
    criteria: doc.criteria && typeof doc.criteria === "object" ? doc.criteria : {},
    generated_at: doc.generated_at || null,
  };
}
export function prepareMarket(market) {
  if (!market || typeof market !== "object") return { pool: [], external: {} };
  const pool = Array.isArray(market.pool) ? market.pool.filter((p) => p && p.id !== null && p.id !== undefined) : [];
  return { ...market, pool: pool.map((p) => ({ ...p, id: String(p.id) })), external: market.external && typeof market.external === "object" ? market.external : {} };
}
export function prepareRejected(doc) {
  const raw = doc && Array.isArray(doc.rejected) ? doc.rejected : [];
  return raw.filter((r) => r && r.id !== null && r.id !== undefined).map((r) => ({ ...r, id: String(r.id) }));
}

const viewCache = {};
function optionalView(name) {
  if (!viewCache[name]) {
    viewCache[name] = import(`./${name}.mjs`).catch((e) => { console.warn(`view ${name}:`, e); delete viewCache[name]; return null; });
  }
  return viewCache[name];
}

function message(el, text, cls = "muted") {
  const p = document.createElement("p");
  p.className = `msg ${cls}`;
  p.textContent = text;
  el.replaceChildren(p);
  return p;
}

function failState(view, retry) {
  const box = document.createElement("div");
  box.className = "notfound card";
  box.setAttribute("role", "alert");
  const h1 = document.createElement("h1");
  h1.textContent = "Could not load the listings";
  const p = document.createElement("p");
  p.textContent = navigator.onLine === false ? "You seem to be offline. Check the connection and try again." : "The data file did not load. It may be updating; try again in a moment.";
  const b = document.createElement("button");
  b.type = "button";
  b.className = "btn primary";
  b.textContent = "Try again";
  b.addEventListener("click", () => { view.replaceChildren(spinner()); retry(); });
  const pb = document.createElement("p");
  pb.append(b);
  box.append(h1, p, pb);
  view.replaceChildren(box);
  b.focus();
}

function spinner() {
  const d = document.createElement("div");
  d.className = "loading";
  d.innerHTML = '<span class="spinner" aria-hidden="true"></span>Loading listings…';
  return d;
}

async function start() {
  const view = document.getElementById("view");
  const meta = document.getElementById("meta");
  // Motion loads beside the data and is not awaited: the first render never
  // waits for it (transitions start once it has arrived).
  // A map route starts Leaflet now, in parallel with the data.
  const r0 = parseRoute(location.hash).view;
  if (r0 === "map" || r0 === "detail" || (r0 === "table" && innerWidth >= 1400)) loadLeaflet().catch(() => {});
  if (r0 === "stats" || r0 === "map" || r0 === "needs") optionalView(r0); // fetch the view code with the data
  import("../vendor/motion/motion.mjs").then((m) => setMotion(m.default || m)).catch((e) => console.warn("motion:", e));
  let listingsDoc;
  try { listingsDoc = await getJson("data/listings.json", { cache: "no-cache" }); }
  catch (e) { console.warn(e); failState(view, start); return; }
  const base = prepare(listingsDoc);
  listingsDoc = null;
  // Yield once: parsing and the first view build run as two tasks.
  await new Promise((r) => setTimeout(r, 0));
  const state = createState({ ...base, filters: fromQuery(splitHash(location.hash).query) });
  // market.json (stats references) and rejected.json (rejected list, gone
  // listings) load after first render; views redraw when they arrive.
  state.marketReady = getJson(dataUrl("market", state.generated_at)).then((m) => { state.set({ market: prepareMarket(m) }); })
    .catch((e) => console.warn("market:", e));
  let rejP = null;
  state.loadRejected = () => {
    if (!rejP) {
      rejP = getJson(dataUrl("rejected", state.generated_at))
        .then((r) => { state.set({ rejected: prepareRejected(r) }); return state.rejected; })
        .catch((e) => { console.warn("rejected:", e); rejP = null; return state.rejected; });
    }
    return rejP;
  };
  if (state.generated_at) {
    const d = new Date(state.generated_at);
    meta.textContent = `Updated ${Number.isNaN(d.getTime()) ? String(state.generated_at).slice(0, 16) : d.toLocaleString("en-CA", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`;
    meta.title = String(state.generated_at);
  }
  const counts = {
    table: state.listings.filter((l) => l.verdict === "pass").length,
    needs: state.listings.filter((l) => l.verdict === "needs_info").length,
  };
  document.querySelectorAll("#tabs a").forEach((a) => {
    const c = a.querySelector(".tab-n");
    if (c && a.dataset.route in counts) c.textContent = String(counts[a.dataset.route]);
  });

  // Warm the view modules in the background.
  for (const name of ["stats", "map", "needs"]) optionalView(name);
  let cleanup = [];
  let ret = null;
  let current = null;
  let seq = 0;
  const scrollMem = {};

  // Keep tab links and the address bar in step with the filters. The address
  // bar is written at most every 250 ms: Safari throws after 100 replaceState
  // calls in 10 s, which a slider drag would reach.
  const syncLinks = () => {
    document.querySelectorAll("#tabs a").forEach((a) => { a.href = buildHash(PATHS[a.dataset.route], state.filters); });
  };
  const writeUrl = debounce(() => {
    if (current && current.view !== "detail") {
      try { history.replaceState(null, "", buildHash(PATHS[current.view], state.filters)); } catch (e) { console.warn(e); }
    }
  }, 250);
  const linkBatch = frameBatch(syncLinks);
  state.subscribe((s, patch) => {
    if (!patch || !("filters" in patch)) return;
    linkBatch();
    writeUrl();
  });

  async function route() {
    const r = parseRoute(location.hash);
    if (r.alias) { location.replace(`#/l/${encodeURIComponent(r.id)}`); return; }
    const my = ++seq;
    writeUrl.cancel();
    if (r.view !== "detail") {
      const f = fromQuery(splitHash(location.hash).query);
      if (toQuery(f) !== toQuery(state.filters)) state.filters = f; // back/forward or a shared link
    }
    state._drop(cleanup);
    if (typeof ret === "function") { try { ret(); } catch (e) { console.warn(e); } }
    cleanup = []; ret = null;
    const changed = !current || current.view !== r.view || current.id !== r.id;
    const from = current;
    if (from && changed) scrollMem[from.view] = window.scrollY;
    current = r;
    syncLinks();
    document.querySelectorAll("#tabs a").forEach((a) => {
      const on = a.dataset.route === r.view;
      a.classList.toggle("active", on);
      if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    document.body.dataset.view = r.view;
    const el = document.createElement("div");
    el.className = `view view-${r.view}`;
    let mod = null;
    if (r.view === "stats" || r.view === "map" || r.view === "needs") {
      mod = await optionalView(r.view);
      if (my !== seq) return; // a newer route won
    }
    view.replaceChildren(el);
    // Back to a list from the map or a listing: keep the list's scroll position.
    const back = changed && from && (from.view === "map" || from.view === "detail") && (r.view === "table" || r.view === "needs") ? scrollMem[r.view] : null;
    if (changed) window.scrollTo(0, 0);
    state._scope = cleanup;
    try {
      if (r.view === "detail") ret = detail.mount(el, state, r.id);
      else if (r.view === "table") ret = table.mount(el, state);
      else if (mod && typeof mod.mount === "function") ret = mod.mount(el, state);
      else message(el, "This view could not load. Reload the page to try again.", "warn");
    } catch (e) {
      console.error(e);
      message(el, "This view could not be shown. Reload the page to try again.", "warn");
    } finally {
      state._scope = null;
    }
    if (back) requestAnimationFrame(() => window.scrollTo(0, back));
    // Keyboard and screen-reader users land on the new view.
    if (changed && document.activeElement && document.activeElement.closest && document.activeElement.closest("#tabs, .view")) {
      view.focus({ preventScroll: true });
    }
  }
  window.addEventListener("hashchange", route);
  // Escape closes the filter drawer on narrow screens.
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") document.querySelector(".layout.drawer-open")?.classList.remove("drawer-open");
  });
  route();
  // Fetch rejected.json when the browser is idle, for the "gone listing" page.
  const idle = globalThis.requestIdleCallback || ((f) => setTimeout(f, 1500));
  idle(() => state.loadRejected());
}

if (typeof document !== "undefined" && typeof window !== "undefined") start();
