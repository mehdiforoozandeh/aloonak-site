// Sortable, filterable listings table. Pure helpers are exported for tests.
// No access to document, window or L at import time.
// XSS: every data value goes through esc() (text) or safeUrl()+esc() (URLs)
// before it reaches markup.
import { filterListings as sharedFilter, scopeListings, mountPanel, cityLabel, h, DEFAULTS, normVerdict } from "./filters.mjs";
import { flip, enter, tween, frameBatch, pacer, sameChildren } from "./ui.mjs";

// ---- formatting helpers (pure) ---------------------------------------------

export function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// Only http(s) URLs are rendered as links or images.
export function safeUrl(u) {
  return typeof u === "string" && /^https?:\/\//i.test(u) ? u : null;
}

export function fmtMoney(v) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return "—";
  const n = Math.round(Number(v));
  return (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("en-US");
}

export function fmtDistance(m) {
  if (m === null || m === undefined) return "—";
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;
}

export function fmtDate(s) {
  if (!s) return "—";
  return String(s).slice(0, 10);
}

// The last price change of a listing: {from, to, at}, or null.
export function priceChange(l) {
  const h = Array.isArray(l.price_history) ? l.price_history : [];
  const a = h[h.length - 2], b = h[h.length - 1];
  return a && b && a.price !== b.price ? { from: a.price, to: b.price, at: b.at } : null;
}

export function priceChangeHtml(l) {
  const c = priceChange(l);
  if (!c) return "";
  return `<span class="pchange ${c.to < c.from ? "down" : "up"}" title="Price changed on ${esc(fmtDate(c.at))}">${c.to < c.from ? "▼" : "▲"} was ${esc(fmtMoney(c.from))}</span>`;
}

// When the ad was posted, when Aloonak added it, and when a page last showed it.
export function datesText(l) {
  return [l.posted_at ? `Posted ${fmtDate(l.posted_at)}` : null, `Added ${fmtDate(l.first_seen)}`,
    `Still online ${fmtDate(l.last_seen)}`].filter(Boolean).join(" · ");
}

export function fmtValue(v) {
  if (v === null || v === undefined || v === "") return "—";
  if (v === true) return "yes";
  if (v === false) return "no";
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(Math.round(v * 10) / 10);
  return String(v).replace(/_/g, " ");
}

// Score color scale, the one source of truth for the site (mirrored by
// aloonak/notify/card.py). Bands: 13 = alert.urgent_score, 10 = alert.min_score.
// Brand-derived and colorblind-safe: adjacent bands pass the dataviz validator
// (CVD dE >= 8, normal dE >= 15) on white, cream and deep-teal surfaces.
export function scoreColor(score) {
  if (score === null || score === undefined) return "#9e9e9e";
  if (score >= 13) return "#297445"; // alert.urgent_score: deep green
  if (score >= 10) return "#23a5ab"; // alert.min_score: teal
  if (score >= 5) return "#998f07"; // olive sand
  if (score >= 0) return "#ec6c79"; // blush
  return "#a13c17"; // dark terracotta
}

// Text color on a scoreColor background with at least 4.5:1 contrast.
export function scoreTextColor(score) {
  const c = scoreColor(score);
  return c === "#297445" || c === "#a13c17" ? "#ffffff" : "#16191d";
}

export const SCORE_BANDS = [
  { min: 13, label: "13+ urgent" }, { min: 10, label: "10–13 alert" }, { min: 5, label: "5–10" },
  { min: 0, label: "0–5" }, { min: -Infinity, label: "below 0" },
];

export const DEAL_RANK = { great: 0, good: 1, fair: 2, pricey: 3 };
// Same colors as the Telegram card (aloonak/notify/card.py DEAL_COLORS).
export const DEAL_COLORS = { great: "#1b7f3b", good: "#4caf50", fair: "#c0a000", pricey: "#c0392b", unknown: "#9e9e9e" };

// Item field name -> provenance key in item.prov / item.conf.
const PROV_KEY = { price: "price_cad" };

// Provenance of one item field: {prov: "stated"|"inferred"|"unknown"|null, conf}.
// all_in is derived from price_cad and extras_cad and takes the weaker of the two.
export function fieldProv(l, field) {
  const prov = l.prov || {}, conf = l.conf || {};
  if (field === "all_in") {
    const ks = ["price_cad", "extras_cad"].filter((k) => k in prov);
    if (!ks.length) return { prov: null, conf: null };
    const order = { stated: 0, inferred: 1, unknown: 2 };
    const worst = ks.reduce((a, k) => ((order[prov[k]] ?? 0) > (order[prov[a]] ?? 0) ? k : a), ks[0]);
    const cs = ks.map((k) => conf[k]).filter((c) => typeof c === "number");
    return { prov: prov[worst], conf: cs.length ? Math.min(...cs) : null };
  }
  const k = PROV_KEY[field] || field;
  return { prov: prov[k] ?? null, conf: typeof conf[k] === "number" ? conf[k] : null };
}

// HTML for a value with its provenance: inferred values are italic with "~" and a
// confidence tooltip; unknown values are greyed.
export function provHtml(l, field, text) {
  const { prov, conf } = fieldProv(l, field);
  const t = esc(text);
  if (prov === "inferred") {
    return `${t}${infChip(conf)}`;
  }
  if (prov === "unknown") return `<span class="unknown" title="unknown">${t === "—" ? "?" : t}</span>`;
  return t;
}

// Small "est." chip after an inferred value; the tooltip gives the confidence.
export function infChip(conf) {
  const tip = `inferred${conf !== null && conf !== undefined ? `, confidence ${Number(conf).toFixed(2)}` : ""}`;
  return `<span class="inf-chip" title="${esc(tip)}" tabindex="0">est.</span>`;
}

export function scorePill(score, cls = "") {
  const known = score !== null && score !== undefined;
  return `<span class="score ${cls}" style="background:${scoreColor(score)};color:${scoreTextColor(score)}"${
    known ? "" : ' title="not scored"'}>${esc(known ? Number(score).toFixed(1) : "—")}</span>`;
}

export function dealPill(label) {
  if (!label) return `<span class="unknown">—</span>`;
  return `<span class="deal deal-${esc(label)}">${esc(label)}</span>`;
}

// Coverage markers from C41: `detail_read` and `judged` (absent = unknown, no marker).
export function markersHtml(l) {
  const out = [];
  if (l.detail_read === false) out.push(`<span class="mark mark-read" title="The listing's detail page has not been read yet; fields may be missing.">details not read yet</span>`);
  const risk = Number(l.scam_risk) || 0;
  if (risk >= 0.3) out.push(`<span class="mark ${risk >= 0.6 ? "mark-scam" : "mark-long"}" title="${esc((l.scam_why || []).join("; "))}">scam? ${esc(Math.round(risk * 100))}%</span>`);
  if (l.long_listed) out.push(`<span class="mark mark-long" title="Advertised for ${esc(l.days_up)} days and still not rented. Ask why, or ask for a lower price.">up ${esc(l.days_up)} days</span>`);
  if (l.judged === false) out.push(`<span class="mark mark-judge" title="The AI judge has not reviewed this listing yet.">not judged yet</span>`);
  return out.join("");
}

// ---- columns ---------------------------------------------------------------

export const COLUMNS = [
  { key: "score", label: "Score", get: (l) => l.score, html: (l) => scorePill(l.score) },
  { key: "title", label: "Listing", get: (l) => (l.title || "").toLowerCase(),
    html: (l) => `<a class="title" href="#/l/${encodeURIComponent(l.id)}">${esc(l.title || "(untitled)")}</a>` +
      `<div class="sub">${esc(l.source || "")}${l.sources && l.sources.length > 1 ? ` +${l.sources.length - 1}` : ""}${markersHtml(l)}</div>` },
  { key: "all_in", label: "All-in", num: true, get: (l) => l.all_in, html: (l) => `<span class="money">${provHtml(l, "all_in", fmtMoney(l.all_in))}</span>${priceChangeHtml(l)}` },
  { key: "deal", label: "Deal", get: (l) => (l.deal ? DEAL_RANK[l.deal.label] ?? null : null),
    html: (l) => dealPill(l.deal && l.deal.label) },
  { key: "bedrooms", label: "Beds", num: true, get: (l) => l.bedrooms,
    html: (l) => provHtml(l, "bedrooms", l.bedrooms === 0 ? "studio" : fmtValue(l.bedrooms)) + (l.den ? `<span class="sub-in"> +den</span>` : "") },
  { key: "area_m2", label: "m²", num: true, get: (l) => l.area_m2, html: (l) => provHtml(l, "area_m2", fmtValue(l.area_m2)) },
  { key: "furnished", label: "Furnished", get: (l) => l.furnished, html: (l) => provHtml(l, "furnished", fmtValue(l.furnished)) },
  { key: "neighborhood", label: "Area", get: (l) => (l.neighborhood || l.city || null),
    html: (l) => provHtml(l, "neighborhood", fmtValue(l.neighborhood)) + `<div class="sub">${esc(cityLabel(l.city))}</div>` },
  { key: "transit_m", label: "SkyTrain", num: true, get: (l) => (l.transit ? l.transit.distance_m ?? null : null),
    html: (l) => (l.transit ? `${esc(fmtDistance(l.transit.distance_m))}<div class="sub">${esc(l.transit.station || "")}</div>` : `<span class="unknown">—</span>`) },
  { key: "drive_min_sfu", label: "To SFU", num: true, get: (l) => l.drive_min_sfu,
    html: (l) => provHtml(l, "drive_min_sfu", l.drive_min_sfu === null || l.drive_min_sfu === undefined ? "—" : `${Math.round(l.drive_min_sfu)} min`) },
  { key: "first_seen", label: "Added", get: (l) => l.first_seen || null,
    html: (l) => `${esc(fmtDate(l.first_seen))}<div class="sub">online ${esc(fmtDate(l.last_seen))}</div>` },
];

// ---- sort and filter (pure) ------------------------------------------------

function sortValue(l, key) {
  const col = COLUMNS.find((c) => c.key === key);
  const v = col ? col.get(l) : l[key];
  return v === undefined ? null : v;
}

// Returns a new array sorted by `key` in `dir` ("asc"|"desc"); nulls always last.
export function sortListings(listings, key, dir = "asc") {
  const sign = dir === "desc" ? -1 : 1;
  return listings
    .map((l, i) => ({ l, i, v: sortValue(l, key) }))
    .sort((a, b) => {
      const an = a.v === null, bn = b.v === null;
      if (an || bn) return an && bn ? a.i - b.i : an ? 1 : -1;
      let c;
      if (typeof a.v === "number" && typeof b.v === "number") c = a.v - b.v;
      else c = String(a.v).localeCompare(String(b.v));
      return c !== 0 ? sign * c : a.i - b.i;
    })
    .map((x) => x.l);
}

// Shared filter semantics (filters.mjs): unknown values pass numeric bounds;
// furnished null matches "unknown".
export function filterListings(listings, filters = {}) {
  return sharedFilter(listings, filters);
}

// Thumbnail cell, shown only in the phone card layout (display:none in the
// desktop table, where a lazy image is never fetched).
export function photoCell(l) {
  const ps = Array.isArray(l.photos) ? l.photos : [];
  const u = ps.map(safeUrl).find(Boolean);
  return `<td class="c-photo" aria-hidden="true">${u ? `<img src="${esc(u)}" alt="" loading="lazy" decoding="async" width="88" height="88" referrerpolicy="no-referrer">` : ""}</td>`;
}

// ---- paging (pure) ------------------------------------------------------------
// Long lists render `limit` rows; "Show more" adds `step`. Returns the slice
// end and the count left. A limit below one step counts as one step.
export function pageWindow(total, limit, step = PAGE) {
  const n = Math.max(0, Number(total) || 0);
  const end = Math.min(n, Math.max(step, Number(limit) || 0));
  return { end, left: n - end };
}
export const PAGE = 150;

// What an empty listings table says: no pass listings at all (point to the
// needs-info view), or filters hide them all (offer a reset).
export function emptyMessage(listings, filters) {
  const all = listings || [];
  const pass = scopeListings(all, "table", filters).length;
  const needs = all.filter((l) => normVerdict(l && l.verdict) === "needs_info").length;
  if (!pass) return { kind: "none", text: "No confirmed listings yet.", needs };
  return { kind: "filtered", text: "No listings match these filters.", needs };
}

// ---- view ------------------------------------------------------------------

let sortKey = "score";
let sortDir = "desc";
let showRejected = false;
let splitMap = null; // null = default by width

const DESC_FIRST = ["score", "area_m2", "first_seen"];

function rejectedRows(R) {
  return R.map((r) => {
    const u = safeUrl(r.url);
    const t = esc(r.title || "(untitled)");
    return `<tr><td class="c-title">${u ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${t}</a>` : t}<div class="sub">${esc(r.source || "")}</div></td>
    <td class="num">${esc(fmtMoney(r.all_in))}</td><td>${esc(cityLabel(r.city))}</td><td class="reasons">${(Array.isArray(r.reasons) ? r.reasons : []).map((x) => `<span class="reason">${esc(x)}</span>`).join("")}</td></tr>`;
  }).join("");
}

export function mount(el, state) {
  const layout = h("div", { class: "layout" });
  const aside = h("aside", { class: "side" });
  const content = h("section", { class: "content" });
  layout.append(aside, content, h("div", { class: "scrim" }));
  el.append(layout);
  layout.querySelector(".scrim").addEventListener("click", () => layout.classList.remove("drawer-open"));
  const offPanel = mountPanel(aside, state, { view: "table", tween });

  content.innerHTML = `
  <div class="toolbar">
    <div class="tb-title"><h1>Listings</h1><p class="tb-sub"><b class="n-shown">0</b> passing listings, ranked by score</p></div>
    <div class="tb-actions">
      <button type="button" class="btn ghost only-mobile fbtn" data-act="filters">Filters</button>
      <label class="sortsel only-mobile"><span class="sr">Sort</span><select data-act="sort"></select></label>
      <button type="button" class="btn ghost hide-mobile" data-act="split" aria-pressed="false">Map</button>
      <button type="button" class="btn ghost" data-act="rejected" aria-pressed="false">Rejected</button>
    </div>
  </div>
  <p class="legend-line"><span class="inf-chip">est.</span> = inferred by the judge (hover for confidence) · <span class="unknown">grey</span> = unknown · <span class="mark mark-read">details not read yet</span> <span class="mark mark-judge">not judged yet</span></p>
  <a class="btn fab only-mobile" data-act="tomap" href="#/map">Map</a>
  <div class="split"><div class="tablewrap main-t"><table class="listings"><thead><tr></tr></thead><tbody></tbody></table><div class="empty" hidden></div><div class="more-row" hidden><button type="button" class="btn ghost" data-act="more"></button></div></div><div class="mappane" hidden></div></div>
  <section class="rejected" hidden><h2>Rejected listings</h2><p class="muted">Listings that failed a hard filter. They are not scored.</p><div class="rej-body"></div></section>`;

  const thead = content.querySelector("thead tr");
  const tbody = content.querySelector("tbody");
  const empty = content.querySelector(".empty");
  const nShown = content.querySelector(".n-shown");
  const splitBox = content.querySelector(".split");
  const mapPane = content.querySelector(".mappane");
  const rej = content.querySelector(".rejected");
  const sortSel = content.querySelector('select[data-act="sort"]');
  sortSel.innerHTML = COLUMNS.filter((c) => c.key !== "title").flatMap((c) => [
    `<option value="${c.key}:desc">${esc(c.label)} ↓</option>`, `<option value="${c.key}:asc">${esc(c.label)} ↑</option>`]).join("");

  const rows = new Map(); // id -> tr
  const rowFor = (l) => {
    let tr = rows.get(l.id);
    if (!tr) {
      tr = document.createElement("tr");
      tr.dataset.id = l.id;
      tr.innerHTML = photoCell(l) + COLUMNS.map((c) => `<td class="c-${c.key}${c.num ? " num" : ""}" data-label="${esc(c.label)}">${c.html(l)}</td>`).join("");
      rows.set(l.id, tr);
    }
    return tr;
  };

  const drawHead = () => {
    thead.innerHTML = COLUMNS.map((c) => {
      const on = c.key === sortKey;
      const aria = on ? (sortDir === "asc" ? "ascending" : "descending") : "none";
      return `<th class="c-${c.key}${c.num ? " num" : ""}" aria-sort="${aria}"><button type="button" data-sort="${c.key}">${esc(c.label)}<span class="arrow" aria-hidden="true">${on ? (sortDir === "asc" ? "↑" : "↓") : "↕"}</span></button></th>`;
    }).join("");
    sortSel.value = `${sortKey}:${sortDir}`;
  };

  let lastN = null;
  let first = true;
  let limit = PAGE;
  const moreRow = content.querySelector(".more-row");
  const moreBtn = moreRow.querySelector("button");
  const fab = content.querySelector(".fab");
  fab.href = `#/map${state.filterQuery() ? `?${state.filterQuery()}` : ""}`;
  const calm = pacer(350);
  // Rows load on as the "Show more" row nears the viewport.
  const io = typeof IntersectionObserver === "function"
    ? new IntersectionObserver((es) => { if (es[0].isIntersecting && !moreRow.hidden) { limit += PAGE; draw(); } }, { rootMargin: "600px 0px" }) : null;
  if (io) io.observe(moreRow);
  const showEmpty = (on) => {
    empty.hidden = !on;
    if (!on) return;
    const m = emptyMessage(state.listings, state.filters);
    empty.replaceChildren(h("p", { class: "empty-t", text: m.text }));
    if (m.kind === "none" && m.needs) {
      empty.append(h("p", {}, document.createTextNode(`${m.needs} listing${m.needs === 1 ? "" : "s"} could pass but miss a hard-filter fact. `),
        h("a", { href: "#/needs-info", text: "See listings that need info" })));
    } else if (m.kind === "filtered") {
      const b = h("button", { type: "button", class: "btn ghost", text: "Reset filters" });
      b.addEventListener("click", () => state.setFilters({ ...DEFAULTS }));
      empty.append(h("p", {}, b));
    }
  };
  const draw = () => {
    const scoped = scopeListings(state.listings, "table", state.filters);
    const list = sortListings(filterListings(scoped, state.filters), sortKey, sortDir);
    const win = pageWindow(list.length, limit);
    const next = list.slice(0, win.end).map(rowFor);
    const update = () => { if (!sameChildren(tbody, next)) tbody.replaceChildren(...next); };
    // FLIP reordering only when calm and short; a drag or a long list just swaps rows.
    const animate = calm() && win.end <= 120;
    if (first || !animate || sameChildren(tbody, next)) { update(); first = false; } else flip(() => tbody.children, update);
    showEmpty(list.length === 0);
    moreRow.hidden = win.left <= 0;
    moreBtn.textContent = `Show ${Math.min(PAGE, win.left)} more (${win.left} left)`;
    if (animate) tween(nShown, lastN, list.length); else nShown.textContent = String(list.length);
    lastN = list.length;
  };
  const schedule = frameBatch(draw);

  const setSplit = async (on) => {
    splitMap = on;
    content.querySelector('[data-act="split"]').setAttribute("aria-pressed", on ? "true" : "false");
    splitBox.classList.toggle("on", on);
    mapPane.hidden = !on;
    if (on && !mapPane._off) {
      const m = await import("./map.mjs");
      mapPane._off = m.mount(mapPane, state, { embedded: true, view: "table" });
      enter(mapPane, { y: 0 });
    }
    if (mapPane._resize) mapPane._resize();
  };

  content.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-sort]");
    if (b) {
      const k = b.dataset.sort;
      if (k === sortKey) sortDir = sortDir === "asc" ? "desc" : "asc";
      else { sortKey = k; sortDir = DESC_FIRST.includes(k) ? "desc" : "asc"; }
      drawHead(); draw();
      return;
    }
    const actEl = e.target.closest("button[data-act]");
    const act = actEl && actEl.dataset.act;
    if (act === "filters") { layout.classList.add("drawer-open"); return; }
    if (act === "split") { setSplit(!splitMap); return; }
    if (act === "more") { limit += PAGE; draw(); return; }
    if (act === "rej-more") { rejLimit += 200; drawRejected(); return; }
    if (act === "rejected") {
      showRejected = !showRejected;
      actEl.setAttribute("aria-pressed", String(showRejected));
      rej.hidden = !showRejected;
      if (showRejected) {
        rejLimit = 200;
        drawRejected();
        enter(rej);
        rej.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      return;
    }
    const tr = e.target.closest("tbody tr[data-id]");
    if (tr && !e.target.closest("a") && !e.target.closest(".inf-chip")) location.hash = `#/l/${encodeURIComponent(tr.dataset.id)}`;
  });
  // Rejected list: loaded on demand, rendered 200 rows at a time.
  let rejLimit = 200;
  const rejBody = content.querySelector(".rej-body");
  function drawRejected() {
    const R = state.rejected || [];
    if (!R.length) {
      if (typeof state.loadRejected === "function" && !state._rejTried) {
        state._rejTried = true;
        rejBody.innerHTML = `<p class="muted">Loading rejected listings…</p>`;
        state.loadRejected().then(() => { if (showRejected) drawRejected(); });
        return;
      }
      rejBody.innerHTML = `<p class="muted">No rejected listings in this export.</p>`;
      return;
    }
    const win = pageWindow(R.length, rejLimit, 200);
    rejBody.innerHTML = `<div class="tablewrap"><table class="listings rejected-t"><thead><tr><th>Listing</th><th class="num">All-in</th><th>City</th><th>Reasons</th></tr></thead><tbody>${rejectedRows(R.slice(0, win.end))}</tbody></table></div>` +
      (win.left > 0 ? `<div class="more-row"><button type="button" class="btn ghost" data-act="rej-more">Show ${Math.min(200, win.left)} more (${win.left} left)</button></div>` : "");
  }
  sortSel.addEventListener("change", () => { [sortKey, sortDir] = sortSel.value.split(":"); drawHead(); draw(); });

  let hoverT;
  tbody.addEventListener("mouseover", (e) => {
    const tr = e.target.closest("tr[data-id]");
    clearTimeout(hoverT);
    if (!tr || state.hoverId === tr.dataset.id) return;
    state.set({ hoverId: tr.dataset.id });
  });
  tbody.addEventListener("mouseleave", () => { hoverT = setTimeout(() => state.set({ hoverId: null }), 80); });

  const markHover = () => {
    tbody.querySelector("tr.hl")?.classList.remove("hl");
    if (state.hoverId && rows.has(state.hoverId)) rows.get(state.hoverId).classList.add("hl");
  };

  drawHead();
  draw();
  enter(content.querySelector(".tablewrap"));
  const wide = typeof innerWidth === "number" && innerWidth >= 1400;
  if (splitMap === true || (splitMap === null && wide)) setSplit(true);
  else splitMap = false;
  const off = state.subscribe((s, patch) => {
    if (!patch || "filters" in patch || "listings" in patch) { limit = PAGE; schedule(); }
    if (patch && "filters" in patch) fab.href = `#/map${state.filterQuery() ? `?${state.filterQuery()}` : ""}`;
    if (patch && "hoverId" in patch) markHover();
    if (patch && "rejected" in patch && showRejected) drawRejected();
  });
  return () => { off(); offPanel(); schedule.cancel(); if (io) io.disconnect(); if (typeof mapPane._off === "function") mapPane._off(); };
}
