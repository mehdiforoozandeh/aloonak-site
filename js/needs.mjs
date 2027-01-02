// "Needs info" view (#/needs-info): needs_info listings, best provisional score first, with their
// unresolved fields as chips. No DOM access at import time. Data is escaped.
import { esc, fmtMoney, datesText, fmtValue, markersHtml, priceChangeHtml, scorePill, sortListings } from "./table.mjs";
import { scopeListings, filterListings, mountPanel, unresolvedOf, cityLabel, bedLabel, h, DEFAULTS } from "./filters.mjs";
import { tween, enterAll, frameBatch, pacer, sameChildren } from "./ui.mjs";

export function cardHtml(l) {
  const chips = unresolvedOf(l).map((f) => `<span class="unres">${esc(fmtValue(f))}?</span>`).join("");
  const meta = [bedLabel(l.bedrooms) + (l.den ? " + den" : ""), l.area_m2 ? `${Math.round(l.area_m2)} m²` : null,
    [l.neighborhood ? fmtValue(l.neighborhood) : null, l.city ? cityLabel(l.city) : null].filter(Boolean).join(", ") || null].filter(Boolean);
  return `<a class="ni-card card" href="#/l/${encodeURIComponent(l.id)}" data-id="${esc(l.id)}">
  <div class="ni-top"><b class="ni-price">${esc(fmtMoney(l.all_in))}</b><span class="muted">/mo</span>${priceChangeHtml(l)}<span class="ni-src">${esc(l.source || "")}</span>${scorePill(l.score)}</div>
  <div class="ni-title">${esc(l.title || "(untitled)")}</div>
  <div class="ni-meta">${meta.map(esc).join(" · ")}</div>
  <div class="ni-chips">${chips || `<span class="muted small">No unresolved fields listed</span>`}${markersHtml(l)}</div>
  <div class="ni-foot muted">${esc(datesText(l))}</div></a>`;
}

const PAGE = 120;

export function mount(el, state) {
  const layout = h("div", { class: "layout" });
  const aside = h("aside", { class: "side" });
  const content = h("section", { class: "content" });
  const scrim = h("div", { class: "scrim" });
  scrim.addEventListener("click", () => layout.classList.remove("drawer-open"));
  layout.append(aside, content, scrim);
  el.append(layout);
  const offPanel = mountPanel(aside, state, { view: "needs", tween });
  content.innerHTML = `<div class="toolbar"><div class="tb-title"><h1>Needs info</h1>
    <p class="tb-sub"><b class="n-shown">0</b> listings could pass, but the ad leaves a must-have open. The score is provisional and loses one point per open question. The contact message asks the poster.</p></div>
    <div class="tb-actions"><button type="button" class="btn ghost only-mobile fbtn" data-act="filters">Filters</button></div></div>
    <div class="ni-grid"></div><div class="empty" hidden></div><div class="more-row"><button type="button" class="btn ghost more" hidden>Show more</button></div>`;
  const grid = content.querySelector(".ni-grid");
  const more = content.querySelector(".more");
  const n = content.querySelector(".n-shown");
  content.querySelector('[data-act="filters"]').addEventListener("click", () => layout.classList.add("drawer-open"));
  let limit = PAGE, last = null, list = [];
  const empty = content.querySelector(".empty");
  // Cards are built once per listing and reused across filter changes.
  const cards = new Map();
  const tpl = document.createElement("template");
  const cardEl = (l) => {
    let c = cards.get(l.id);
    if (!c) { tpl.innerHTML = cardHtml(l); c = tpl.content.firstElementChild; cards.set(l.id, c); }
    return c;
  };
  const paint = () => {
    const next = list.slice(0, limit).map(cardEl);
    if (!sameChildren(grid, next)) grid.replaceChildren(...next);
    more.hidden = list.length <= limit;
    more.textContent = `Show more (${list.length - limit} left)`;
  };
  const calm = pacer(350);
  const draw = () => {
    const scoped = scopeListings(state.listings, "needs", state.filters);
    list = sortListings(filterListings(scoped, state.filters), "score", "desc");
    limit = PAGE;
    const before = grid.firstElementChild;
    const nBefore = grid.children.length;
    paint();
    const changed = grid.firstElementChild !== before || grid.children.length !== nBefore;
    empty.hidden = list.length > 0;
    if (!list.length) {
      empty.replaceChildren(h("p", { class: "empty-t", text: scoped.length ? "No listings match these filters." : "No listings need info right now." }));
      if (scoped.length) {
        const b = h("button", { type: "button", class: "btn ghost", text: "Reset filters" });
        b.addEventListener("click", () => state.setFilters({ ...DEFAULTS, withNeedsInfo: state.filters.withNeedsInfo }));
        empty.append(h("p", {}, b));
      } else empty.append(h("p", {}, h("a", { href: "#/", text: "See confirmed listings" })));
    }
    const animate = calm() && changed;
    if (animate) { tween(n, last, list.length); enterAll(grid.children, { y: 8, step: 0.02, max: 18 }); }
    else n.textContent = String(list.length);
    last = list.length;
  };
  const schedule = frameBatch(draw);
  more.addEventListener("click", () => { limit += PAGE; paint(); });
  const io = typeof IntersectionObserver === "function"
    ? new IntersectionObserver((es) => { if (es[0].isIntersecting && !more.hidden) { limit += PAGE; paint(); } }, { rootMargin: "600px 0px" }) : null;
  if (io) io.observe(more.parentNode);
  draw();
  const off = state.subscribe((s, patch) => { if (!patch || "filters" in patch || "listings" in patch) schedule(); });
  return () => { off(); offPanel(); schedule.cancel(); if (io) io.disconnect(); };
}
