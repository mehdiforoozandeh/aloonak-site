// Motion helpers. Motion (vendor/motion) is injected by app.mjs with setMotion();
// without it, or under prefers-reduced-motion, every helper applies the end state
// at once. No DOM access at import time.

let M = null;
export function setMotion(m) { M = m || null; }

export function reduced() {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}
const live = () => M && !reduced();

export const EASE = [0.22, 0.8, 0.24, 1];

// Animate an element's styles; returns a promise that resolves when done.
export function anim(el, keyframes, opts = {}) {
  if (!el) return Promise.resolve();
  if (!live()) {
    for (const [k, v] of Object.entries(keyframes)) el.style[k] = Array.isArray(v) ? v[v.length - 1] : v;
    return Promise.resolve();
  }
  const a = M.animate(el, keyframes, { duration: 0.35, ease: EASE, ...opts });
  return a && a.finished ? a.finished.catch(() => {}) : Promise.resolve();
}

// Fade and lift an element in (view enter).
export function enter(el, { y = 8, delay = 0, duration = 0.32 } = {}) {
  if (!live() || !el) return;
  M.animate(el, { opacity: [0, 1], transform: [`translateY(${y}px)`, "translateY(0px)"] }, { duration, delay, ease: EASE });
}

// True when `next` (an array of nodes) already equals parent's children in
// order, so a redraw can skip the DOM write.
export function sameChildren(parent, next) {
  const kids = parent.children;
  if (kids.length !== next.length) return false;
  for (let i = 0; i < next.length; i++) if (kids[i] !== next[i]) return false;
  return true;
}

// Stagger-enter a list of elements.
export function enterAll(els, { y = 6, step = 0.025, max = 24 } = {}) {
  if (!live()) return;
  [...els].slice(0, max).forEach((el, i) => enter(el, { y, delay: i * step, duration: 0.28 }));
}

// Tween a number shown as text.
export function tween(el, from, to, fmt = (v) => String(Math.round(v)), duration = 0.5) {
  if (!el) return;
  if (!live() || from === null || from === undefined || !Number.isFinite(from) || !Number.isFinite(to)) {
    el.textContent = fmt(to);
    return;
  }
  if (el._tw) el._tw.stop();
  el._tw = M.animate(from, to, { duration, ease: EASE, onUpdate: (v) => { el.textContent = fmt(v); } });
}

// Tween 0 -> 1 and call step(t) each frame (chart transitions).
export function progress(step, duration = 0.5) {
  if (!live()) { step(1); return { stop() {} }; }
  return M.animate(0, 1, { duration, ease: EASE, onUpdate: step });
}

// FLIP: record positions, run update(), animate moved elements from the old
// positions (Motion layout-style reordering). Only rows near the viewport move.
export function flip(elements, update) {
  if (!live()) { update(); return; }
  const vh = typeof innerHeight === "number" ? innerHeight : 1000;
  const before = new Map();
  for (const el of elements()) {
    const r = el.getBoundingClientRect();
    if (r.bottom > -200 && r.top < vh + 200) before.set(el, r.top);
  }
  update();
  let i = 0;
  for (const el of elements()) {
    const r = el.getBoundingClientRect();
    if (r.bottom < -200 || r.top > vh + 200) continue;
    const old = before.get(el);
    if (old === undefined) {
      M.animate(el, { opacity: [0, 1] }, { duration: 0.3, delay: Math.min(i++, 20) * 0.012 });
    } else if (Math.abs(old - r.top) > 1) {
      M.animate(el, { transform: [`translateY(${old - r.top}px)`, "translateY(0px)"] },
        { type: "spring", stiffness: 420, damping: 38, mass: 0.9 });
    }
  }
}

// ---- scheduling -----------------------------------------------------------------
// requestAnimationFrame when present (browser), else a 16 ms timer (Node tests).
const rafOf = () => (typeof requestAnimationFrame === "function"
  ? [requestAnimationFrame.bind(globalThis), cancelAnimationFrame.bind(globalThis)]
  : [(f) => setTimeout(f, 16), clearTimeout]);

// Coalesce any number of calls into one run of fn() at the next animation
// frame. schedule.flush() runs a pending call now; schedule.cancel() drops it.
export function frameBatch(fn, [raf, caf] = rafOf()) {
  let id = null;
  const run = () => { id = null; fn(); };
  const schedule = () => { if (id === null) id = raf(run); };
  schedule.flush = () => { if (id !== null) { caf(id); run(); } };
  schedule.cancel = () => { if (id !== null) { caf(id); id = null; } };
  schedule.pending = () => id !== null;
  return schedule;
}

// Trailing debounce: fn runs once, `ms` after the last call, with the last args.
export function debounce(fn, ms, timers = [setTimeout, clearTimeout]) {
  const [set, clear] = timers;
  let t = null, last = [];
  const d = (...args) => { last = args; if (t !== null) clear(t); t = set(() => { t = null; fn(...last); }, ms); };
  d.flush = () => { if (t !== null) { clear(t); t = null; fn(...last); } };
  d.cancel = () => { if (t !== null) { clear(t); t = null; } };
  return d;
}

// "Calm" gate for animation: calm() is true when the previous call was more
// than `ms` ago. Rapid redraws (a slider drag) then skip their transitions.
export function pacer(ms = 350, now = () => (typeof performance === "object" ? performance.now() : Date.now())) {
  let last = -Infinity;
  return () => { const t = now(), ok = t - last > ms; last = t; return ok; };
}

// Leaflet 1.9's canvas renderer can run a queued redraw after its map was
// removed (route change during a tap or zoom) and throw on the missing
// context; skip such a redraw.
export function guardLeaflet(Lf) {
  const P = Lf && Lf.Canvas && Lf.Canvas.prototype;
  if (P && !P._c45guard) {
    const redraw = P._redraw;
    P._redraw = function guarded(...a) { if (!this._ctx) { this._redrawRequest = null; return undefined; } return redraw.apply(this, a); };
    P._c45guard = true;
  }
  return Lf;
}

// ---- lazy Leaflet -------------------------------------------------------------------
// Leaflet (vendor/leaflet) loads only when a map is first shown.
let leafletP = null;
export function loadLeaflet() {
  if (globalThis.L) return Promise.resolve(guardLeaflet(globalThis.L));
  if (!leafletP) {
    leafletP = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "vendor/leaflet/leaflet.js";
      s.async = true;
      // leaflet.css is fetched with the script, not in the page head.
      const css = document.querySelector('link[href$="leaflet.css"]') || Object.assign(document.createElement("link"), { rel: "stylesheet", href: "vendor/leaflet/leaflet.css" });
      const cssReady = css.sheet ? Promise.resolve() : new Promise((r) => { css.addEventListener("load", r); css.addEventListener("error", r); });
      if (!css.isConnected) document.head.append(css);
      const js = new Promise((r, j) => { s.onload = r; s.onerror = j; });
      document.head.append(s);
      Promise.all([js, cssReady]).then(() => (globalThis.L ? resolve(guardLeaflet(globalThis.L)) : reject(new Error("Leaflet did not define L"))),
        () => { leafletP = null; s.remove(); reject(new Error("Leaflet failed to load")); });
    });
  }
  return leafletP;
}

// Remove a Leaflet map safely. Leaflet 1.9 throws from a pending zoom
// transition timer when the map is removed mid-zoom (a double tap, then a
// route change); finishing the transition first avoids that.
export function removeMap(map) {
  if (!map) return;
  try {
    map.stop();
    if (map._animatingZoom && typeof map._onZoomTransitionEnd === "function") map._onZoomTransitionEnd();
    // Remove paths before their canvas renderer: a path removed after it
    // queues a redraw on a renderer whose context is gone.
    const layers = [];
    map.eachLayer((l) => layers.push(l));
    for (const l of layers) if (typeof l._updatePaths !== "function") map.removeLayer(l);
    map.remove();
  } catch (e) { console.warn("map remove:", e); }
}
