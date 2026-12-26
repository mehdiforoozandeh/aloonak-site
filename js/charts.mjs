// Hand-built SVG chart kit: pure scales (tested) and a keyed mark reconciler
// that tweens attributes with Motion (ui.progress). No DOM access at import time.
// Marks are created with createElementNS/setAttribute/textContent only.
import { progress } from "./ui.mjs";

// ---- scales (pure) ----------------------------------------------------------

export function linear([d0, d1], [r0, r1]) {
  const span = d1 - d0 || 1;
  const f = (x) => r0 + ((x - d0) / span) * (r1 - r0);
  f.invert = (y) => d0 + ((y - r0) / (r1 - r0 || 1)) * span;
  f.domain = [d0, d1];
  f.range = [r0, r1];
  return f;
}

// "Nice" step for about `count` ticks: 1, 2, 2.5 or 5 times a power of ten.
export function niceStep(span, count = 5) {
  if (!(span > 0)) return 1;
  const raw = span / Math.max(1, count);
  const p = 10 ** Math.floor(Math.log10(raw));
  const m = raw / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
}

// Extend [lo, hi] outward to multiples of the nice step.
export function niceDomain(lo, hi, count = 5) {
  if (lo === hi) { lo -= 1; hi += 1; }
  const s = niceStep(hi - lo, count);
  return [Math.floor(lo / s) * s, Math.ceil(hi / s) * s];
}

export function ticks(lo, hi, count = 5) {
  const s = niceStep(hi - lo, count);
  const out = [];
  for (let v = Math.ceil(lo / s - 1e-9) * s; v <= hi + s * 1e-9; v += s) out.push(Math.round(v * 1e6) / 1e6 || 0);
  return out;
}

// Band scale: keys -> {x, width} with inner padding as a fraction of the step.
export function band(keys, [r0, r1], pad = 0.25) {
  const n = keys.length || 1;
  const step = (r1 - r0) / n;
  const bw = step * (1 - pad);
  const f = (k) => r0 + keys.indexOf(k) * step + (step - bw) / 2;
  f.bandwidth = bw;
  f.step = step;
  return f;
}

// Deterministic jitter in [-1, 1] from an id (stable across renders).
export function jitter(id) {
  let x = 2166136261;
  for (const ch of String(id)) x = Math.imul(x ^ ch.charCodeAt(0), 16777619);
  return ((x >>> 0) % 2000) / 1000 - 1;
}

export const fmtK = (v) => (Math.abs(v) >= 1000 ? `$${(v / 1000).toFixed(v % 1000 === 0 ? 0 : 1)}k` : `$${Math.round(v)}`);

// ---- DOM: reconciler ----------------------------------------------------------

const NS = "http://www.w3.org/2000/svg";
const NUM_ATTRS = new Set(["x", "y", "width", "height", "cx", "cy", "r", "x1", "x2", "y1", "y2", "opacity"]);

export function svg(cls, label) {
  const s = document.createElementNS(NS, "svg");
  s.setAttribute("class", `chart ${cls || ""}`);
  s.setAttribute("role", "img");
  if (label) s.setAttribute("aria-label", label);
  return s;
}

export function el(tag, attrs = {}, text) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) e.setAttribute(k, String(v));
  if (text !== undefined) e.textContent = String(text);
  return e;
}

// Above this many marks a layer update skips its transition (applies the end
// state at once): tweening hundreds of SVG nodes per frame janks slow laptops.
export const MAX_ANIMATED = 400;

// A layer keeps marks keyed by `key`. update(specs, opts) where spec =
// {key, tag, attrs, enter?: attrs to start from, text?, data?} and opts =
// {animate = true, duration = 0.55} (a bare number is the duration). Numeric
// attrs tween from their current values (or `enter` values) to the new ones;
// marks that vanish fade out and are removed. Unchanged attributes are not
// rewritten, nodes already in order are not moved, and non-finite numbers are
// skipped (an SVG attribute "NaN" logs a console error).
export function layer(parent, cls) {
  const g = el("g", { class: cls || "" });
  parent.append(g);
  const marks = new Map();
  let anim = null;
  let fading = [];
  const put = (m, k, v) => {
    const s = String(v);
    if (m._a[k] !== s) { m._a[k] = s; m.setAttribute(k, s); }
  };
  return {
    g,
    marks,
    update(specs, opts = {}) {
      const o = typeof opts === "number" ? { duration: opts } : opts || {};
      const duration = o.duration ?? 0.55;
      if (anim) { anim.stop(); anim = null; }
      for (const m of fading) m.remove();
      fading = [];
      const live = o.animate !== false && duration > 0 && specs.length <= MAX_ANIMATED;
      const plan = [];
      const seen = new Set();
      let prev = null;
      for (const s of specs) {
        if (seen.has(s.key)) continue;
        seen.add(s.key);
        let m = marks.get(s.key);
        const from = {};
        if (!m) {
          m = el(s.tag);
          m._a = {};
          m._n = {};
          m._key = s.key;
          marks.set(s.key, m);
          if (live && s.enter) {
            for (const [k, v] of Object.entries(s.enter)) {
              if (typeof v === "number") { if (!Number.isFinite(v)) continue; m._n[k] = v; from[k] = v; }
              put(m, k, v);
            }
          }
        }
        if (m.previousSibling !== prev || m.parentNode !== g) g.insertBefore(m, prev ? prev.nextSibling : g.firstChild);
        prev = m;
        m._data = s.data;
        if (s.text !== undefined && m.textContent !== String(s.text)) m.textContent = String(s.text);
        const to = {};
        let tw = false;
        for (const [k, v] of Object.entries(s.attrs)) {
          if (v === null || v === undefined) continue;
          if (NUM_ATTRS.has(k) && typeof v === "number") {
            if (!Number.isFinite(v)) continue;
            const a = k in from ? from[k] : m._n[k];
            if (live && Number.isFinite(a) && a !== v) { from[k] = a; to[k] = v; tw = true; }
            else { m._n[k] = v; put(m, k, v); }
          } else put(m, k, v);
        }
        if (tw) plan.push({ m, from, to });
      }
      const gone = [];
      for (const [k, m] of marks) if (!seen.has(k)) { gone.push(m); marks.delete(k); }
      if (!live) { for (const m of gone) m.remove(); return; }
      if (!plan.length && !gone.length) return;
      fading = gone;
      const o0 = gone.map((m) => (Number.isFinite(m._n.opacity) ? m._n.opacity : 1));
      anim = progress((t) => {
        for (const { m, from, to } of plan) {
          for (const k in to) {
            const v = from[k] + (to[k] - from[k]) * t;
            m._n[k] = v;
            put(m, k, v);
          }
        }
        gone.forEach((m, i) => m.setAttribute("opacity", String(o0[i] * (1 - t))));
        if (t >= 1) { for (const m of gone) m.remove(); fading = []; anim = null; }
      }, duration);
    },
  };
}

// ---- tooltip -------------------------------------------------------------------

let tipEl = null;
export function tooltip() {
  if (!tipEl) {
    tipEl = document.createElement("div");
    tipEl.className = "tip";
    tipEl.setAttribute("role", "tooltip");
    document.body.append(tipEl);
  }
  return {
    // lines: [[strongText, rest], ...] or strings
    show(evt, lines) {
      tipEl.replaceChildren(...lines.map((ln) => {
        const d = document.createElement("div");
        if (Array.isArray(ln)) {
          const b = document.createElement("b");
          b.textContent = ln[0];
          d.append(b, document.createTextNode(ln[1] ? ` ${ln[1]}` : ""));
        } else d.textContent = ln;
        return d;
      }));
      tipEl.classList.add("on");
      const pad = 14;
      const w = tipEl.offsetWidth, ht = tipEl.offsetHeight;
      let x = evt.clientX + pad, y = evt.clientY + pad;
      if (x + w > innerWidth - 8) x = evt.clientX - w - pad;
      if (y + ht > innerHeight - 8) y = evt.clientY - ht - pad;
      tipEl.style.transform = `translate(${Math.max(4, x)}px, ${Math.max(4, y)}px)`;
    },
    hide() { tipEl.classList.remove("on"); },
  };
}
