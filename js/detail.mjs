// Per-listing page (#/l/<id>). No access to document, window or L at import time.
// render() returns markup in which every data value is escaped (esc) and every
// URL is checked (safeUrl). The page never shows a draft message.
import { esc, safeUrl, fmtMoney, fmtDistance, fmtDate, fmtValue, datesText, priceChangeHtml, scoreColor, scoreTextColor, fieldProv, markersHtml, infChip } from "./table.mjs";
import { normVerdict, unresolvedOf, cityLabel } from "./filters.mjs";
import { anim, enter, enterAll, reduced, loadLeaflet, removeMap } from "./ui.mjs";

// [item field, label, formatter]
const FIELDS = [
  ["price", "Rent", fmtMoney],
  ["all_in", "All-in monthly", fmtMoney],
  ["city", "City", (v) => (v ? cityLabel(v) : "—")],
  ["neighborhood", "Neighborhood", fmtValue],
  ["address", "Address", fmtValue],
  ["bedrooms", "Bedrooms", fmtValue],
  ["den", "Den", fmtValue],
  ["workroom", "Work space", fmtValue],
  ["bathrooms", "Bathrooms", fmtValue],
  ["area_m2", "Area (m²)", fmtValue],
  ["furnished", "Furnished", fmtValue],
  ["building_type", "Building type", fmtValue],
  ["storeys", "Storeys", fmtValue],
  ["year_built", "Year built", fmtValue],
  ["floor", "Floor", fmtValue],
  ["light", "Natural light", fmtValue],
  ["view", "View", fmtValue],
  ["gym", "Gym", fmtValue],
  ["parking", "Parking", fmtValue],
  ["dishwasher", "Dishwasher", fmtValue],
  ["laundry", "Laundry", fmtValue],
  ["shared", "Shared unit", fmtValue],
  ["available_from", "Available from", fmtValue],
  ["min_lease_months", "Minimum lease (months)", fmtValue],
  ["drive_min_sfu", "Drive to SFU (min)", fmtValue],
  ["lat", "Latitude", (v) => (v === null || v === undefined ? "—" : Number(v).toFixed(4))],
  ["lon", "Longitude", (v) => (v === null || v === undefined ? "—" : Number(v).toFixed(4))],
];

const arr = (v) => (Array.isArray(v) ? v : []);
const isNum = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));

function badge(prov, conf) {
  const p = prov || "unknown";
  const c = isNum(conf) ? ` ${Number(conf).toFixed(2)}` : "";
  return `<span class="badge b-${esc(p)}" title="${esc(p)}${c ? `, confidence${c}` : ""}">${esc(p)}${p === "inferred" ? esc(c) : ""}</span>`;
}

function valueCell(l, field, text) {
  const { prov, conf } = fieldProv(l, field);
  const t = esc(text);
  if (prov === "inferred") return `${t}${infChip(conf)}`;
  if (prov === "unknown" || t === "—") return `<span class="unknown">${t === "—" ? "unknown" : t}</span>`;
  return t;
}

function list(items, cls) {
  return items && items.length ? `<ul class="${cls}">${items.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : `<p class="muted">None noted.</p>`;
}

function link(u, text, cls = "") {
  const s = safeUrl(u);
  return s ? `<a class="${cls}" href="${esc(s)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>` : esc(text);
}

// ---- plain-words deal facts (pure) ------------------------------------------

const ord = (p) => { const v = Math.round(p), t = v % 100; return `${v}${t >= 11 && t <= 13 ? "th" : { 1: "st", 2: "nd", 3: "rd" }[v % 10] || "th"}`; };
const scopeWord = { neighborhood: "in the same neighborhood", city: "in the same city", metro: "across the metro area" };

export function dealSentences(l) {
  const d = l.deal;
  if (!d) return ["No deal comparison is available for this listing."];
  const out = [];
  const unit = `${l.bedrooms === 0 ? "studio" : isNum(l.bedrooms) ? `${l.bedrooms}-bedroom` : ""}${l.den ? " + den" : ""} ${l.furnished === "full" || l.furnished === "partial" ? "furnished" : "unfurnished"}`.trim();
  if (isNum(d.pct) && isNum(d.n_comps)) {
    const cheaper = 100 - Number(d.pct);
    out.push(`It costs less than about ${Math.round(cheaper)}% of ${d.n_comps} comparable ${unit} listings ${scopeWord[d.comp_level] || ""} (${ord(d.pct)} percentile, 0 = cheapest).`.replace(/ +\(/, " ("));
  } else if (isNum(d.n_comps)) {
    out.push(`Only ${d.n_comps} comparable listings were found, too few for a reliable rank.`);
  }
  if (isNum(d.delta_cad)) {
    const v = Number(d.delta_cad);
    out.push(v === 0 ? "It is priced at the median of those listings." : `It is ${fmtMoney(Math.abs(v))} ${v < 0 ? "below" : "above"} their median.`);
  }
  if (isNum(d.residual_cad)) {
    const v = Number(d.residual_cad);
    out.push(`A price model that accounts for size, building type and city puts it ${fmtMoney(Math.abs(v))} ${v < 0 ? "below" : "above"} the expected rent.`);
  }
  if (isNum(d.vs_cmhc_cad)) {
    const v = Number(d.vs_cmhc_cad);
    out.push(`It is ${fmtMoney(Math.abs(v))} ${v < 0 ? "below" : "above"} the CMHC average for its zone, adjusted to asking rents.`);
  }
  return out;
}

const DEAL_TITLE = { great: "Great deal", good: "Good deal", fair: "Fair price", pricey: "Pricey", unknown: "Not enough comparables" };

// ---- contact code ----

// The code that starts the contact process when the user pastes it in the Aloonak bot on
// Telegram or gives it to a Claude agent on the laptop. The site itself sends nothing.
export const contactCode = (l) => `AL-${l.id}`;

function contactButton(l) {
  return `<button type="button" class="btn primary" data-act="contact" data-code="${esc(contactCode(l))}">Copy contact code</button>`;
}

export async function copyText(text, nav = globalThis.navigator, doc = globalThis.document) {
  try { await nav.clipboard.writeText(text); return true; } catch { /* old browser, or no permission */ }
  const t = doc.createElement("textarea");
  t.value = text;
  t.setAttribute("readonly", "");
  t.style.position = "fixed";
  t.style.opacity = "0";
  doc.body.append(t);
  t.select();
  let ok = false;
  try { ok = doc.execCommand("copy"); } catch { ok = false; }
  t.remove();
  return ok;
}

function adTextBlock(l) {
  const text = String(l.description || "").trim();
  const n = arr(l.photos).length;
  const seen = isNum(l.photos_seen) ? ` The review looked at ${Math.min(Number(l.photos_seen), n)} of ${n}.` : "";
  return `<section class="card adtext"><h2>Full ad text</h2>${text ? `<div class="ad-body">${esc(text)}</div>` : `<p class="muted">The text of this ad has not been read yet.</p>`}
  ${l.photo_notes ? `<h3>What the photos show</h3><p>${esc(l.photo_notes)}</p>` : ""}<p class="muted small">${n} photo${n === 1 ? "" : "s"}${arr(l.sources).length > 1 ? `, from the one of its ${arr(l.sources).length} ads that has the most` : " in the ad"}.${esc(seen)}</p></section>`;
}

// ---- blocks --------------------------------------------------------------------

function featChip(l, field, label, yesTest = (v) => v === true) {
  const v = l[field];
  const { prov } = fieldProv(l, field);
  if (v === null || v === undefined || prov === "unknown") return `<span class="feat unk" title="${esc(label)}: unknown">${esc(label)}?</span>`;
  const yes = yesTest(v);
  const cls = !yes ? "no" : prov === "inferred" ? "maybe" : "yes";
  return `<span class="feat ${cls}" title="${esc(label)}: ${esc(fmtValue(v))}${prov ? ` (${esc(prov)})` : ""}">${esc(label)}${cls === "maybe" ? " (est.)" : ""}</span>`;
}

function featuresBlock(l) {
  return [
    featChip(l, "furnished", l.furnished === "partial" ? "Partly furnished" : "Furnished", (v) => v === "full" || v === "partial"),
    featChip(l, "laundry", "In-suite laundry", (v) => v === "in_suite"),
    featChip(l, "dishwasher", "Dishwasher"),
    featChip(l, "parking", "Parking", (v) => v && v !== "none" && v !== false),
    featChip(l, "gym", "Gym"),
  ].join("");
}

function specsLine(l) {
  const parts = [];
  if (isNum(l.bedrooms)) parts.push(Number(l.bedrooms) === 0 ? "Studio" : `${l.bedrooms} bd${l.den ? " + den" : ""}`);
  if (isNum(l.bathrooms)) parts.push(`${fmtValue(l.bathrooms)} ba`);
  if (isNum(l.area_m2)) parts.push(`${Math.round(l.area_m2)} m²`);
  if (isNum(l.floor)) parts.push(`floor ${l.floor}`);
  if (l.building_type) parts.push(fmtValue(l.building_type));
  if (l.workroom === "room") parts.push("workroom");
  if (l.light) parts.push(`${l.light} light`);
  if (l.view) parts.push(l.view === "blocked" ? "no view" : `${l.view} view`);
  return parts.map(esc).join('<i aria-hidden="true">·</i>');
}

function galleryBlock(l) {
  const ps = arr(l.photos).map(safeUrl).filter(Boolean);
  if (!ps.length) return `<div class="gallery empty"><img class="g-ph" src="brand/mark_face.svg" alt=""><span>No photos in this listing</span></div>`;
  const thumbs = ps.length > 1 ? `<div class="g-thumbs">${ps.map((p, i) =>
    `<button type="button" class="g-thumb${i === 0 ? " on" : ""}" data-i="${i}" aria-label="Photo ${i + 1}"><img src="${esc(p)}" alt="" loading="lazy" decoding="async" width="76" height="56" referrerpolicy="no-referrer"></button>`).join("")}</div>` : "";
  return `<div class="gallery" data-n="${ps.length}">
    <div class="g-main"><img class="g-img" src="${esc(ps[0])}" alt="Listing photo 1 of ${ps.length}" decoding="async" fetchpriority="high" referrerpolicy="no-referrer">
    ${ps.length > 1 ? `<button type="button" class="g-nav prev" data-step="-1" aria-label="Previous photo">‹</button><button type="button" class="g-nav next" data-step="1" aria-label="Next photo">›</button>` : ""}
    <span class="g-count">1 / ${ps.length}</span></div>${thumbs}</div>`;
}

function statusBlock(l) {
  const v = normVerdict(l.verdict);
  const un = unresolvedOf(l);
  const chips = un.map((f) => `<span class="unres">${esc(fmtValue(f))}?</span>`).join("");
  const vb = v === "pass" ? `<span class="verdict v-pass">Passes your filters</span>`
    : v === "needs_info" ? `<span class="verdict v-needs">Needs info · provisional score</span>`
    : v === "fail" ? `<span class="verdict v-fail">Fails a filter</span>` : "";
  const urg = l.urgency && v === "pass" ? `<span class="verdict v-urgent">Urgency: ${esc(fmtValue(l.urgency))}</span>` : "";
  const marks = markersHtml(l);
  if (!vb && !chips && !marks && !urg) return "";
  return `<div class="status">${vb}${urg}${marks}${chips ? `<div class="unres-row"><span class="muted">Unresolved:</span>${chips}</div>` : ""}</div>`;
}

function scoreBlock(l) {
  const items = arr(l.score_items).filter((x) => x && typeof x === "object");
  if (!items.length) return `<section class="card"><h2>Score breakdown</h2><p class="muted">${l.score === null || l.score === undefined ? "This listing is not scored yet." : "No score items."}</p></section>`;
  const max = Math.max(1, ...items.map((s) => Math.abs(Number(s.points) || 0)));
  const rows = items.slice().sort((a, b) => (Number(b.points) || 0) - (Number(a.points) || 0)).map((s) => {
    const p = Number(s.points) || 0;
    const w = (Math.abs(p) / max) * 50;
    return `<div class="sb-row"><div class="sb-label">${esc(fmtValue(s.rule))}<span class="sb-field">${esc(fmtValue(s.field))}${s.prov === "inferred" ? " · inferred" : ""}</span></div>
    <div class="sb-track"><span class="sb-zero"></span><span class="sb-bar ${p >= 0 ? "pos" : "neg"}${s.prov === "inferred" ? " inf" : ""}" style="${p >= 0 ? "left:50%" : "right:50%"};width:${w.toFixed(2)}%" data-w="${w.toFixed(2)}"></span></div>
    <div class="sb-pts ${p >= 0 ? "pos" : "neg"}">${p > 0 ? "+" : ""}${esc(fmtValue(p))}</div></div>`;
  }).join("");
  const total = items.reduce((s, x) => s + (Number(x.points) || 0), 0);
  return `<section class="card"><h2>Score breakdown</h2><div class="sb">${rows}</div>
  <p class="cfoot">Sum of rules: ${esc(fmtValue(Math.round(total * 10) / 10))}. Hatched bars rest on inferred values.</p></section>`;
}

function dealBlock(l) {
  const d = l.deal;
  const lab = d && d.label ? d.label : "unknown";
  return `<section class="card"><h2>Deal, in plain words</h2>
  <p class="deal-head"><span class="deal deal-${esc(lab)}">${esc(DEAL_TITLE[lab] || lab)}</span></p>
  <ul class="plain">${dealSentences(l).map((s) => `<li>${esc(s)}</li>`).join("")}</ul>
  <p class="caveat small">The comparison pool skews expensive (cheap units rent fast), so this label tends to overstate how good the deal is.</p></section>`;
}

function srcText(src) {
  const u = safeUrl(src);
  if (!u) return esc(fmtValue(src));
  let host = u;
  try { host = new URL(u).hostname.replace(/^www[0-9]?\./, ""); } catch { /* keep */ }
  return `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(host)}</a>`;
}

function locationBlock(l) {
  const t = l.transit, s = l.safety;
  const tr = t ? `<p><b>${esc(t.station || "Station")}</b>${t.line ? ` (${esc(t.line)} line)` : ""}: ${esc(fmtDistance(t.distance_m))}${
    isNum(t.walk_min) ? `, about ${esc(t.walk_min)} min walk` : ""}.</p>` : `<p class="muted">No SkyTrain data.</p>`;
  const drive = isNum(l.drive_min_sfu) ? `<p>About <b>${esc(Math.round(l.drive_min_sfu))} min</b> drive to SFU Burnaby.</p>` : "";
  const sf = s ? `<p>Area safety: <b>${esc(fmtValue(s.level))}</b>${isNum(s.incidents_per_1000) ? `, ${esc(s.incidents_per_1000)} incidents per 1,000 residents` : isNum(s.incidents) ? `, ${esc(s.incidents)} incidents` : ""}
    <span class="muted">(${esc(fmtValue(s.scope))}${s.area ? `, ${esc(s.area)}` : ""}; ${esc(fmtValue(s.year))}; ${srcText(s.source)})</span>.</p>` : `<p class="muted">No safety data.</p>`;
  const hasLoc = isNum(l.lat) && isNum(l.lon);
  const inf = (l.prov || {}).lat === "inferred" ? `<p class="muted small">Location is inferred (approximate).</p>` : "";
  return `<section class="card loc"><h2>Location</h2><div class="loc-grid">${hasLoc ? `<div class="minimap" aria-label="Map of the listing location"></div>` : `<p class="muted">No coordinates.</p>`}
  <div class="loc-txt">${l.address ? `<p>${valueCell(l, "address", l.address)}</p>` : ""}${inf}${tr}${drive}${sf}</div></div></section>`;
}

function factsBlock(l) {
  const rows = FIELDS.map(([k, label, f]) => {
    const { prov, conf } = fieldProv(l, k);
    const v = l[k];
    const shownProv = prov || (v === null || v === undefined ? "unknown" : null);
    return `<tr><th>${esc(label)}</th><td>${shownProv === "inferred" ? esc(f(v)) : valueCell(l, k, f(v))}</td><td>${shownProv ? badge(shownProv, conf) : ""}</td></tr>`;
  });
  if (l.prov && "extras_cad" in l.prov) {
    const val = isNum(l.all_in) && isNum(l.price) ? fmtMoney(l.all_in - l.price) : "—";
    rows.push(`<tr><th>Extras (utilities etc.)</th><td>${esc(val)}</td><td>${badge(l.prov.extras_cad, l.conf ? l.conf.extras_cad : null)}</td></tr>`);
  }
  return `<section class="card facts-card"><h2>All details</h2>
  <p class="legend-line"><span class="badge b-stated">stated</span> in the listing · <span class="badge b-inferred">inferred</span> by the judge, with confidence · <span class="badge b-unknown">unknown</span> not found</p>
  <table class="facts"><tbody>${rows.join("")}</tbody></table></section>`;
}

function sourcesBlock(l) {
  const srcs = arr(l.sources).filter((x) => x && typeof x === "object").length ? arr(l.sources).filter((x) => x && typeof x === "object") : [{ source: l.source, url: l.url }];
  return `<section class="card"><h2>Sources</h2><ul class="srcs">${srcs.map((s) => `<li>${link(s.url, `${s.source || "source"}: ${s.url || ""}`)}</li>`).join("")}</ul>
  <p class="muted small">${esc(datesText(l))}. Status: ${esc(fmtValue(l.status))}.</p>${arr(l.price_history).length > 1 ? `<p class="muted small">Price: ${arr(l.price_history).map((p) => `${esc(fmtMoney(p.price))} (${esc(fmtDate(p.at))})`).join(" → ")}</p>` : ""}</section>`;
}

export function render(l) {
  const sc = l.score === null || l.score === undefined ? null : Number(l.score);
  const lab = l.deal && l.deal.label && l.deal.label !== "unknown" ? l.deal.label : null;
  const place = [l.neighborhood ? fmtValue(l.neighborhood) : null, l.city ? cityLabel(l.city) : null].filter(Boolean).join(", ");
  const tags = arr(l.tags).map((t) => `<span class="tag">${esc(fmtValue(t))}</span>`).join("");
  const scam = `<p class="${isNum(l.scam_risk) && l.scam_risk >= 0.3 ? "warn" : "muted small"}">Scam probability (estimate): ${isNum(l.scam_risk) ? `${esc(Math.round(l.scam_risk * 100))}%` : "not checked yet"}${arr(l.scam_why).length ? `. ${esc(arr(l.scam_why).join("; "))}.` : ""}</p>`;
  return `<article class="detail">
  <nav class="crumbs"><a href="#/" data-act="back">← All listings</a></nav>
  <div class="hero">
    ${galleryBlock(l)}
    <div class="hero-card card">
      <div class="hc-top"><div>
        <div class="price">${fieldProv(l, "all_in").prov === "inferred" ? valueCell(l, "all_in", fmtMoney(l.all_in)) : esc(fmtMoney(l.all_in))}<small>/mo all-in</small></div>${priceChangeHtml(l)}${fieldProv(l, "all_in").prov === "unknown" ? `<div class="muted small">${isNum(l.est_total) && Number(l.est_total) > Number(l.all_in) ? `About ${esc(fmtMoney(l.est_total))} with electricity (estimate).` : "Extras (utilities etc.) not stated; may cost more."}</div>` : ""}
        <div class="hc-sub">${esc(place || "Location unknown")}${lab ? ` <span class="deal deal-${esc(lab)}">${esc(lab)} deal</span>` : ""}</div>
      </div>
      <div class="sbadge" style="background:${scoreColor(sc)};color:${scoreTextColor(sc)}"><b>${esc(sc === null ? "—" : sc.toFixed(1))}</b><span>${sc === null ? "NOT SCORED" : "SCORE"}</span></div></div>
      <h1>${esc(l.title || "(untitled)")}</h1>
      <div class="specs">${specsLine(l)}</div>
      <p class="muted small">${esc(datesText(l))}</p>
      <div class="feats">${featuresBlock(l)}</div>
      ${statusBlock(l)}
      ${tags ? `<div class="tags">${tags}</div>` : ""}
      <div class="actions">${contactButton(l)}${link(l.url, "Original ad ↗", "btn ghost")}<a class="btn ghost" href="#/map" data-act="map">Show on map</a><a class="btn ghost" href="#/stats" data-act="stats">Compare in stats</a></div>
      <p class="muted small code-help" role="status">Paste the code in the Aloonak bot on Telegram, or give it to Claude on your laptop. You approve the message before it is sent.</p>
    </div>
  </div>
  ${l.summary ? `<p class="summary">${esc(l.summary)}</p>` : ""}
  <div class="dgrid">
    <section class="card"><h2>Why it fits</h2>${list(arr(l.why_good), "good")}</section>
    <section class="card"><h2>Watch out for</h2>${list([...arr(l.why_not), ...arr(l.red_flags)], "bad")}${scam}</section>
    ${scoreBlock(l)}
    ${dealBlock(l)}
  </div>
  ${adTextBlock(l)}
  ${locationBlock(l)}
  <div class="dgrid">${factsBlock(l)}${sourcesBlock(l)}</div>
  <div class="dbar only-mobile">${contactButton(l)}${safeUrl(l.url) ? link(l.url, "Ad ↗", "btn ghost") : ""}${isNum(l.lat) && isNum(l.lon) ? `<button type="button" class="btn ghost" data-act="toloc">Map</button>` : ""}</div>
  </article>`;
}

// Page for an id that is not in the current snapshot. `rej` is its row in
// rejected.json when known (title, url, reasons); null otherwise.
export function goneHtml(id, rej) {
  const r = rej && typeof rej === "object" ? rej : null;
  const reasons = r && Array.isArray(r.reasons) && r.reasons.length
    ? `<p>It was rejected: ${r.reasons.map((x) => `<span class="reason">${esc(x)}</span>`).join(" ")}</p>` : "";
  const title = r && r.title ? `<p class="gone-title">${esc(r.title)}</p>` : "";
  const orig = r ? link(r.url, "Open the original listing ↗", "btn ghost") : "";
  const why = r ? "This listing is no longer in the current snapshot: it was rejected by a hard filter."
    : "This listing is no longer in the current snapshot: it may have been rejected or expired.";
  return `<div class="notfound card" role="status"><img src="brand/mark_face.svg" alt="" width="72" height="72"><h1>Listing not in this snapshot</h1>
  ${title}<p>${esc(why)}</p>${reasons}<p class="muted small">Listing id ${esc(id)}.</p>
  <p class="nf-actions"><a class="btn primary" href="#/">All listings</a>${orig}</p></div>`;
}

export function findRejected(rejected, id) {
  return (Array.isArray(rejected) ? rejected : []).find((r) => r && String(r.id) === String(id)) || null;
}

export function mount(el, state, id) {
  const l = (state.listings || []).find((x) => String(x.id) === String(id));
  if (!l) {
    let gone = false;
    el.innerHTML = goneHtml(id, findRejected(state.rejected, id));
    if (!findRejected(state.rejected, id) && typeof state.loadRejected === "function") {
      state.loadRejected().then((R) => { const r = findRejected(R, id); if (!gone && r) el.innerHTML = goneHtml(id, r); });
    }
    return () => { gone = true; };
  }
  if (state.selectedId !== String(id)) state.set({ selectedId: String(id) });
  el.innerHTML = render(l);
  const q = state.filterQuery ? state.filterQuery() : "";
  if (normVerdict(l.verdict) === "needs_info") el.querySelector('a[data-act="back"]').setAttribute("href", "#/needs-info");
  for (const a of el.querySelectorAll('a[data-act="map"], a[data-act="stats"], a[data-act="back"]')) {
    if (q) a.setAttribute("href", `${a.getAttribute("href")}?${q}`);
  }
  enter(el.querySelector(".hero"), { y: 12 });
  enterAll(el.querySelectorAll(".dgrid > .card, .loc, .summary"), { y: 10, step: 0.04 });

  // score bars grow from zero
  if (!reduced()) {
    [...el.querySelectorAll(".sb-bar")].forEach((b, i) => {
      b.style.width = "0%";
      setTimeout(() => anim(b, { width: ["0%", `${b.dataset.w}%`] }, { duration: 0.6 }), 200 + i * 70);
    });
  }

  // gallery
  const g = el.querySelector(".gallery[data-n]");
  if (g) {
    const ps = arr(l.photos).map(safeUrl).filter(Boolean);
    const img = g.querySelector(".g-img"), count = g.querySelector(".g-count");
    let i = 0;
    const show = async (k) => {
      i = (k + ps.length) % ps.length;
      await anim(img, { opacity: [1, 0] }, { duration: 0.12 });
      img.classList.remove("broken");
      img.src = ps[i];
      img.alt = `Listing photo ${i + 1} of ${ps.length}`;
      count.textContent = `${i + 1} / ${ps.length}`;
      g.querySelectorAll(".g-thumb").forEach((t) => t.classList.toggle("on", Number(t.dataset.i) === i));
      anim(img, { opacity: [0, 1] }, { duration: 0.25 });
    };
    g.addEventListener("click", (e) => {
      const s = e.target.closest("[data-step]");
      if (s) { show(i + Number(s.dataset.step)); return; }
      const t = e.target.closest(".g-thumb");
      if (t) show(Number(t.dataset.i));
    });
    g.tabIndex = 0;
    g.addEventListener("keydown", (e) => { if (e.key === "ArrowRight") show(i + 1); if (e.key === "ArrowLeft") show(i - 1); });
    // Swipe left or right on the photo (touch); vertical drags still scroll.
    const main = g.querySelector(".g-main");
    let sx = null, sy = 0;
    main.addEventListener("pointerdown", (e) => { if (e.pointerType !== "mouse") { sx = e.clientX; sy = e.clientY; } });
    main.addEventListener("pointerup", (e) => {
      if (sx === null) return;
      const dx = e.clientX - sx, dy = e.clientY - sy;
      sx = null;
      if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) show(i + (dx < 0 ? 1 : -1));
    });
    main.addEventListener("pointercancel", () => { sx = null; });
    img.addEventListener("error", () => img.classList.add("broken"));
    g.querySelectorAll(".g-thumb img").forEach((t) => t.addEventListener("error", () => t.closest(".g-thumb").classList.add("broken")));
  }

  for (const b of el.querySelectorAll('[data-act="contact"]')) {
    b.addEventListener("click", async () => {
      const ok = await copyText(b.dataset.code);
      const help = el.querySelector(".code-help");
      b.textContent = ok ? `Copied ${b.dataset.code}` : b.dataset.code;
      if (help) help.textContent = ok ? `Copied ${b.dataset.code}. Paste it in the Aloonak bot on Telegram, or give it to Claude on your laptop.`
        : `Your browser did not allow the copy. Type this code: ${b.dataset.code}`;
      setTimeout(() => { if (b.isConnected) b.textContent = "Copy contact code"; }, 4000);
    });
  }

  el.querySelector('[data-act="toloc"]')?.addEventListener("click", () => el.querySelector(".loc")?.scrollIntoView({ behavior: reduced() ? "auto" : "smooth", block: "start" }));

  // mini map (Leaflet loads on demand)
  let map = null, dead = false;
  const mm = el.querySelector(".minimap");
  if (mm) loadLeaflet().then((Lf) => {
    if (dead || !mm.isConnected) return;
    const ll = [Number(l.lat), Number(l.lon)];
    map = Lf.map(mm, { zoomControl: true, scrollWheelZoom: false }).setView(ll, 14);
    Lf.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(map);
    if ((l.prov || {}).lat === "inferred") Lf.circle(ll, { radius: 350, color: "#E2703A", weight: 1.5, dashArray: "4 4", fillOpacity: 0.08 }).addTo(map);
    Lf.circleMarker(ll, { radius: 9, color: "#ffffff", weight: 2.5, fillColor: scoreColor(l.score), fillOpacity: 1 }).addTo(map);
    setTimeout(() => { if (!dead) map.invalidateSize(); }, 0);
  }).catch((e) => { console.warn(e); mm.textContent = "Map not available."; });
  return () => { dead = true; removeMap(map); };
}
