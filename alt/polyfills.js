// Was altem Safari (iOS 12/13) fehlt und die App braucht.

// matchMedia(...).addEventListener
const mm = window.matchMedia.bind(window);
if (!mm('all').addEventListener) {
  window.matchMedia = (q) => {
    const m = mm(q);
    m.addEventListener = (_, f) => m.addListener(f);
    m.removeEventListener = (_, f) => m.removeListener(f);
    return m;
  };
}

// ResizeObserver: Größe regelmäßig vergleichen (nur eine Handvoll Elemente)
if (!window.ResizeObserver) {
  const all = new Set();
  const check = () => {
    all.forEach((o) => {
      let hit = false;
      o.els.forEach((s, el) => {
        const k = `${el.clientWidth}x${el.clientHeight}`;
        if (k !== s) { o.els.set(el, k); hit = true; }
      });
      if (hit) o.fn([], o);
    });
  };
  window.ResizeObserver = class {
    constructor(fn) { this.fn = fn; this.els = new Map(); all.add(this); }
    observe(el) { this.els.set(el, ''); requestAnimationFrame(check); }
    unobserve(el) { this.els.delete(el); }
    disconnect() { this.els.clear(); all.delete(this); }
  };
  window.addEventListener('resize', check);
  setInterval(() => { if (!document.hidden) check(); }, 200);
}

// scrollTo/scrollIntoView mit Optionen
const plain = Element.prototype.scrollTo;
if (!('scrollBehavior' in document.documentElement.style)) {
  Element.prototype.scrollTo = function (a, b) {
    if (a === null || typeof a !== 'object') { plain.call(this, a, b); return; }
    if (a.top != null) this.scrollTop = a.top;
    if (a.left != null) this.scrollLeft = a.left;
  };
  const into = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (o) {
    if (!o || o.block !== 'nearest') { into.call(this, o); return; }
    let p = this.parentElement;
    while (p && !/auto|scroll/.test(getComputedStyle(p).overflowY)) p = p.parentElement;
    if (!p) return;
    const r = this.getBoundingClientRect(), q = p.getBoundingClientRect();
    if (r.top < q.top) p.scrollTop -= q.top - r.top;
    else if (r.bottom > q.bottom) p.scrollTop += r.bottom - q.bottom;
  };
}

// Pointer-Ereignisse (erst ab iOS 13) aus Touch-Ereignissen erzeugen
if (!window.PointerEvent) {
  const live = new Set();
  const send = (type, t, src) => {
    const e = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(e, {
      pointerId: { value: t.identifier }, pointerType: { value: 'touch' }, button: { value: 0 }, isPrimary: { value: src.touches.length < 2 },
      clientX: { value: t.clientX }, clientY: { value: t.clientY }, pageX: { value: t.pageX }, pageY: { value: t.pageY },
    });
    t.target.dispatchEvent(e);
  };
  const each = (e, fn) => { for (let i = 0; i < e.changedTouches.length; i++) fn(e.changedTouches[i]); };
  const opt = { capture: true, passive: true };
  document.addEventListener('touchstart', (e) => each(e, (t) => { live.add(t.identifier); send('pointerdown', t, e); }), opt);
  document.addEventListener('touchmove', (e) => each(e, (t) => {
    if (!live.has(t.identifier)) return;
    // nicht mehr abbrechbar = der Browser scrollt schon selbst
    if (!e.cancelable) { live.delete(t.identifier); send('pointercancel', t, e); } else send('pointermove', t, e);
  }), opt);
  document.addEventListener('touchend', (e) => each(e, (t) => { if (live.delete(t.identifier)) send('pointerup', t, e); }), opt);
  document.addEventListener('touchcancel', (e) => each(e, (t) => { if (live.delete(t.identifier)) send('pointercancel', t, e); }), opt);
  // Berührungen bleiben ohnehin beim Startelement
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  // entspricht touch-action: none
  ['#viewer', '#scrubber'].forEach((s) => {
    const el = document.querySelector(s);
    // Knöpfe ausnehmen, sonst geht ein leicht verrutschter Tipp verloren
    const stop = (e) => { if (e.cancelable && !e.target.closest('button,a')) e.preventDefault(); };
    el.addEventListener('touchmove', stop, { passive: false });
    el.addEventListener('gesturestart', stop, { passive: false });
  });
}
