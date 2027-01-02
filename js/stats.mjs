// Statistics panel (C16, redesigned in C42). Pure computation is exported for
// tests; all DOM work happens inside mount(). No DOM, window or L access at
// import time. The string SVG builders below (histogramSvg, scatterSvg,
// barsSvg) are kept for their tests; the live charts are built in mount().
import { filterListings, scopeListings, mountPanel, normVerdict, cityLabel, bedLabel, h, DEFAULTS as resetDefaults } from "./filters.mjs";
const resetFilters = () => ({ ...resetDefaults });
import { scoreColor, DEAL_COLORS, fmtMoney } from "./table.mjs";
import { linear, niceDomain, ticks, band, jitter, fmtK, svg, el as sel, layer, tooltip } from "./charts.mjs";
import { tween, enterAll, frameBatch, pacer } from "./ui.mjs";

// Small-sample threshold: a statistic computed from fewer rows is greyed out.
// Mirrors deal.min_label_comps (config.toml, default 5); the static site cannot
// read config.toml, so mount() accepts state.market.min_n as an override.
export const MIN_N = 5;

const CITIES = ["vancouver", "burnaby", "coquitlam", "port_moody"];
const BUILDING_TYPES = ["high_rise", "low_rise", "house", "other"];
const FURNISHED = ["full", "partial", "none"];

// ---------- pure statistics ----------

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const has = (a) => Array.isArray(a) && a.length > 0;

// Quantile by linear interpolation between order statistics (R type 7).
function quantile(sorted, p) {
  if (!sorted.length) return null;
  const h = (sorted.length - 1) * p;
  const lo = Math.floor(h);
  const hi = Math.ceil(h);
  return sorted[lo] + (h - lo) * (sorted[hi] - sorted[lo]);
}

export function median(values) {
  const v = values.map(num).filter((x) => x !== null).sort((a, b) => a - b);
  return quantile(v, 0.5);
}

export function summary(values) {
  const v = (values || []).map(num).filter((x) => x !== null).sort((a, b) => a - b);
  const n = v.length;
  if (!n) return { n: 0, min: null, q1: null, median: null, q3: null, max: null, mean: null };
  return {
    n,
    min: v[0],
    q1: quantile(v, 0.25),
    median: quantile(v, 0.5),
    q3: quantile(v, 0.75),
    max: v[n - 1],
    mean: v.reduce((s, x) => s + x, 0) / n,
  };
}

// Bins are [x0, x1), aligned to multiples of binWidth; the last bin holds max.
export function histogram(values, binWidth) {
  const v = (values || []).map(num).filter((x) => x !== null);
  if (!v.length || !(binWidth > 0)) return [];
  const start = Math.floor(Math.min(...v) / binWidth) * binWidth;
  const k = Math.floor((Math.max(...v) - start) / binWidth) + 1;
  const bins = Array.from({ length: k }, (_, i) => ({
    x0: start + i * binWidth,
    x1: start + (i + 1) * binWidth,
    n: 0,
  }));
  for (const x of v) bins[Math.min(k - 1, Math.floor((x - start) / binWidth))].n += 1;
  return bins;
}

// Mid-rank percentile, same definition as deal.pct in docs/STATS.md:
// 100 * (count below + 0.5 * count equal) / n. Null when n = 0.
export function percentileOf(value, values) {
  const x = num(value);
  const v = (values || []).map(num).filter((y) => y !== null);
  if (x === null || !v.length) return null;
  let below = 0;
  let equal = 0;
  for (const y of v) {
    if (y < x) below += 1;
    else if (y === x) equal += 1;
  }
  return (100 * (below + 0.5 * equal)) / v.length;
}

// Median all_in per value of `key`; null keys group as "unknown". Sorted by median.
export function groupMedian(rows, key, valueKey = "all_in") {
  const groups = new Map();
  for (const r of rows || []) {
    const val = num(r[valueKey]);
    if (val === null) continue;
    const k = r[key] === null || r[key] === undefined || r[key] === "" ? "unknown" : String(r[key]);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(val);
  }
  return [...groups.entries()]
    .map(([k, vs]) => ({ key: k, median: median(vs), n: vs.length }))
    .sort((a, b) => a.median - b.median || a.key.localeCompare(b.key));
}

// Attach listing-only fields (score, source, deal label) to pool rows by id.
export function joinRows(pool, listings) {
  const byId = new Map((listings || []).map((l) => [String(l.id), l]));
  return (pool || []).map((r) => {
    const l = byId.get(String(r.id));
    return {
      ...r,
      id: String(r.id),
      score: l ? num(l.score) : null,
      source: l ? l.source : null,
      label: l && l.deal ? l.deal.label : null,
    };
  });
}

const asList = (v) => (v === null || v === undefined || v === "" || v === "any" ? [] : Array.isArray(v) ? v : [v]);

// cond = {cities, neighborhoods, bedrooms, den, furnished, buildingTypes,
//         minAllIn, maxAllIn, passedOnly, minScore, maxScore, sources}
// Unknown den counts as no den (docs/STATS.md). A price or score bound drops
// rows whose value is unknown.
export function condition(pool, cond = {}) {
  const c = cond || {};
  const furnished = asList(c.furnished);
  const beds = asList(c.bedrooms).map(Number);
  return (pool || []).filter((r) => {
    if (has(c.cities) && !c.cities.includes(r.city)) return false;
    if (has(c.neighborhoods) && !c.neighborhoods.includes(r.neighborhood)) return false;
    if (beds.length && !beds.includes(r.bedrooms)) return false;
    if (c.den === true && r.den !== true) return false;
    if (c.den === false && r.den === true) return false;
    if (furnished.length && !furnished.includes(r.furnished)) return false;
    if (has(c.buildingTypes) && !c.buildingTypes.includes(r.building_type)) return false;
    if (has(c.sources) && !c.sources.includes(r.source)) return false;
    if (c.passedOnly && !r.passed) return false;
    const a = num(r.all_in);
    if (num(c.minAllIn) !== null && (a === null || a < c.minAllIn)) return false;
    if (num(c.maxAllIn) !== null && (a === null || a > c.maxAllIn)) return false;
    const s = num(r.score);
    if (num(c.minScore) !== null && (s === null || s < c.minScore)) return false;
    if (num(c.maxScore) !== null && (s === null || s > c.maxScore)) return false;
    return true;
  });
}

export function labelCounts(rows) {
  const out = { great: 0, good: 0, fair: 0, pricey: 0, unknown: 0 };
  for (const r of rows || []) {
    const k = r.label in out ? r.label : "unknown";
    out[k] += 1;
  }
  return out;
}

// External reference lines for one city (or the metro) and one bedroom count.
// Each line: {label, value, source, date, n} where n is the number of
// published figures averaged.
export function referenceLines(external, city, bedrooms, furnished) {
  const ext = external || {};
  const lines = [];
  const b = num(bedrooms);
  if (b === null) return lines;
  const cmhc = (ext.cmhc || []).filter((r) => r.bedrooms === b && num(r.avg_rent) !== null);
  // Prefer the published city (level "csd") or metro (level "cma") figure; fall
  // back to the unweighted mean of zone rows only when no such row exists.
  const where = city || "metro";
  const lvl = (r) => r.level || (r.city === "metro" ? "cma" : "zone");
  const top = cmhc.filter((r) => r.city === where && lvl(r) === (city ? "csd" : "cma"));
  const cDate = (r) => String(r.year ?? ext.fetched_at ?? "");
  if (top.length) {
    for (const r of top) {
      lines.push({ label: `CMHC ${r.zone} (${city ? "city" : "metro"})`, value: r.avg_rent, source: "CMHC Rental Market Survey", date: cDate(r), n: 1 });
    }
  } else {
    const zones = cmhc.filter((r) => r.city === where && lvl(r) === "zone");
    if (zones.length) {
      const mean = zones.reduce((s, r) => s + r.avg_rent, 0) / zones.length;
      lines.push({ label: `CMHC zone mean (${where}, ${zones.length} zone${zones.length > 1 ? "s" : ""})`, value: mean, source: "CMHC Rental Market Survey", date: cDate(zones[0]), n: zones.length });
    }
  }
  const sc = ext.statcan || {};
  const ask = sc.asking ? num(sc.asking[String(b)]) : null;
  if (ask !== null) {
    lines.push({ label: "StatCan asking (Vancouver CMA)", value: ask, source: "Statistics Canada 46-10-0092-01", date: String(sc.quarter || ""), n: 1 });
  }
  const lr = ext.livrent || {};
  const f = furnished === "full" || furnished === "partial" ? true : furnished === "none" ? false : null;
  // One line per furnished class; without a furnished condition both classes
  // are shown as separate lines, never averaged together.
  for (const fc of f === null ? [true, false] : [f]) {
    const lRows = (lr.avg || []).filter((r) => r.bedrooms === b && r.city === where && r.furnished === fc && num(r.avg_rent) !== null);
    if (!lRows.length) continue;
    const mean = lRows.reduce((s, r) => s + r.avg_rent, 0) / lRows.length;
    lines.push({ label: `liv.rent ${fc ? "furnished" : "unfurnished"} (${where})`, value: mean, source: "liv.rent rent report", date: String(lr.month || ""), n: lRows.length });
  }
  return lines;
}

// ---------- SVG builders (pure, return strings) ----------

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
}
const fmt = (v) => (v === null || v === undefined ? "–" : Math.round(v).toLocaleString("en-US"));
const GREY = "#bbb";
const BLUE = "#3b6fb6";
const HI = "#d9822b";

function linScale(d0, d1, r0, r1) {
  const span = d1 - d0 || 1;
  return (x) => r0 + ((x - d0) / span) * (r1 - r0);
}

export function histogramSvg(bins, { selected = null, refs = [], minN = MIN_N, W = 520, H = 200 } = {}) {
  if (!bins.length) return `<p class="muted">No rows with a price.</p>`;
  const total = bins.reduce((s, b) => s + b.n, 0);
  const pad = { l: 36, r: 10, t: 10, b: 28 };
  const lo = Math.min(bins[0].x0, ...refs.map((r) => r.value));
  const hi = Math.max(bins[bins.length - 1].x1, ...refs.map((r) => r.value));
  const x = linScale(lo, hi, pad.l, W - pad.r);
  const maxN = Math.max(...bins.map((b) => b.n));
  const y = linScale(0, maxN, H - pad.b, pad.t);
  const color = total < minN ? GREY : BLUE;
  let s = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Histogram of all-in rent">`;
  for (const b of bins) {
    const isSel = selected !== null && selected >= b.x0 && (selected < b.x1 || b === bins[bins.length - 1]);
    s += `<rect x="${x(b.x0) + 0.5}" y="${y(b.n)}" width="${Math.max(0, x(b.x1) - x(b.x0) - 1)}" height="${H - pad.b - y(b.n)}" fill="${isSel ? HI : color}"><title>$${fmt(b.x0)}–$${fmt(b.x1)}: n=${b.n}</title></rect>`;
  }
  refs.forEach((r, i) => {
    const xx = x(r.value);
    s += `<line x1="${xx}" x2="${xx}" y1="${pad.t}" y2="${H - pad.b}" stroke="#333" stroke-dasharray="4 3"><title>${esc(r.label)}: $${fmt(r.value)} (${esc(r.source)}, ${esc(r.date)})</title></line>`;
    s += `<text x="${xx + 3}" y="${pad.t + 10 + i * 11}" font-size="9">${esc(r.label.split(" (")[0])}</text>`;
  });
  if (selected !== null) s += `<line x1="${x(selected)}" x2="${x(selected)}" y1="${pad.t}" y2="${H - pad.b}" stroke="${HI}" stroke-width="2"/>`;
  s += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${H - pad.b}" y2="${H - pad.b}" stroke="#666"/>`;
  s += `<text x="${pad.l}" y="${H - 8}" font-size="10">$${fmt(lo)}</text><text x="${W - pad.r}" y="${H - 8}" font-size="10" text-anchor="end">$${fmt(hi)}</text>`;
  s += `<text x="4" y="${pad.t + 8}" font-size="10">${maxN}</text></svg>`;
  return s;
}

export function scatterSvg(rows, { selectedId = null, minN = MIN_N, W = 520, H = 220 } = {}) {
  const pts = rows.filter((r) => num(r.area_m2) !== null && num(r.all_in) !== null);
  if (!pts.length) return `<p class="muted">No rows with both price and area.</p>`;
  const pad = { l: 44, r: 10, t: 10, b: 28 };
  const xs = pts.map((r) => r.area_m2);
  const ys = pts.map((r) => r.all_in);
  const x = linScale(Math.min(...xs), Math.max(...xs), pad.l, W - pad.r);
  const y = linScale(Math.min(...ys), Math.max(...ys), H - pad.b, pad.t);
  const color = pts.length < minN ? GREY : BLUE;
  let s = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="All-in rent versus area">`;
  for (const r of pts) {
    const sel = selectedId !== null && r.id === String(selectedId);
    s += `<circle cx="${x(r.area_m2)}" cy="${y(r.all_in)}" r="${sel ? 6 : 3}" fill="${sel ? HI : color}" fill-opacity="${sel ? 1 : 0.6}"><title>id ${esc(r.id)}: ${fmt(r.area_m2)} m², $${fmt(r.all_in)}</title></circle>`;
  }
  s += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${H - pad.b}" y2="${H - pad.b}" stroke="#666"/><line x1="${pad.l}" x2="${pad.l}" y1="${pad.t}" y2="${H - pad.b}" stroke="#666"/>`;
  s += `<text x="${pad.l}" y="${H - 8}" font-size="10">${fmt(Math.min(...xs))} m²</text><text x="${W - pad.r}" y="${H - 8}" font-size="10" text-anchor="end">${fmt(Math.max(...xs))} m²</text>`;
  s += `<text x="2" y="${pad.t + 8}" font-size="10">$${fmt(Math.max(...ys))}</text><text x="2" y="${H - pad.b}" font-size="10">$${fmt(Math.min(...ys))}</text></svg>`;
  return s;
}

// Horizontal bars; groups below minN are grey and marked "low n".
export function barsSvg(groups, { minN = MIN_N, highlight = null, W = 520 } = {}) {
  if (!groups.length) return `<p class="muted">No groups.</p>`;
  const rowH = 18;
  const pad = { l: 130, r: 90 };
  const H = groups.length * rowH + 6;
  const max = Math.max(...groups.map((g) => g.median));
  const x = linScale(0, max, 0, W - pad.l - pad.r);
  let s = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Median all-in rent by group">`;
  groups.forEach((g, i) => {
    const low = g.n < minN;
    const fill = g.key === highlight ? HI : low ? GREY : BLUE;
    const yy = i * rowH + 3;
    s += `<text x="${pad.l - 4}" y="${yy + 12}" font-size="10" text-anchor="end"${low ? ' fill="#999"' : ""}>${esc(g.key)}</text>`;
    s += `<rect x="${pad.l}" y="${yy}" width="${x(g.median)}" height="${rowH - 4}" fill="${fill}"/>`;
    s += `<text x="${pad.l + x(g.median) + 4}" y="${yy + 12}" font-size="10"${low ? ' fill="#999"' : ""}>$${fmt(g.median)} (n=${g.n}${low ? ", low n" : ""})</text>`;
  });
  return s + `</svg>`;
}


// ---------- grouping (pure) ----------

export const GROUPS = {
  bedrooms: { label: "Bedrooms", key: (l) => (num(l.bedrooms) === null ? "unknown" : l.bedrooms >= 3 ? "3+" : String(l.bedrooms)),
    order: ["0", "1", "2", "3+", "unknown"], name: (k) => (k === "unknown" ? "Unknown" : k === "3+" ? "3+ bd" : bedLabel(Number(k))) },
  city: { label: "City", key: (l) => l.city || "unknown",
    order: ["vancouver", "burnaby", "coquitlam", "port_moody", "other", "unknown"], name: cityLabel },
  furnished: { label: "Furnished", key: (l) => l.furnished || "unknown",
    order: ["full", "partial", "none", "unknown"], name: (k) => ({ full: "Furnished", partial: "Partly", none: "Unfurnished", unknown: "Unknown" }[k] || k) },
  none: { label: "None", key: () => "all", order: ["all"], name: () => "All" },
};

// [{key, name, rows}] in the group's fixed order; empty groups dropped.
export function groupRows(rows, by) {
  const g = GROUPS[by] || GROUPS.none;
  const m = new Map();
  for (const r of rows) { const k = g.key(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
  const keys = [...m.keys()].sort((a, b) => {
    const ia = g.order.indexOf(a), ib = g.order.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
  return keys.map((k) => ({ key: k, name: g.name(k), rows: m.get(k) }));
}

// Headline numbers for the KPI row.
export function kpis(rows) {
  const prices = rows.map((r) => r.all_in);
  const per = rows.filter((r) => num(r.all_in) !== null && num(r.area_m2) > 0).map((r) => r.all_in / r.area_m2);
  const scored = rows.map((r) => r.score).filter((s) => num(s) !== null);
  const labeled = rows.filter((r) => r.deal && ["great", "good", "fair", "pricey"].includes(r.deal.label));
  const goodN = labeled.filter((r) => r.deal.label === "great" || r.deal.label === "good").length;
  return {
    n: rows.length,
    medianAllIn: median(prices),
    medianPerM2: median(per),
    medianScore: median(scored),
    goodShare: labeled.length ? (100 * goodN) / labeled.length : null,
    labeledN: labeled.length,
  };
}

// Count rows per value of `field`, sorted by count descending.
export function countBy(rows, field, nameOf = (k) => k) {
  const m = new Map();
  for (const r of rows) { const k = r[field] ?? "unknown"; m.set(k, (m.get(k) || 0) + 1); }
  return [...m.entries()].map(([key, n]) => ({ key: String(key), name: nameOf(String(key)), n })).sort((a, b) => b.n - a.n || a.key.localeCompare(b.key));
}

// ---------- live view ----------

let groupBy = "bedrooms";

const MARGIN = { l: 92, r: 18, t: 10, b: 30 };
const DEALS = ["great", "good", "fair", "pricey", "unknown"];

function card(title, sub, cls = "") {
  const body = h("div", { class: "cbody" });
  const foot = h("p", { class: "cfoot" });
  const c = h("section", { class: `card chart-card ${cls}` }, h("header", {}, h("h2", { text: title }), sub ? h("p", { class: "csub", text: sub }) : null), body, foot);
  return { root: c, body, foot };
}

function seg(label, options, get, onPick) {
  const wrap = h("div", { class: "seg", role: "group", "aria-label": label });
  for (const [v, t] of options) {
    const b = h("button", { type: "button", "data-v": v, text: t });
    b.addEventListener("click", () => onPick(v));
    wrap.append(b);
  }
  const sync = () => { for (const b of wrap.children) b.setAttribute("aria-pressed", String(b.dataset.v === String(get()))); };
  sync();
  return { root: wrap, sync };
}

function axisX(g, x, y0, y1, fmt, count = 5, opts = {}) {
  const specs = [];
  for (const t of ticks(x.domain[0], x.domain[1], count)) {
    specs.push({ key: `gx${t}`, tag: "line", attrs: { x1: x(t), x2: x(t), y1: y0, y2: y1, class: "grid" } });
    specs.push({ key: `tx${t}`, tag: "text", attrs: { x: x(t), y: y1 + 18, class: "tick", "text-anchor": "middle" }, text: fmt(t) });
  }
  g.update(specs, opts);
}
function axisY(g, y, x0, x1, fmt, count = 5, opts = {}) {
  const specs = [];
  for (const t of ticks(y.domain[0], y.domain[1], count)) {
    specs.push({ key: `gy${t}`, tag: "line", attrs: { x1: x0, x2: x1, y1: y(t), y2: y(t), class: "grid" } });
    specs.push({ key: `ty${t}`, tag: "text", attrs: { x: x0 - 8, y: y(t) + 4, class: "tick", "text-anchor": "end" }, text: fmt(t) });
  }
  g.update(specs, opts);
}

export function ordinal(p) {
  if (p === null || p === undefined) return "—";
  const v = Math.round(p), t = v % 100;
  return `${v}${t >= 11 && t <= 13 ? "th" : { 1: "st", 2: "nd", 3: "rd" }[v % 10] || "th"}`;
}
const pctTxt = ordinal;

export function mount(el, state) {
  const tip = tooltip();
  const coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  const layout = h("div", { class: "layout" });
  const aside = h("aside", { class: "side" });
  const content = h("section", { class: "content stats" });
  const scrim = h("div", { class: "scrim" });
  scrim.addEventListener("click", () => layout.classList.remove("drawer-open"));
  layout.append(aside, content, scrim);
  el.append(layout);
  const offPanel = mountPanel(aside, state, { view: "stats", tween });

  // header + controls
  const fbtn = h("button", { type: "button", class: "btn ghost only-mobile fbtn", text: "Filters" });
  fbtn.addEventListener("click", () => layout.classList.add("drawer-open"));
  const pop = seg("Listings", [["0", "Pass only"], ["1", "Pass + needs info"]], () => (state.filters.withNeedsInfo ? "1" : "0"),
    (v) => state.setFilters({ withNeedsInfo: v === "1" }));
  const grp = seg("Split by", Object.entries(GROUPS).map(([k, g]) => [k, g.label]), () => groupBy, (v) => { groupBy = v; grp.sync(); draw(); });
  content.append(
    h("div", { class: "toolbar" },
      h("div", { class: "tb-title" }, h("h1", { text: "Market statistics" }), h("p", { class: "tb-sub", text: coarse ? "Every chart follows the filters. Tap a mark for details." : "Every chart follows the filters. Drag on the size chart to filter by size and price." })),
      h("div", { class: "tb-actions" }, fbtn)),
    h("div", { class: "controls-row" },
      h("div", { class: "ctl" }, h("span", { class: "ctl-l", text: "Listings" }), pop.root),
      h("div", { class: "ctl" }, h("span", { class: "ctl-l", text: "Split by" }), grp.root)),
    h("p", { class: "caveat" }, h("b", { text: "Read deal labels with care. " }),
      document.createTextNode("The listing pool skews expensive: cheap units rent fast and leave the pool. A listing therefore ranks cheaper against the pool than against the true market, so labels overstate how good a deal is.")));

  // KPIs
  const kp = h("div", { class: "kpis" });
  const KP = [
    ["n", "Listings shown", (v) => String(Math.round(v))],
    ["medianAllIn", "Median all-in", (v) => fmtMoney(v)],
    ["medianPerM2", "Median per m²", (v) => `$${v.toFixed(1)}`],
    ["goodShare", "Great or good deal", (v) => `${Math.round(v)}%`],
    ["medianScore", "Median score", (v) => v.toFixed(1)],
  ];
  const kpEls = {};
  for (const [k, label] of KP) {
    const v = h("div", { class: "kpi-v", text: "—" });
    const s = h("div", { class: "kpi-s" });
    kp.append(h("div", { class: "kpi card" }, h("div", { class: "kpi-l", text: label }), v, s));
    kpEls[k] = { v, s, last: null };
  }
  content.append(kp);

  const grid = h("div", { class: "chart-grid" });
  const cDist = card("All-in rent by group", "Each dot is one listing; the box spans the middle half, the bar marks the median.", "wide");
  const cScat = card("Rent versus size", coarse ? "Dot color is the score band. Tap a dot for details." : "Dot color is the score band. Drag to select a size and price range.");
  const cDeal = card("Deal labels", "Share of listings per label, from the comparison against similar listings.");
  const cRef = card("Versus reference rents", "Median all-in of the shown listings against published averages, by bedrooms.");
  const cCnt = card("Where listings come from", "Click a city bar to filter by city.");
  grid.append(cDist.root, cScat.root, cDeal.root, cRef.root, cCnt.root);
  content.append(grid);
  enterAll([kp, ...grid.children], { y: 10, step: 0.05 });

  // --- chart scaffolds ---
  const mk = (c, label, H) => {
    const s = svg("", label);
    c.body.append(s);
    return { s, H, axes: layer(s, "axes"), marks: layer(s, "marks"), over: layer(s, "over") };
  };
  const D = mk(cDist, "All-in rent distribution by group", 0);
  const S = mk(cScat, "All-in rent versus area, colored by score", 300);
  const DL = mk(cDeal, "Deal label shares by group", 0);
  const R = mk(cRef, "Median rent versus CMHC, StatCan and liv.rent references", 0);
  const C = mk(cCnt, "Listing counts by city and source", 0);
  const legendDeal = h("div", { class: "legend" }, ...DEALS.map((d) => h("span", {}, h("i", { style: `background:${DEAL_COLORS[d]}` }), document.createTextNode(d))));
  cDeal.body.prepend(legendDeal);
  const legendRef = h("div", { class: "legend" },
    h("span", {}, h("i", { class: "lg-ours" }), document.createTextNode("Shown listings (median)")),
    h("span", {}, h("i", { class: "lg-cmhc" }), document.createTextNode("CMHC average")),
    h("span", {}, h("i", { class: "lg-statcan" }), document.createTextNode("StatCan asking")),
    h("span", {}, h("i", { class: "lg-liv" }), document.createTextNode("liv.rent (filled = furnished)")));
  cRef.body.prepend(legendRef);

  // Card widths are read once per draw, before any write (no forced layout
  // between charts); the ResizeObserver below refreshes them.
  const widths = new Map();
  const measure = () => { for (const c of [cDist, cScat, cDeal, cRef, cCnt]) widths.set(c, Math.max(300, Math.round(c.body.clientWidth || 600))); };
  const width = (c) => widths.get(c) || 600;
  let animate = true;
  const anim = () => ({ animate });
  const dotLines = (r, extra = []) => [[fmtMoney(r.all_in), "/mo all-in"], r.title || r.id,
    `${bedLabel(r.bedrooms)}${num(r.area_m2) !== null ? ` · ${Math.round(r.area_m2)} m²` : ""} · ${cityLabel(r.city)}`,
    num(r.score) !== null ? `Score ${Number(r.score).toFixed(1)}` : "Not scored (needs info)", ...extra];
  const open = (r) => { location.hash = `#/l/${encodeURIComponent(r.id)}`; };

  // One delegated listener set per chart: pick(target) -> {lines, click?} | null.
  function hover(chart, pick) {
    const at = (e) => (e.target && e.target._data !== undefined && e.target.parentNode !== null ? pick(e.target) : null);
    chart.s.addEventListener("mousemove", (e) => { const r = at(e); if (r) tip.show(e, r.lines); else tip.hide(); });
    chart.s.addEventListener("mouseleave", () => tip.hide());
    // Touch: the first tap on a mark shows its tooltip, a second tap acts.
    let touch = false, armed = null;
    chart.s.addEventListener("pointerdown", (e) => { touch = e.pointerType !== "mouse"; });
    chart.s.addEventListener("click", (e) => {
      const r = at(e);
      if (!r) { armed = null; tip.hide(); return; }
      if (touch && armed !== e.target) { armed = e.target; tip.show(e, r.click ? [...r.lines, "Tap again to open"] : r.lines); return; }
      armed = null;
      if (r.click) { tip.hide(); r.click(); }
    });
  }

  // --- 1: distribution strip + box per group ---
  function drawDist(rows, refsFor) {
    const W = width(cDist);
    const groups = groupRows(rows.filter((r) => num(r.all_in) !== null), groupBy);
    const rowH = groupBy === "none" ? 90 : 58;
    const H = MARGIN.t + groups.length * rowH + MARGIN.b;
    D.s.setAttribute("viewBox", `0 0 ${W} ${H}`);
    D.s.style.height = `${H}px`;
    const refVals = groups.flatMap((g) => (refsFor(g.key) || []).filter((x) => x.label.startsWith("CMHC")).map((x) => x.value));
    const all = rows.map((r) => r.all_in).filter((v) => num(v) !== null).concat(refVals);
    const x = linear(niceDomain(Math.min(...all, 1000), Math.max(...all, 2500), 6), [MARGIN.l, W - MARGIN.r]);
    const y = band(groups.map((g) => g.key), [MARGIN.t, H - MARGIN.b], 0.18);
    axisX(D.axes, x, MARGIN.t, H - MARGIN.b, fmtK, Math.max(3, Math.round(W / 110)), anim());
    const specs = [], over = [];
    const selId = state.selectedId;
    let selTxt = "";
    for (const g of groups) {
      const y0 = y(g.key), bw = y.bandwidth, cy = y0 + bw / 2;
      const sm = summary(g.rows.map((r) => r.all_in));
      const low = sm.n < MIN_N;
      over.push({ key: `lab${g.key}`, tag: "text", attrs: { x: MARGIN.l - 10, y: cy - 2, class: `glabel${low ? " low" : ""}`, "text-anchor": "end" }, text: g.name });
      over.push({ key: `labn${g.key}`, tag: "text", attrs: { x: MARGIN.l - 10, y: cy + 12, class: "gsub", "text-anchor": "end" }, text: `n=${sm.n}${low ? " · low n" : ""}` });
      specs.push({ key: `wh${g.key}`, tag: "line", attrs: { x1: x(sm.min), x2: x(sm.max), y1: cy, y2: cy, class: "whisker" } });
      specs.push({ key: `bx${g.key}`, tag: "rect", attrs: { x: x(sm.q1), y: y0 + bw * 0.12, width: Math.max(2, x(sm.q3) - x(sm.q1)), height: bw * 0.76, rx: 4, class: `box${low ? " low" : ""}` } });
      for (const r of g.rows) {
        specs.push({ key: `d${r.id}`, tag: "circle", data: r,
          attrs: { cx: x(r.all_in), cy: cy + jitter(r.id) * bw * 0.3, r: 3.5, opacity: 1, class: "dot", fill: scoreColor(num(r.score)) },
          enter: { cx: x(sm.median), opacity: 0 } });
      }
      specs.push({ key: `md${g.key}`, tag: "rect", attrs: { x: x(sm.median) - 1.5, y: y0 + bw * 0.04, width: 3, height: bw * 0.92, rx: 1.5, class: "median" } });
      over.push({ key: `mdt${g.key}`, tag: "text", attrs: { x: x(sm.median), y: y0 + 2, class: "mlabel", "text-anchor": "middle" }, text: fmtMoney(sm.median) });
      for (const ref of refsFor(g.key) || []) {
        if (!ref.label.startsWith("CMHC")) continue;
        over.push({ key: `rf${g.key}`, tag: "line", data: ref, attrs: { x1: x(ref.value), x2: x(ref.value), y1: y0 + bw * 0.06, y2: y0 + bw * 0.94, class: "refline" } });
      }
      const s = selId ? g.rows.find((r) => r.id === String(selId)) : null;
      if (s) {
        over.push({ key: "sel", tag: "circle", data: s, attrs: { cx: x(s.all_in), cy: cy + jitter(s.id) * bw * 0.3, r: 7, class: "selring" } });
        const p = percentileOf(s.all_in, g.rows.map((r) => r.all_in));
        selTxt = `Selected listing: ${fmtMoney(s.all_in)}, ${pctTxt(p)} percentile of ${sm.n} ${g.name === "All" ? "" : `${g.name} `}listings shown (0 = cheapest).`;
      }
    }
    D.marks.update(specs, anim());
    D.over.update(over, anim());
    const rl = D.over.g.querySelector("line.refline");
    cDist.foot.textContent = [selTxt, rl ? "Dashed line: CMHC average rent (sitting tenants; below asking rents)." : groupBy === "bedrooms" ? "" : "Split by bedrooms to see CMHC lines."].filter(Boolean).join(" ");
  }

  // --- 2: scatter with brush ---
  let brush = null;
  function drawScatter(rows) {
    const W = width(cScat), H = S.H;
    S.s.setAttribute("viewBox", `0 0 ${W} ${H}`);
    S.s.style.height = `${H}px`;
    const pts = rows.filter((r) => num(r.area_m2) !== null && num(r.all_in) !== null);
    const m = { l: 56, r: 14, t: 12, b: 34 };
    const xs = pts.map((r) => r.area_m2), ys = pts.map((r) => r.all_in);
    const x = linear(niceDomain(pts.length ? Math.min(...xs) : 20, pts.length ? Math.max(...xs) : 120, 5), [m.l, W - m.r]);
    const y = linear(niceDomain(pts.length ? Math.min(...ys) : 1000, pts.length ? Math.max(...ys) : 2500, 5), [H - m.b, m.t]);
    S.x = x; S.y = y; S.m = m;
    axisX(S.axes, x, m.t, H - m.b, (v) => `${v}`, Math.max(3, Math.round(W / 90)), anim());
    axisY(S.axes2 || (S.axes2 = layer(S.s, "axes")), y, m.l, W - m.r, fmtK, 5, anim());
    S.s.insertBefore(S.axes2.g, S.marks.g);
    S.marks.update(pts.map((r) => ({ key: `p${r.id}`, tag: "circle", data: r,
      attrs: { opacity: 1, cx: x(r.area_m2), cy: y(r.all_in), r: r.id === String(state.selectedId) ? 7 : 4.5, fill: scoreColor(num(r.score)),
        class: `pt${r.id === String(state.selectedId) ? " selpt" : ""}` }, enter: { r: 0, opacity: 0 } })), anim());
    S.over.update([{ key: "xl", tag: "text", attrs: { x: W - m.r, y: H - 4, class: "axlabel", "text-anchor": "end" }, text: "Area, m²" },
      { key: "yl", tag: "text", attrs: { x: m.l + 4, y: m.t + 10, class: "axlabel" }, text: "All-in rent / month" }], anim());
    const f = state.filters;
    const brushed = num(f.minArea) !== null || num(f.maxArea) !== null;
    cScat.foot.replaceChildren(document.createTextNode(`${pts.length} of ${rows.length} listings state both size and price.`));
    if (brushed) {
      const b = h("button", { type: "button", class: "btn-text", text: "Clear size selection" });
      b.addEventListener("click", () => state.setFilters({ minArea: null, maxArea: null, minAllIn: null, maxAllIn: null }));
      cScat.foot.append(document.createTextNode(" "), b);
    }
  }
  // brush: pointer drag on the scatter's background
  const bg = sel("rect", { class: "brush-bg", x: 0, y: 0, width: "100%", height: "100%" });
  S.s.prepend(bg);
  const brushRect = sel("rect", { class: "brush", width: 0, height: 0 });
  S.s.append(brushRect);
  const pt = (e) => { const r = S.s.getBoundingClientRect(); const vb = S.s.viewBox.baseVal; return [(e.clientX - r.left) * (vb.width / r.width), (e.clientY - r.top) * (vb.height / r.height)]; };
  // The brush is for mouse and pen; on touch, a drag scrolls the page and the
  // range sliders filter instead.
  bg.addEventListener("pointerdown", (e) => { if (e.pointerType === "touch") return; brush = { a: pt(e) }; bg.setPointerCapture(e.pointerId); });
  bg.addEventListener("pointermove", (e) => {
    if (!brush) return;
    brush.b = pt(e);
    const [x0, y0] = brush.a, [x1, y1] = brush.b;
    for (const [k, v] of Object.entries({ x: Math.min(x0, x1), y: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) })) brushRect.setAttribute(k, v);
  });
  bg.addEventListener("pointerup", () => {
    const b = brush; brush = null;
    brushRect.setAttribute("width", 0); brushRect.setAttribute("height", 0);
    if (!b || !b.b || Math.abs(b.b[0] - b.a[0]) < 6 || Math.abs(b.b[1] - b.a[1]) < 6) return;
    const [a0, a1] = [S.x.invert(b.a[0]), S.x.invert(b.b[0])].sort((p, q) => p - q);
    const [p0, p1] = [S.y.invert(b.a[1]), S.y.invert(b.b[1])].sort((p, q) => p - q);
    state.setFilters({ minArea: Math.floor(a0), maxArea: Math.ceil(a1), minAllIn: Math.floor(p0 / 25) * 25, maxAllIn: Math.ceil(p1 / 25) * 25 });
  });

  // --- 3: deal labels, 100% stacked per group ---
  function drawDeals(rows) {
    const W = width(cDeal);
    const groups = groupRows(rows, groupBy);
    const rowH = 34;
    const m = { l: MARGIN.l, r: 44, t: 4, b: 8 };
    const H = m.t + groups.length * rowH + m.b;
    DL.s.setAttribute("viewBox", `0 0 ${W} ${H}`);
    DL.s.style.height = `${H}px`;
    const y = band(groups.map((g) => g.key), [m.t, H - m.b], 0.3);
    const x = linear([0, 1], [m.l, W - m.r]);
    const specs = [], over = [];
    for (const g of groups) {
      const c = labelCounts(g.rows.map((r) => ({ label: r.deal ? r.deal.label : null })));
      const tot = g.rows.length || 1;
      let acc = 0;
      over.push({ key: `l${g.key}`, tag: "text", attrs: { x: m.l - 10, y: y(g.key) + y.bandwidth / 2 + 4, class: "glabel", "text-anchor": "end" }, text: g.name });
      over.push({ key: `n${g.key}`, tag: "text", attrs: { x: W - m.r + 6, y: y(g.key) + y.bandwidth / 2 + 4, class: "gsub" }, text: `n=${g.rows.length}` });
      for (const d of DEALS) {
        const w = c[d] / tot;
        const x0 = x(acc), x1 = x(acc + w);
        specs.push({ key: `${g.key}-${d}`, tag: "rect", data: { d, n: c[d], tot, g: g.name },
          attrs: { x: x0 + (acc > 0 ? 1 : 0), y: y(g.key), width: Math.max(0, x1 - x0 - (acc > 0 ? 1 : 0) - (acc + w < 0.999 ? 1 : 0)), height: y.bandwidth, rx: 3, fill: DEAL_COLORS[d], class: "seg-r" } });
        if (x1 - x0 > 34 && c[d]) over.push({ key: `t${g.key}-${d}`, tag: "text", attrs: { x: (x0 + x1) / 2, y: y(g.key) + y.bandwidth / 2 + 4, "text-anchor": "middle", class: `segtxt ${d === "great" || d === "pricey" ? "inv" : ""}` }, text: `${Math.round((100 * c[d]) / tot)}%` });
        acc += w;
      }
    }
    DL.marks.update(specs, anim());
    DL.over.update(over, anim());
    cDeal.foot.textContent = "Labels compare each listing with similar listings in the pool (same bedrooms, den, furnished class). Because the pool skews expensive, every label is likely one step too kind.";
  }

  // --- 4: reference comparison (dot plot by bedrooms) ---
  function drawRefs(rows, refsArgs) {
    const W = width(cRef);
    const beds = ["0", "1", "2", "3"];
    const rowsBy = beds.map((b) => ({ b, rows: rows.filter((r) => num(r.bedrooms) === Number(b)) }));
    const data = rowsBy.map(({ b, rows: rs }) => ({ b, med: median(rs.map((r) => r.all_in)), n: rs.filter((r) => num(r.all_in) !== null).length, refs: referenceLines(refsArgs.ext, refsArgs.city, Number(b), refsArgs.furn) }))
      .filter((d) => d.med !== null || d.refs.length);
    const rowH = 40;
    const m = { l: MARGIN.l, r: 18, t: 6, b: 30 };
    const H = m.t + Math.max(1, data.length) * rowH + m.b;
    R.s.setAttribute("viewBox", `0 0 ${W} ${H}`);
    R.s.style.height = `${H}px`;
    const vals = data.flatMap((d) => [d.med, ...d.refs.map((r) => r.value)]).filter((v) => num(v) !== null);
    const x = linear(niceDomain(Math.min(...vals, 1500), Math.max(...vals, 2500), 5), [m.l, W - m.r]);
    const y = band(data.map((d) => d.b), [m.t, H - m.b], 0.2);
    axisX(R.axes, x, m.t, H - m.b, fmtK, Math.max(3, Math.round(W / 110)), anim());
    const specs = [], over = [];
    for (const d of data) {
      const cy = y(d.b) + y.bandwidth / 2;
      over.push({ key: `l${d.b}`, tag: "text", attrs: { x: m.l - 10, y: cy - 1, class: "glabel", "text-anchor": "end" }, text: d.b === "3" ? "3 bd" : bedLabel(Number(d.b)) });
      over.push({ key: `n${d.b}`, tag: "text", attrs: { x: m.l - 10, y: cy + 12, class: "gsub", "text-anchor": "end" }, text: `n=${d.n}` });
      const xsAll = [d.med, ...d.refs.map((r) => r.value)].filter((v) => num(v) !== null);
      specs.push({ key: `rng${d.b}`, tag: "line", attrs: { x1: x(Math.min(...xsAll)), x2: x(Math.max(...xsAll)), y1: cy, y2: cy, class: "dumbbell" } });
      for (const [i, r] of d.refs.entries()) {
        const kind = r.label.startsWith("CMHC") ? "cmhc" : r.label.startsWith("StatCan") ? "statcan" : r.label.includes("unfurnished") ? "liv un" : "liv";
        const sz = 9;
        specs.push({ key: `r${d.b}-${i}-${kind}`, tag: kind.startsWith("liv") ? "rect" : kind === "cmhc" ? "rect" : "circle", data: { ...r, b: d.b },
          attrs: kind === "statcan" ? { cx: x(r.value), cy, r: 5, class: `rm ${kind}` }
            : kind === "cmhc" ? { x: x(r.value) - 2, y: cy - 9, width: 4, height: 18, rx: 2, class: `rm ${kind}` }
            : { x: x(r.value) - sz / 2, y: cy - sz / 2, width: sz, height: sz, rx: 2, class: `rm ${kind.replace(" ", "-")}` } });
      }
      if (d.med !== null) specs.push({ key: `m${d.b}`, tag: "circle", data: { label: `Shown listings, median (n=${d.n})`, value: d.med, source: "this export", date: "" }, attrs: { cx: x(d.med), cy, r: 7, class: "rm ours" } });
    }
    R.marks.update(specs, anim());
    R.over.update(over, anim());
    cRef.foot.textContent = `References for ${refsArgs.city ? cityLabel(refsArgs.city) : "the metro area"}${refsArgs.city ? "" : " (filter one city to compare with that city)"}. CMHC averages what sitting tenants pay, so it sits below asking rents; new buildings sit well above it.`;
  }

  // --- 5: counts by city and source ---
  function drawCounts(rows) {
    const W = width(cCnt);
    const cities = countBy(rows, "city", cityLabel);
    const sources = countBy(rows, "source").slice(0, 8);
    const rowH = 24, gap = 34;
    const H = 22 + cities.length * rowH + gap + 22 + sources.length * rowH + 8;
    C.s.setAttribute("viewBox", `0 0 ${W} ${H}`);
    C.s.style.height = `${H}px`;
    const max = Math.max(1, ...cities.map((c) => c.n), ...sources.map((c) => c.n));
    const x = linear([0, max], [MARGIN.l, W - 48]);
    const specs = [], over = [];
    const sel_ = new Set(state.filters.cities || []);
    const block = (items, y0, kind, title) => {
      over.push({ key: `h${kind}`, tag: "text", attrs: { x: 0, y: y0 + 12, class: "blocktitle" }, text: title });
      items.forEach((c, i) => {
        const y = y0 + 22 + i * rowH;
        over.push({ key: `${kind}l${c.key}`, tag: "text", attrs: { x: MARGIN.l - 10, y: y + 13, class: "glabel", "text-anchor": "end" }, text: c.name });
        specs.push({ key: `${kind}b${c.key}`, tag: "rect", data: { ...c, kind },
          attrs: { x: MARGIN.l, y: y + 3, width: Math.max(2, x(c.n) - MARGIN.l), height: rowH - 8, rx: 3, class: `cbar ${kind}${sel_.has(c.key) ? " on" : ""}` }, enter: { width: 0 } });
        over.push({ key: `${kind}v${c.key}`, tag: "text", attrs: { x: x(c.n) + 6, y: y + 13, class: "gsub" }, text: String(c.n) });
      });
    };
    block(cities, 0, "city", "By city");
    block(sources, 22 + cities.length * rowH + gap - 22, "src", "By source");
    C.marks.update(specs, anim());
    C.over.update(over, anim());
    cCnt.foot.textContent = "";
  }

  // Delegated tooltips and clicks (one listener set per chart, not per mark).
  hover(D, (n) => (n.classList.contains("refline")
    ? { lines: [[fmtMoney(n._data.value), n._data.label], `${n._data.source}, ${n._data.date}`] }
    : n.classList.contains("dot") || n.classList.contains("selring") ? { lines: dotLines(n._data), click: () => open(n._data) } : null));
  hover(S, (n) => (n.tagName === "circle" && n._data && n._data.id !== undefined
    ? { lines: dotLines(n._data, num(n._data.area_m2) > 0 ? [`${(n._data.all_in / n._data.area_m2).toFixed(1)} $/m²`] : []), click: () => open(n._data) } : null));
  hover(DL, (n) => (n._data && n._data.d ? { lines: [[n._data.d, `· ${n._data.g}`], `${n._data.n} of ${n._data.tot} listings (${Math.round((100 * n._data.n) / (n._data.tot || 1))}%)`] } : null));
  hover(R, (n) => (n._data && "value" in n._data ? { lines: [[fmtMoney(n._data.value), n._data.label], [n._data.source, n._data.date].filter(Boolean).join(", ")] } : null));
  hover(C, (n) => (n._data && n._data.kind ? {
    lines: [[String(n._data.n), "listings"], n._data.name],
    click: n._data.kind === "city" ? () => {
      const cur = new Set(state.filters.cities || []);
      if (cur.has(n._data.key)) cur.delete(n._data.key); else cur.add(n._data.key);
      state.setFilters({ cities: [...cur] });
    } : null,
  } : null));

  // Empty state: shown instead of the charts when no listing matches.
  const empty = h("div", { class: "card empty-state", hidden: true });
  content.insertBefore(empty, grid);
  function showEmpty(rows, f) {
    const all = scopeListings(state.listings, "stats", f).length;
    const needsN = (state.listings || []).filter((l) => normVerdict(l.verdict) === "needs_info").length;
    const on = rows.length === 0;
    empty.hidden = !on;
    grid.hidden = on;
    kp.hidden = on;
    if (!on) return;
    const kids = [];
    if (all === 0) {
      kids.push(h("h2", { text: f.withNeedsInfo ? "No listings in this snapshot yet" : "No confirmed listings yet" }));
      if (!f.withNeedsInfo && needsN) {
        const b = h("button", { type: "button", class: "btn primary", text: `Include ${needsN} needs-info listing${needsN === 1 ? "" : "s"}` });
        b.addEventListener("click", () => state.setFilters({ withNeedsInfo: true }));
        kids.push(h("p", { text: `${needsN} listing${needsN === 1 ? "" : "s"} could pass but miss a hard-filter fact.` }), h("p", {}, b));
      }
    } else {
      const b = h("button", { type: "button", class: "btn primary", text: "Reset filters" });
      b.addEventListener("click", () => state.setFilters({ ...resetFilters(), withNeedsInfo: f.withNeedsInfo }));
      kids.push(h("h2", { text: "No listings match these filters" }), h("p", { text: `${all} listing${all === 1 ? "" : "s"} in scope; loosen a filter to see charts.` }), h("p", {}, b));
    }
    empty.replaceChildren(...kids);
  }

  const calm = pacer(350);
  function draw() {
    const f = state.filters;
    const rows = filterListings(scopeListings(state.listings, "stats", f), f);
    // Rapid redraws (slider drags) and large point sets skip transitions.
    animate = calm() && rows.length <= 600;
    pop.sync();
    showEmpty(rows, f);
    if (!rows.length) return;
    measure();
    const k = kpis(rows);
    for (const [key, , fmt] of KP) {
      const e = kpEls[key], v = k[key];
      if (v === null || v === undefined) { e.v.textContent = "—"; e.last = null; }
      else if (animate) { tween(e.v, e.last, v, fmt); e.last = v; }
      else { if (e.v._tw) e.v._tw.stop(); e.v.textContent = fmt(v); e.last = v; }
    }
    kpEls.goodShare.s.textContent = k.labeledN ? `of ${k.labeledN} labeled · overstated, see note` : "";
    kpEls.medianScore.s.textContent = f.withNeedsInfo ? "pass listings only" : "";
    const ext = (state.market || {}).external || {};
    const city = (f.cities || []).length === 1 ? f.cities[0] : null;
    const furn = (f.furnished || []).length === 1 && f.furnished[0] !== "unknown" ? f.furnished[0] : null;
    const refsFor = (key) => (groupBy === "bedrooms" && key !== "unknown" ? referenceLines(ext, city, key === "3+" ? 3 : Number(key), furn) : []);
    drawDist(rows, refsFor);
    drawScatter(rows);
    drawDeals(rows);
    drawRefs(rows, { ext, city, furn });
    drawCounts(rows);
  }

  const schedule = frameBatch(draw);
  draw();
  // Redraw on a width change only (a draw changes heights, which must not loop).
  let lastW = grid.clientWidth;
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver((es) => {
    const w = Math.round(es[0].contentRect.width);
    if (Math.abs(w - lastW) < 2) return;
    lastW = w;
    schedule();
  }) : null;
  if (ro) ro.observe(grid);
  const off = state.subscribe((s, patch) => { if (!patch || "filters" in patch || "listings" in patch || "selectedId" in patch || "market" in patch) schedule(); });
  const hideTip = () => tip.hide();
  window.addEventListener("scroll", hideTip, { passive: true });
  return () => { off(); offPanel(); schedule.cancel(); if (ro) ro.disconnect(); window.removeEventListener("scroll", hideTip); tip.hide(); };
}
