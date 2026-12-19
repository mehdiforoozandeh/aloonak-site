// One shared filter state for the table, the map and the stats.
// Pure helpers (hash round trip, filter logic, facet counts) are exported for
// tests; the filter panel touches the DOM only inside mountPanel().
import { frameBatch } from "./ui.mjs";

// ---- verdicts (C41 contract) -------------------------------------------------
// "pass" | "needs_info" | "fail"; an old "uncertain" counts as needs_info.
export function normVerdict(v) {
  if (v === "uncertain") return "needs_info";
  return v === "pass" || v === "needs_info" || v === "fail" ? v : v ?? null;
}

// Unresolved fields of a needs_info listing (key `unresolved` or `uncertain`).
export function unresolvedOf(l) {
  const u = (l && (l.unresolved || l.uncertain)) || [];
  return Array.isArray(u) ? u.map(String) : [];
}

// Which listings a view shows before the user filters.
// table: pass only; needs: needs_info only; map and stats: pass, plus needs_info
// when filters.withNeedsInfo is on. Fail never shows here.
export function scopeListings(listings, view, filters = {}) {
  const want = view === "needs" ? ["needs_info"]
    : view === "table" ? ["pass"]
    : filters.withNeedsInfo ? ["pass", "needs_info"] : ["pass"];
  return (listings || []).filter((l) => want.includes(normVerdict(l.verdict)));
}

// ---- state shape -------------------------------------------------------------

export const DEFAULTS = Object.freeze({
  minScore: null, maxScore: null,
  minAllIn: null, maxAllIn: null,
  minArea: null, maxArea: null,
  bedrooms: [], furnished: [], cities: [], verdict: [],
  maxLease: null, moveInBy: null,
  hideUnjudged: false, withNeedsInfo: false,
  text: "",
});

export function normalize(f = {}) {
  const out = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) if (f[k] !== undefined) out[k] = f[k];
  for (const k of ["bedrooms", "furnished", "cities", "verdict"]) out[k] = Array.isArray(out[k]) ? out[k] : [];
  out.bedrooms = out.bedrooms.map(Number).filter(Number.isFinite);
  return out;
}

const isNum = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
const has = (a) => Array.isArray(a) && a.length > 0;

// Count of active filters (for the "Filters (n)" button).
export function activeCount(f = {}) {
  const n = normalize(f);
  let c = 0;
  if (isNum(n.minScore) || isNum(n.maxScore)) c++;
  if (isNum(n.minAllIn) || isNum(n.maxAllIn)) c++;
  if (isNum(n.minArea) || isNum(n.maxArea)) c++;
  for (const k of ["bedrooms", "furnished", "cities", "verdict"]) if (has(n[k])) c++;
  if (isNum(n.maxLease)) c++;
  if (n.moveInBy) c++;
  if (n.hideUnjudged) c++;
  if ((n.text || "").trim()) c++;
  return c;
}

// ---- hash round trip -----------------------------------------------------------
// "#/map?score=5~10&price=~2300&beds=1,2" -> {path: "/map", query: "score=..."}

export function splitHash(hash) {
  const h = String(hash || "").replace(/^#/, "");
  const i = h.indexOf("?");
  return i < 0 ? { path: h, query: "" } : { path: h.slice(0, i), query: h.slice(i + 1) };
}

const RANGES = [["score", "minScore", "maxScore"], ["price", "minAllIn", "maxAllIn"], ["area", "minArea", "maxArea"]];
const LISTS = [["beds", "bedrooms"], ["furn", "furnished"], ["city", "cities"], ["verdict", "verdict"]];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TOKEN = /^[a-z0-9_]{1,32}$/;

export function toQuery(filters) {
  const f = normalize(filters);
  const p = new URLSearchParams();
  for (const [k, lo, hi] of RANGES) {
    if (isNum(f[lo]) || isNum(f[hi])) p.set(k, `${isNum(f[lo]) ? Number(f[lo]) : ""}~${isNum(f[hi]) ? Number(f[hi]) : ""}`);
  }
  for (const [k, key] of LISTS) if (has(f[key])) p.set(k, f[key].map(String).join(","));
  if (isNum(f.maxLease)) p.set("lease", String(Number(f.maxLease)));
  if (f.moveInBy && DATE.test(f.moveInBy)) p.set("by", f.moveInBy);
  if (f.hideUnjudged) p.set("judged", "1");
  if (f.withNeedsInfo) p.set("ni", "1");
  if ((f.text || "").trim()) p.set("q", f.text.trim());
  return p.toString();
}

// Unknown or malformed parameters are ignored, never thrown.
export function fromQuery(query) {
  const p = new URLSearchParams(String(query || ""));
  const f = { ...DEFAULTS, bedrooms: [], furnished: [], cities: [], verdict: [] };
  for (const [k, lo, hi] of RANGES) {
    const v = p.get(k);
    if (!v || !v.includes("~")) continue;
    const [a, b] = v.split("~");
    if (isNum(a)) f[lo] = Number(a);
    if (isNum(b)) f[hi] = Number(b);
  }
  for (const [k, key] of LISTS) {
    const v = p.get(k);
    if (!v) continue;
    const xs = v.split(",").map((s) => s.trim()).filter((s) => TOKEN.test(s));
    f[key] = key === "bedrooms" ? xs.map(Number).filter(Number.isFinite) : xs;
  }
  if (isNum(p.get("lease"))) f.maxLease = Number(p.get("lease"));
  if (DATE.test(p.get("by") || "")) f.moveInBy = p.get("by");
  f.hideUnjudged = p.get("judged") === "1";
  f.withNeedsInfo = p.get("ni") === "1";
  f.text = (p.get("q") || "").slice(0, 200);
  return f;
}

export function buildHash(path, filters) {
  const q = toQuery(filters);
  return `#${path || "/"}${q ? `?${q}` : ""}`;
}

// ---- filter logic ------------------------------------------------------------
// Empty filters match everything. A listing with an unknown (null) value passes
// a numeric bound: unknown values are shown, not hidden. furnished null matches
// the value "unknown". `skip` names one facet to ignore (for facet counts).

export function matches(l, filters = {}, skip = null) {
  const f = filters || {};
  const lo = (k) => (skip !== k && isNum(f[k]) ? Number(f[k]) : null);
  const val = (v) => (isNum(v) ? Number(v) : null);
  const s = val(l.score), a = val(l.all_in), m2 = val(l.area_m2);
  if (skip !== "score") {
    if (lo("minScore") !== null && s !== null && s < Number(f.minScore)) return false;
    if (lo("maxScore") !== null && s !== null && s > Number(f.maxScore)) return false;
  }
  if (skip !== "price") {
    if (isNum(f.minAllIn) && a !== null && a < Number(f.minAllIn)) return false;
    if (isNum(f.maxAllIn) && a !== null && a > Number(f.maxAllIn)) return false;
  }
  if (skip !== "area") {
    if (isNum(f.minArea) && m2 !== null && m2 < Number(f.minArea)) return false;
    if (isNum(f.maxArea) && m2 !== null && m2 > Number(f.maxArea)) return false;
  }
  if (skip !== "cities" && has(f.cities) && !f.cities.includes(l.city ?? "unknown")) return false;
  if (skip !== "bedrooms" && has(f.bedrooms) && !f.bedrooms.map(Number).includes(Number(l.bedrooms ?? NaN))) return false;
  if (skip !== "furnished" && has(f.furnished) && !f.furnished.includes(l.furnished ?? "unknown")) return false;
  if (skip !== "verdict" && has(f.verdict) && !f.verdict.includes(l.verdict) && !f.verdict.includes(normVerdict(l.verdict))) return false;
  if (skip !== "lease" && isNum(f.maxLease) && isNum(l.min_lease_months) && Number(l.min_lease_months) > Number(f.maxLease)) return false;
  if (skip !== "moveIn" && f.moveInBy && l.available_from && String(l.available_from).slice(0, 10) > f.moveInBy) return false;
  if (skip !== "judged" && f.hideUnjudged && l.judged === false) return false;
  const text = skip === "text" ? "" : (f.text || "").trim().toLowerCase();
  if (text) {
    const hay = [l.title, l.neighborhood, l.city, l.address, l.summary, l.source].filter(Boolean).join(" ").toLowerCase();
    if (!hay.includes(text)) return false;
  }
  return true;
}

export function filterListings(listings, filters = {}) {
  return (listings || []).filter((l) => matches(l, filters));
}

// Counts per value of `field` among listings that pass every other filter.
export function facetCounts(listings, filters, field, skip) {
  const out = new Map();
  for (const l of listings || []) {
    if (!matches(l, filters, skip)) continue;
    const k = l[field] ?? "unknown";
    out.set(String(k), (out.get(String(k)) || 0) + 1);
  }
  return out;
}

// ---- panel (DOM) ----------------------------------------------------------------

const FURN_LABEL = { full: "Furnished", partial: "Partly", none: "Unfurnished", unknown: "Unknown" };
const CITY_LABEL = { vancouver: "Vancouver", burnaby: "Burnaby", coquitlam: "Coquitlam", port_moody: "Port Moody", unknown: "Unknown" };
export const cityLabel = (c) => CITY_LABEL[c] || String(c ?? "Unknown").replace(/_/g, " ").replace(/\b\w/g, (x) => x.toUpperCase());
export const bedLabel = (b) => (b === null || b === undefined || b === "unknown" ? "?" : Number(b) === 0 ? "Studio" : `${b} bd`);

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined) el.append(c);
  return el;
}
export { h };

function extent(xs) {
  const v = xs.filter(isNum).map(Number);
  return v.length ? [Math.min(...v), Math.max(...v)] : [0, 1];
}

// A two-thumb range slider over a mini histogram. onChange(lo|null, hi|null).
function rangeControl({ label, step, fmt, onChange }) {
  const root = h("div", { class: "fgroup range" });
  const head = h("div", { class: "fhead" }, h("span", { class: "flabel", text: label }), h("span", { class: "fval" }));
  const hist = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  hist.setAttribute("class", "rhist");
  hist.setAttribute("viewBox", "0 0 100 24");
  hist.setAttribute("preserveAspectRatio", "none");
  hist.setAttribute("aria-hidden", "true");
  const a = h("input", { type: "range", step, "aria-label": `${label} minimum` });
  const b = h("input", { type: "range", step, "aria-label": `${label} maximum` });
  const track = h("div", { class: "rtrack" }, h("div", { class: "rfill" }));
  const wrap = h("div", { class: "rwrap" }, track, a, b);
  root.append(head, hist, wrap);
  let dom = [0, 1];
  const fill = track.firstChild;
  const paint = () => {
    const lo = Number(a.value), hi = Number(b.value);
    const span = dom[1] - dom[0] || 1;
    fill.style.left = `${((lo - dom[0]) / span) * 100}%`;
    fill.style.right = `${100 - ((hi - dom[0]) / span) * 100}%`;
    const full = lo <= dom[0] && hi >= dom[1];
    head.lastChild.textContent = full ? "Any" : `${fmt(lo)} – ${fmt(hi)}`;
    root.classList.toggle("on", !full);
    for (const r of hist.children) {
      const x0 = Number(r.dataset.x0), x1 = Number(r.dataset.x1);
      r.classList.toggle("in", x1 > lo && x0 < hi);
    }
  };
  const emit = () => {
    let lo = Number(a.value), hi = Number(b.value);
    if (lo > hi) { [lo, hi] = [hi, lo]; }
    paint();
    onChange(lo <= dom[0] ? null : lo, hi >= dom[1] ? null : hi);
  };
  a.addEventListener("input", () => { if (Number(a.value) > Number(b.value)) a.value = b.value; emit(); });
  b.addEventListener("input", () => { if (Number(b.value) < Number(a.value)) b.value = a.value; emit(); });
  return {
    root,
    // values: the in-scope numbers (for domain and histogram); counted: values passing other filters
    update(values, counted, lo, hi) {
      const [mn, mx] = extent(values);
      dom = [Math.floor(mn / step) * step, Math.ceil(mx / step) * step || step];
      if (dom[1] <= dom[0]) dom[1] = dom[0] + Number(step);
      for (const el of [a, b]) { el.min = dom[0]; el.max = dom[1]; }
      if (document.activeElement !== a) a.value = isNum(lo) ? Math.max(dom[0], lo) : dom[0];
      if (document.activeElement !== b) b.value = isNum(hi) ? Math.min(dom[1], hi) : dom[1];
      const k = 24, w = (dom[1] - dom[0]) / k;
      const bins = new Array(k).fill(0);
      for (const v of counted.filter(isNum)) bins[Math.min(k - 1, Math.max(0, Math.floor((v - dom[0]) / w)))]++;
      const max = Math.max(1, ...bins);
      // The k bars are created once and then only re-sized.
      if (hist.children.length !== k) {
        hist.replaceChildren(...bins.map((_, i) => {
          const r = document.createElementNS("http://www.w3.org/2000/svg", "rect");
          r.setAttribute("x", String((i * 100) / k + 0.4));
          r.setAttribute("width", String(100 / k - 0.8));
          return r;
        }));
      }
      bins.forEach((n, i) => {
        const r = hist.children[i];
        const ht = n ? Math.max(1.5, (n / max) * 22) : 0;
        r.setAttribute("y", String(24 - ht));
        r.setAttribute("height", String(ht));
        r.dataset.x0 = dom[0] + i * w;
        r.dataset.x1 = dom[0] + (i + 1) * w;
      });
      paint();
    },
  };
}

// Toggle chips with live counts. onChange(selectedValues).
function chipControl({ label, labelOf, onChange }) {
  const root = h("div", { class: "fgroup" }, h("div", { class: "fhead" }, h("span", { class: "flabel", text: label })));
  const row = h("div", { class: "chips" });
  root.append(row);
  let sel = [];
  row.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-v]");
    if (!b) return;
    const v = b.dataset.v;
    sel = sel.includes(v) ? sel.filter((x) => x !== v) : [...sel, v];
    onChange(sel);
  });
  return {
    root,
    update(values, counts, selected) {
      sel = (selected || []).map(String);
      const want = [...new Set([...values.map(String), ...sel])];
      const btns = new Map([...row.children].map((b) => [b.dataset.v, b]));
      row.replaceChildren(...want.map((v) => {
        const b = btns.get(v) || h("button", { type: "button", class: "chip", "data-v": v }, h("span", { class: "chip-t", text: labelOf(v) }), h("span", { class: "chip-n" }));
        const n = counts.get(v) || 0;
        b.lastChild.textContent = String(n);
        b.classList.toggle("on", sel.includes(v));
        b.classList.toggle("zero", n === 0 && !sel.includes(v));
        b.setAttribute("aria-pressed", sel.includes(v) ? "true" : "false");
        return b;
      }));
    },
  };
}

// Drawer/sheet behavior: lock page scroll while open, focus the panel, and on
// a phone close the bottom sheet when its header is dragged down.
function sheetGestures(el, handle) {
  const layout = el.closest(".layout");
  if (!layout || typeof MutationObserver !== "function") return () => {};
  const root = document.documentElement;
  const mo = new MutationObserver(() => {
    const open = layout.classList.contains("drawer-open");
    root.classList.toggle("sheet-open", open);
    if (open) { el.scrollTop = 0; el.setAttribute("tabindex", "-1"); el.focus({ preventScroll: true }); }
    else el.style.transform = "";
  });
  mo.observe(layout, { attributes: true, attributeFilter: ["class"] });
  let y0 = null, dy = 0;
  handle.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" || !layout.classList.contains("drawer-open") || e.target.closest("button")) return;
    y0 = e.clientY; dy = 0;
    handle.setPointerCapture(e.pointerId);
    el.style.transition = "none";
  });
  handle.addEventListener("pointermove", (e) => {
    if (y0 === null) return;
    dy = Math.max(0, e.clientY - y0);
    el.style.transform = `translateY(${dy}px)`;
  });
  const end = () => {
    if (y0 === null) return;
    y0 = null;
    el.style.transition = "";
    el.style.transform = "";
    if (dy > 80) layout.classList.remove("drawer-open");
  };
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
  return () => { mo.disconnect(); root.classList.remove("sheet-open"); };
}

// opts.view: "table" | "needs" | "map" | "stats"
export function mountPanel(el, state, opts = {}) {
  const view = opts.view || "table";
  const set = (patch) => state.setFilters(patch);
  const scoped = () => scopeListings(state.listings, view, state.filters);

  const count = h("div", { class: "fcount" }, h("b", { class: "fcount-n", text: "0" }), h("span", { text: " matches" }));
  const reset = h("button", { type: "button", class: "btn-text", text: "Reset" });
  reset.addEventListener("click", () => set({ ...DEFAULTS, withNeedsInfo: state.filters.withNeedsInfo }));
  const close = h("button", { type: "button", class: "btn-icon fclose", "aria-label": "Close filters", text: "×" });
  close.addEventListener("click", () => el.closest(".layout")?.classList.remove("drawer-open"));
  const grip = h("div", { class: "sheet-grip", "aria-hidden": "true" });
  const head = h("div", { class: "fpanel-head" }, grip, h("h2", { text: "Filters" }), count, reset, close);
  // Phone bottom sheet: a sticky "Show N" button closes it.
  const showBtn = h("button", { type: "button", class: "btn primary sheet-show" });
  showBtn.addEventListener("click", () => el.closest(".layout")?.classList.remove("drawer-open"));
  const foot = h("div", { class: "fpanel-foot" }, showBtn);

  const search = h("input", { type: "search", class: "fsearch", placeholder: "Search title, area, address", "aria-label": "Search" });
  let st;
  search.addEventListener("input", () => { clearTimeout(st); st = setTimeout(() => set({ text: search.value }), 150); });

  const money = (v) => `$${Math.round(v).toLocaleString("en-US")}`;
  const score = rangeControl({ label: "Score", step: 0.5, fmt: (v) => v.toFixed(1), onChange: (lo, hi) => set({ minScore: lo, maxScore: hi }) });
  const price = rangeControl({ label: "All-in rent", step: 25, fmt: money, onChange: (lo, hi) => set({ minAllIn: lo, maxAllIn: hi }) });
  const beds = chipControl({ label: "Bedrooms", labelOf: (v) => bedLabel(v), onChange: (v) => set({ bedrooms: v.map(Number) }) });
  const furn = chipControl({ label: "Furnished", labelOf: (v) => FURN_LABEL[v] || v, onChange: (v) => set({ furnished: v }) });
  const city = chipControl({ label: "City", labelOf: cityLabel, onChange: (v) => set({ cities: v }) });

  const lease = h("select", { "aria-label": "Minimum lease at most" },
    ...[["", "Any"], ["1", "1 month"], ["6", "6 months"], ["12", "12 months"]].map(([v, t]) => h("option", { value: v, text: t })));
  lease.addEventListener("change", () => set({ maxLease: lease.value === "" ? null : Number(lease.value) }));
  const by = h("input", { type: "date", "aria-label": "Move in by" });
  by.addEventListener("change", () => set({ moveInBy: by.value || null }));
  const leaseG = h("div", { class: "fgroup two" },
    h("label", {}, h("span", { class: "flabel", text: "Min. lease at most" }), lease),
    h("label", {}, h("span", { class: "flabel", text: "Move in by" }), by));

  const toggle = (label, key, hint) => {
    const i = h("input", { type: "checkbox", role: "switch" });
    i.addEventListener("change", () => set({ [key]: i.checked }));
    const lab = h("label", { class: "switch" }, i, h("span", { class: "switch-ui", "aria-hidden": "true" }), h("span", {}, h("span", { text: label }), hint ? h("small", { class: "muted", text: hint }) : null));
    return { root: lab, input: i };
  };
  const judged = toggle("Hide not-judged listings", "hideUnjudged");
  const needs = toggle("Include needs-info listings", "withNeedsInfo", "Unscored; adds market context");

  const area = h("div", { class: "fgroup area-chip", hidden: true });
  const areaBtn = h("button", { type: "button", class: "chip on" });
  areaBtn.addEventListener("click", () => set({ minArea: null, maxArea: null }));
  area.append(h("div", { class: "fhead" }, h("span", { class: "flabel", text: "Size (from chart brush)" })), areaBtn);

  const body = h("div", { class: "fpanel-body" },
    search,
    view === "needs" ? null : score.root,
    price.root, area, beds.root, furn.root, city.root, leaseG,
    h("div", { class: "fgroup" }, judged.root, view === "map" || view === "stats" ? needs.root : null),
    h("p", { class: "fnote", text: "Unknown values pass every filter. Counts next to each choice update live." }));
  el.replaceChildren(head, body, foot);
  el.classList.add("fpanel");
  const offSheet = sheetGestures(el, head);

  let shownN = null;
  function sync() {
    const f = normalize(state.filters);
    const L = scoped();
    if (document.activeElement !== search) search.value = f.text || "";
    const pick = (skip, key) => L.filter((l) => matches(l, f, skip)).map((l) => l[key]);
    score.update(L.map((l) => l.score), pick("score", "score"), f.minScore, f.maxScore);
    price.update(L.map((l) => l.all_in), pick("price", "all_in"), f.minAllIn, f.maxAllIn);
    const vals = (k) => [...new Set(L.map((l) => String(l[k] ?? "unknown")))].sort((x, y) => x.localeCompare(y, undefined, { numeric: true }));
    beds.update(vals("bedrooms").filter((v) => v !== "unknown"), facetCounts(L, f, "bedrooms", "bedrooms"), f.bedrooms);
    const fo = ["full", "partial", "none", "unknown"];
    furn.update(fo.filter((v) => vals("furnished").includes(v)), facetCounts(L, f, "furnished", "furnished"), f.furnished);
    city.update(vals("city"), facetCounts(L, f, "city", "cities"), f.cities);
    lease.value = isNum(f.maxLease) ? String(f.maxLease) : "";
    if (document.activeElement !== by) by.value = f.moveInBy || "";
    judged.input.checked = !!f.hideUnjudged;
    needs.input.checked = !!f.withNeedsInfo;
    const hasArea = isNum(f.minArea) || isNum(f.maxArea);
    area.hidden = !hasArea;
    if (hasArea) areaBtn.textContent = `${isNum(f.minArea) ? Math.round(f.minArea) : "any"}–${isNum(f.maxArea) ? Math.round(f.maxArea) : "any"} m²  ×`;
    const n = L.filter((l) => matches(l, f)).length;
    const nEl = count.firstChild;
    if (opts.tween && shownN !== null && shownN !== n) opts.tween(nEl, shownN, n, (v) => String(Math.round(v)));
    else nEl.textContent = String(n);
    count.lastChild.textContent = ` of ${L.length}`;
    shownN = n;
    const ac = activeCount(f);
    reset.disabled = ac === 0;
    showBtn.textContent = `Show ${n} listing${n === 1 ? "" : "s"}`;
    // Every "Filters" button of the view shows the active-filter count.
    for (const b of el.closest(".layout")?.querySelectorAll(".fbtn") || []) {
      let c = b.querySelector(".fbtn-n");
      if (!c) { c = h("span", { class: "fbtn-n" }); b.append(c); }
      c.textContent = ac ? String(ac) : "";
      b.setAttribute("aria-label", ac ? `Filters, ${ac} active` : "Filters");
    }
  }
  sync();
  // Counts and histograms follow the filters once per frame, not per input event.
  const schedule = frameBatch(sync);
  schedule(); // once more after the view adds its Filters buttons
  const off = state.subscribe((s, patch) => { if (!patch || "filters" in patch || "listings" in patch) schedule(); });
  return () => { off(); schedule.cancel(); offSheet(); };
}
