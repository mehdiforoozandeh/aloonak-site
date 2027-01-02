// Map view (C17). Pure helpers are exported for tests; Leaflet (global `L`)
// and `document` are touched only inside mount().

export const SFU = { lat: 49.27766, lon: -122.90954, label: "SFU Burnaby campus" };
const DEFAULT_CENTER = [49.26, -122.98];
const TILE_URL = "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png";
const TILE_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

// One color scale for table and map (thresholds = alert.min_score 10, alert.urgent_score 13).
import { scoreColor, scoreTextColor, safeUrl, fmtMoney } from "./table.mjs";
import { filterListings, scopeListings, mountPanel, normVerdict, h } from "./filters.mjs";
import { reduced, tween, enter, frameBatch, debounce, pacer, loadLeaflet, removeMap } from "./ui.mjs";
export { scoreColor };

function num(v) {
  return v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v);
}

export function isInferred(item) {
  const p = (item && item.prov) || {};
  return p.lat === "inferred" || p.lon === "inferred";
}

export function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

export function toMarkers(listings) {
  const out = [];
  for (const it of listings || []) {
    const lat = num(it.lat), lon = num(it.lon);
    if (lat === null || lon === null) continue;
    out.push({
      id: String(it.id),
      lat, lon,
      label: it.title || String(it.id),
      color: scoreColor(it.score),
      inferred: isInferred(it),
    });
  }
  return out;
}

export function bounds(markers) {
  const ms = (markers || []).filter((m) => num(m.lat) !== null && num(m.lon) !== null);
  if (!ms.length) return null;
  let s = Infinity, w = Infinity, n = -Infinity, e = -Infinity;
  for (const m of ms) {
    s = Math.min(s, m.lat); n = Math.max(n, m.lat);
    w = Math.min(w, m.lon); e = Math.max(e, m.lon);
  }
  return [[s, w], [n, e]];
}

// Same filter semantics as the table and stats (filters.mjs).
export function applyFilters(listings, filters) {
  return filterListings(listings, filters);
}

function money(v) {
  const n = num(v);
  return n === null ? "?" : "$" + Math.round(n).toLocaleString("en-US");
}

export function popupHtml(it) {
  const beds = num(it.bedrooms) === null ? "? beds" : (Number(it.bedrooms) === 0 ? "studio" : `${it.bedrooms} bd`);
  const den = it.den ? " + den" : "";
  const score = num(it.score) === null ? "?" : Number(it.score).toFixed(1);
  const deal = (it.deal && it.deal.label) || "n/a";
  const price = money(it.price);
  const allIn = num(it.all_in) !== null && num(it.all_in) !== num(it.price) ? ` (all-in ${money(it.all_in)})` : "";
  const lines = [
    `<strong>${escapeHtml(it.title || it.id)}</strong>`,
    `${price}/mo${allIn} &middot; ${beds}${den}`,
    `Score ${score} &middot; Deal: ${escapeHtml(deal)}`,
  ];
  if (it.transit && it.transit.station) {
    lines.push(`SkyTrain: ${escapeHtml(it.transit.station)} (${escapeHtml(it.transit.line)}), ${escapeHtml(it.transit.distance_m)} m`);
  }
  if (isInferred(it)) lines.push("<em>Location inferred (approximate)</em>");
  lines.push(`<a href="#/l/${encodeURIComponent(String(it.id))}">Open listing</a>`);
  return lines.join("<br>");
}

// Hover card: photo, price, score, beds, area. All data escaped; photo URL
// must be http(s).
export function hoverCardHtml(it) {
  const photo = (it.photos || []).map(safeUrl).find(Boolean);
  const beds = num(it.bedrooms) === null ? "? beds" : Number(it.bedrooms) === 0 ? "Studio" : `${it.bedrooms} bd`;
  const sc = num(it.score);
  const pill = `<span class="score" style="background:${scoreColor(sc)};color:${scoreTextColor(sc)}">${sc === null ? "—" : sc.toFixed(1)}</span>`;
  const deal = it.deal && it.deal.label && it.deal.label !== "unknown" ? `<span class="deal deal-${escapeHtml(it.deal.label)}">${escapeHtml(it.deal.label)}</span>` : "";
  const area = [it.neighborhood, it.city].filter(Boolean).map((x) => String(x).replace(/_/g, " ")).join(", ");
  return `<div class="hcard">${photo ? `<div class="hcard-img"><img src="${escapeHtml(photo)}" alt="" loading="lazy" referrerpolicy="no-referrer"></div>` : ""}
  <div class="hcard-body"><div class="hcard-top"><b class="hcard-price">${escapeHtml(fmtMoney(it.all_in ?? it.price))}</b><span class="muted">/mo</span>${pill}</div>
  <div class="hcard-title">${escapeHtml(it.title || it.id)}</div>
  <div class="hcard-meta">${escapeHtml(beds)}${it.den ? " + den" : ""}${area ? ` · ${escapeHtml(area)}` : ""} ${deal}</div>
  ${normVerdict(it.verdict) === "needs_info" ? `<div class="hcard-meta muted">Needs info · provisional score</div>` : ""}
  ${isInferred(it) ? `<div class="hcard-meta muted">Location inferred (approximate)</div>` : ""}</div></div>`;
}

// Marker radius grows with score; unscored listings are small.
export function markerRadius(score) {
  const s = num(score);
  if (s === null) return 4.5;
  return Math.round((6 + Math.max(0, Math.min(15, s)) * 0.4) * 10) / 10;
}

const LEGEND = [[14, "13+ urgent"], [10, "10–13 alert"], [6, "5–10"], [1, "0–5"], [-2, "below 0"], [null, "not scored"]];

// opts.embedded: map only (the page already has the filter panel).
// opts.view: scope for listings ("map" default, "table" when embedded in the table page).
// Leaflet loads on first use; until then the box shows a placeholder.
export function mount(el, state, opts = {}) {
  if (globalThis.L) return mountMap(el, state, opts, globalThis.L);
  let dispose = null, gone = false;
  const ph = document.createElement("div");
  ph.className = "loading";
  ph.innerHTML = '<span class="spinner" aria-hidden="true"></span>Loading map…';
  el.replaceChildren(ph);
  const scope = state._scope;
  // Yield after Leaflet evaluates so its parse and the map build are two tasks.
  loadLeaflet().then((Lf) => new Promise((r) => setTimeout(() => r(Lf), 0))).then((Lf) => {
    if (gone) return;
    const prev = state._scope;
    state._scope = scope; // subscriptions made now are dropped with the view
    try { dispose = mountMap(el, state, opts, Lf); } finally { state._scope = prev; }
  }).catch((e) => {
    console.warn(e);
    if (!gone) el.replaceChildren(Object.assign(document.createElement("p"), { className: "msg warn", textContent: "The map could not load. Check the connection and reload the page." }));
  });
  return () => { gone = true; if (dispose) dispose(); };
}

function mountMap(el, state, opts, Lf) {
  const scopeView = opts.view || "map";
  let canvasBox, offPanel = () => {}, layout = null;
  if (opts.embedded) {
    canvasBox = h("div", { class: "mapcanvas embedded" });
    el.replaceChildren(canvasBox);
  } else {
    layout = h("div", { class: "layout map-layout" });
    const aside = h("aside", { class: "side" });
    const content = h("section", { class: "content mapcontent" });
    canvasBox = h("div", { class: "mapcanvas" });
    const fbtn = h("button", { type: "button", class: "btn map-filters only-mobile fbtn", text: "Filters" });
    fbtn.addEventListener("click", () => layout.classList.add("drawer-open"));
    const scrim = h("div", { class: "scrim" });
    scrim.addEventListener("click", () => layout.classList.remove("drawer-open"));
    const listBtn = h("a", { class: "btn fab only-mobile", href: "#/", text: "List" });
    content.append(canvasBox, fbtn, listBtn);
    const syncList = () => { const q = state.filterQuery(); listBtn.href = `#/${q ? `?${q}` : ""}`; };
    syncList();
    state.subscribe((s, patch) => { if (patch && "filters" in patch) syncList(); });
    layout.append(aside, content, scrim);
    el.replaceChildren(layout);
    offPanel = mountPanel(aside, state, { view: "map", tween });
  }

  const map = Lf.map(canvasBox, { zoomControl: true, preferCanvas: true, zoomSnap: 0.25 }).setView(DEFAULT_CENTER, 11);
  canvasBox._lmap = map; // for browser tests (tap a pin by its position)
  Lf.tileLayer(TILE_URL, { maxZoom: 19, attribution: TILE_ATTRIBUTION }).addTo(map);
  const renderer = Lf.canvas({ padding: 0.5, tolerance: 4 });
  const sfuIcon = Lf.divIcon({ className: "sfu-pin", html: "<span>SFU</span>", iconSize: [38, 22], iconAnchor: [19, 11] });
  Lf.marker([SFU.lat, SFU.lon], { icon: sfuIcon, title: SFU.label, keyboard: false }).addTo(map);
  const layer = Lf.layerGroup().addTo(map);

  // Count and legend overlays (static markup, no data).
  const Info = Lf.Control.extend({ onAdd() { const d = Lf.DomUtil.create("div", "map-info"); d.innerHTML = '<b class="mi-n">0</b> <span class="mi-t">on map</span>'; return d; } });
  const info = new Info({ position: "topright" }).addTo(map);
  const Legend = Lf.Control.extend({ onAdd() {
    const d = Lf.DomUtil.create("div", "map-legend");
    d.innerHTML = `<div class="ml-h">Score</div>${LEGEND.map(([s, t]) => `<div class="ml-r"><i style="background:${scoreColor(s)}"></i>${t}</div>`).join("")}<div class="ml-r"><i class="ring"></i>inferred location</div>`;
    return d;
  } });
  new Legend({ position: "bottomleft" }).addTo(map);
  const infoN = info.getContainer().querySelector(".mi-n");
  const infoT = info.getContainer().querySelector(".mi-t");

  const canHover = typeof matchMedia === "function" && matchMedia("(hover: hover)").matches;
  const markers = new Map(); // id -> circleMarker
  let lastN = null, first = true, hl = null;

  const styleOf = (it, on) => {
    const sc = num(it.score), inf = isInferred(it), c = scoreColor(sc);
    const r = markerRadius(sc) + (on ? 4 : 0);
    return { radius: r, color: on ? "#1F4E5A" : inf ? c : "#ffffff", weight: on ? 3 : inf ? 2 : 1.2,
      dashArray: inf && !on ? "3 3" : null, fillColor: c, fillOpacity: inf ? 0.35 : sc === null ? 0.6 : 0.9 };
  };

  const empty = h("div", { class: "map-empty", hidden: true });
  canvasBox.append(empty);
  let fitted = "";
  const calm = pacer(350);
  // Fit the view to the shown markers, after the filters settle (not on every
  // slider step), and only when the bounds changed.
  const refit = debounce((b, instant) => {
    const key = JSON.stringify(b);
    if (!b || key === fitted) return;
    fitted = key;
    const pad = { padding: [36, 36], maxZoom: 15 };
    if (instant || reduced()) map.fitBounds(b, { ...pad, animate: false });
    else map.flyToBounds(b, { ...pad, duration: 0.6, easeLinearity: 0.3 });
  }, 400);

  // One marker per listing id, created on first show and reused; a filter
  // change only adds or removes markers from the layer.
  const makeMarker = (it, id, lat, lon) => {
    const m = Lf.circleMarker([lat, lon], { renderer, bubblingMouseEvents: false, ...styleOf(it, false) });
    if (canHover) m.bindTooltip(() => hoverCardHtml(m._item), { direction: "top", offset: [0, -6], className: "hcard-tip", opacity: 1 });
    m.on("mouseover", () => { if (state.hoverId !== id) state.set({ hoverId: id }); });
    m.on("mouseout", () => { if (state.hoverId === id) state.set({ hoverId: null }); });
    m.on("click", () => {
      if (canHover) location.hash = `#/l/${encodeURIComponent(id)}`;
      else openCard(m._item);
    });
    return m;
  };
  const pool = new Map(); // id -> marker (all ever shown)

  // Touch screens: a tapped pin opens a card at the bottom of the map.
  const card = h("div", { class: "map-card", hidden: true, role: "dialog", "aria-label": "Listing" });
  canvasBox.append(card);
  Lf.DomEvent.disableClickPropagation(card);
  Lf.DomEvent.disableScrollPropagation(card);
  const closeCard = () => { card.hidden = true; card.replaceChildren(); };
  function openCard(it) {
    const id = String(it.id);
    card.innerHTML = `${hoverCardHtml(it)}<div class="map-card-actions"><a class="btn primary" href="#/l/${encodeURIComponent(id)}">Open listing</a><button type="button" class="btn ghost" data-close>Close</button></div>`;
    card.querySelector("[data-close]").addEventListener("click", closeCard);
    card.hidden = false;
    if (state.hoverId !== id) state.set({ hoverId: id });
  }
  map.on("click", closeCard);

  function render() {
    const shown = filterListings(scopeListings(state.listings, scopeView, state.filters), state.filters);
    // draw low scores first so high scores sit on top
    const ordered = shown.slice().sort((a, b) => (num(a.score) ?? -99) - (num(b.score) ?? -99));
    const next = new Map();
    for (const it of ordered) {
      const lat = num(it.lat), lon = num(it.lon);
      if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
      const id = String(it.id);
      let m = pool.get(id);
      if (!m) { m = makeMarker(it, id, lat, lon); pool.set(id, m); }
      m._item = it;
      next.set(id, m);
    }
    for (const [id, m] of markers) if (!next.has(id)) layer.removeLayer(m);
    // Re-add in score order only when the set changed (keeps z-order right).
    const same = next.size === markers.size && [...next.keys()].every((id) => markers.has(id));
    if (!same) for (const m of next.values()) { if (layer.hasLayer(m)) layer.removeLayer(m); layer.addLayer(m); }
    markers.clear();
    for (const [id, m] of next) markers.set(id, m);
    const placed = markers.size;
    const missing = shown.length - placed;
    if (first || !calm()) { infoN.textContent = String(placed); } else tween(infoN, lastN, placed);
    lastN = placed;
    infoT.textContent = `on map${missing ? ` · ${missing} without coordinates` : ""}`;
    empty.hidden = placed > 0;
    if (!placed) {
      const scoped = scopeListings(state.listings, scopeView, state.filters).length;
      empty.textContent = scoped ? "No listings with a location match these filters." : "No listings to show yet.";
    }
    hl = null;
    highlight();
    const b = bounds([...markers.values()].map((m) => ({ lat: m.getLatLng().lat, lon: m.getLatLng().lng })).concat([{ lat: SFU.lat, lon: SFU.lon }]));
    if (first) { refit(b, true); refit.flush(); } else refit(b, false);
    first = false;
  }

  function highlight() {
    if (hl && markers.get(hl)) markers.get(hl).setStyle(styleOf(markers.get(hl)._item, false));
    hl = null;
    const id = state.hoverId;
    const m = id && markers.get(id);
    if (!m) return;
    m.setStyle(styleOf(m._item, true));
    m.bringToFront();
    hl = id;
  }

  const schedule = frameBatch(render);
  render();
  if (!opts.embedded) enter(canvasBox, { y: 0 });
  let dead = false;
  const fix = () => { if (!dead) map.invalidateSize(); };
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(fix) : null;
  if (ro) ro.observe(canvasBox);
  el._resize = () => setTimeout(fix, 0);
  setTimeout(fix, 0);
  const off = state.subscribe((s, patch) => {
    if (!patch || "filters" in patch || "listings" in patch) schedule();
    else if ("hoverId" in patch) highlight();
  });
  return () => { dead = true; off(); offPanel(); schedule.cancel(); refit.cancel(); if (ro) ro.disconnect(); removeMap(map); };
}
