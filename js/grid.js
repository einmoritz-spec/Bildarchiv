// Virtuelles Bilderraster ohne Zuschnitt (Zeilen auf volle Breite gestreckt).
// Im DOM liegen immer nur die gerade sichtbaren Kacheln.

const GAP = 4;
const PAD = 16;
const HEAD_H = 52;
const SEC_GAP = 8;
const BUCKETS = [160, 240, 320, 400, 512, 640, 800];

const clampAr = (a) => Math.min(3.2, Math.max(0.45, a));
export const arOf = (it) => (it.w > 0 && it.h > 0 ? clampAr(it.w / it.h) : 1.5);

export class Grid {
  constructor(scroller, opts) {
    this.sc = scroller;
    this.o = opts;
    this.el = document.createElement('div');
    this.el.className = 'grid';
    scroller.appendChild(this.el);
    this.sections = [];
    this.items = [];
    this.folders = [];
    this.rows = [];
    this.headers = [];
    this.nodes = new Map();
    this.pool = { i: [], h: [], f: [] };
    this.total = 0;
    this.width = 0;
    this.lastTop = 0;
    this.lastT = 0;
    this.fast = false;
    this.raf = 0;

    this.sc.addEventListener('scroll', () => this.onScroll(), { passive: true });
    new ResizeObserver(() => {
      if (!this.el.isConnected || !this.sc.clientWidth) return;
      if (Math.abs(this.sc.clientWidth - this.width) > 1) this.relayout();
      else this.render();
    }).observe(this.sc);

    this.el.addEventListener('click', (e) => {
      const fav = e.target.closest('.fav');
      const t = e.target.closest('[data-i]');
      const fo = e.target.closest('[data-f]');
      if (fav && t) {
        e.stopPropagation();
        this.o.onFav?.(this.items[+t.dataset.i]);
        return;
      }
      if (t) this.o.onOpen?.(this.items, +t.dataset.i);
      else if (fo) this.o.onFolder?.(this.folders[+fo.dataset.f]);
    });
  }

  rowH() {
    return this.o.rowH?.() || 230;
  }

  // sections: [{key, label, sub, folders:[], items:[]}]
  setData(sections, keepScroll = false) {
    this.sections = sections;
    this.items = [];
    this.folders = [];
    for (const s of sections) {
      s._i = this.items.length;
      if (s.items) this.items.push(...s.items);
      s._f = this.folders.length;
      if (s.folders) this.folders.push(...s.folders);
    }
    this.clearNodes();
    if (keepScroll) this.relayout();
    else {
      this.layout();
      this.render();
    }
  }

  clearNodes() {
    for (const [, n] of this.nodes) n.remove();
    this.nodes.clear();
  }

  layout() {
    const W = Math.max(200, this.sc.clientWidth - PAD * 2);
    this.width = this.sc.clientWidth;
    const H = this.rowH();
    const rows = [];
    const headers = [];
    let y = 12;

    for (const sec of this.sections) {
      if (sec.folders?.length) {
        const minW = this.o.folderMin || 190, g = 14;
        const per = Math.max(1, Math.floor((W + g) / (minW + g)));
        const cw = (W - (per - 1) * g) / per;
        const ch = cw * 0.72 + 46;
        if (sec.folderLabel) {
          rows.push({ k: 'h', y, h: HEAD_H, label: sec.folderLabel, sub: '', key: sec.key + ':f' });
          y += HEAD_H;
        }
        for (let i = 0; i < sec.folders.length; i += per) {
          rows.push({ k: 'f', y, h: ch, s: sec._f + i, e: sec._f + Math.min(i + per, sec.folders.length), cw, g });
          y += ch + g;
        }
        y += SEC_GAP;
      }
      if (sec.label && sec.items?.length) {
        const r = { k: 'h', y, h: HEAD_H, label: sec.label, sub: sec.sub || '', key: sec.key };
        rows.push(r);
        headers.push(r);
        y += HEAD_H;
      }
      const its = sec.items || [];
      let s = 0, sum = 0;
      for (let i = 0; i < its.length; i++) {
        sum += arOf(its[i]);
        const n = i - s + 1;
        if (sum * H + (n - 1) * GAP >= W) {
          const h = (W - (n - 1) * GAP) / sum;
          rows.push({ k: 'r', y, h, s: sec._i + s, e: sec._i + i + 1, full: true });
          y += h + GAP;
          s = i + 1;
          sum = 0;
        }
      }
      if (s < its.length) {
        rows.push({ k: 'r', y, h: H, s: sec._i + s, e: sec._i + its.length, full: false });
        y += H + GAP;
      }
      if (its.length) y += SEC_GAP;
    }
    this.rows = rows;
    this.headers = headers;
    this.total = y + 60;
    this.el.style.height = this.total + 'px';
  }

  // Neu berechnen, aber Blickposition halten
  relayout() {
    const top = this.sc.scrollTop;
    const r0 = this.rows[this.findRow(top)];
    let anchor = null;
    if (r0) anchor = { k: r0.k, s: r0.s, key: r0.key, off: (top - r0.y) / (r0.h || 1) };
    this.layout();
    if (anchor && top > 0) {
      let r;
      if (anchor.k === 'h') r = this.rows.find((x) => x.k === 'h' && x.key === anchor.key);
      else r = this.rows[this.rowOfItem(anchor.s, anchor.k)];
      if (r) this.sc.scrollTop = r.y + anchor.off * r.h;
    }
    this.render();
  }

  findRow(y) {
    const R = this.rows;
    let lo = 0, hi = R.length - 1, ans = R.length;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (R[m].y + R[m].h >= y) { ans = m; hi = m - 1; } else lo = m + 1;
    }
    return ans;
  }

  rowOfItem(i, k = 'r') {
    const R = this.rows;
    for (let j = 0; j < R.length; j++) if (R[j].k === k && i >= R[j].s && i < R[j].e) return j;
    return 0;
  }

  onScroll() {
    const now = performance.now();
    const top = this.sc.scrollTop;
    const v = Math.abs(top - this.lastTop) / Math.max(1, now - this.lastT);
    this.lastTop = top;
    this.lastT = now;
    this.fast = v > 6; // px pro ms
    clearTimeout(this.idle);
    this.idle = setTimeout(() => { this.fast = false; this.render(); }, 140);
    if (!this.raf) {
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        this.render();
        this.o.onScroll?.();
      });
    }
  }

  thumbSize(w, h) {
    const px = Math.max(w, h) * (window.devicePixelRatio || 1);
    return BUCKETS.find((b) => b >= px) || BUCKETS[BUCKETS.length - 1];
  }

  node(key, kind) {
    let n = this.nodes.get(key);
    if (n) return n;
    n = this.pool[kind].pop();
    if (!n) {
      n = document.createElement('div');
      if (kind === 'i') {
        n.className = 't';
        const img = document.createElement('img');
        img.decoding = 'async';
        img.referrerPolicy = 'no-referrer';
        img.draggable = false;
        img.alt = '';
        img.onload = () => this.imgLoaded(n, img);
        img.onerror = () => this.imgError(n, img);
        const f = document.createElement('button');
        f.className = 'fav';
        f.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 20.3 4.6 13a4.7 4.7 0 0 1 6.7-6.7l.7.7.7-.7a4.7 4.7 0 0 1 6.7 6.7z"/></svg>';
        n.append(img, f);
      } else if (kind === 'h') {
        n.className = 'gh';
        n.innerHTML = '<span class="l"></span><span class="s"></span>';
      } else {
        n.className = 'fc';
        n.innerHTML = '<div class="fi"><img referrerpolicy="no-referrer" decoding="async" alt=""></div><div class="fn"><span class="a"></span><span class="b"></span></div>';
        n.querySelector('img').onerror = function () { this.style.visibility = 'hidden'; };
      }
    }
    this.el.appendChild(n);
    this.nodes.set(key, n);
    return n;
  }

  imgLoaded(n, img) {
    img.classList.add('ok');
    const it = this.items[+n.dataset.i];
    if (!it || n.dataset.id !== it.id) return;
    const nw = img.naturalWidth, nh = img.naturalHeight;
    if (!nw || !nh) return;
    const real = clampAr(nw / nh);
    const cur = arOf(it);
    if (!(it.w > 0) || Math.abs(real - cur) / cur > 0.12) {
      it.w = nw;
      it.h = nh;
      this.o.onArFix?.(it);
      clearTimeout(this.rl);
      this.rl = setTimeout(() => this.relayout(), 400);
    }
  }

  imgError(n, img) {
    const it = this.items[+n.dataset.i];
    if (!it || n.dataset.id !== it.id || !img.getAttribute('src')) return;
    this.o.onError?.(it, () => {
      if (n.dataset.id === it.id) {
        img.removeAttribute('src');
        n.dataset.src = '';
        this.render();
      }
    });
  }

  render() {
    if (!this.rows.length) {
      this.clearNodes();
      return;
    }
    const vh = this.sc.clientHeight;
    const top = this.sc.scrollTop - vh * 0.5;
    const bot = this.sc.scrollTop + vh * 1.5;
    const W = this.width - PAD * 2;
    const load = !this.fast;
    const used = new Set();
    const isFav = this.o.isFav || (() => false);

    for (let ri = this.findRow(top); ri < this.rows.length && this.rows[ri].y <= bot; ri++) {
      const r = this.rows[ri];
      if (r.k === 'h') {
        const key = 'h' + r.key;
        const n = this.node(key, 'h');
        used.add(key);
        n.style.transform = `translate(${PAD}px,${r.y}px)`;
        n.style.width = W + 'px';
        n.children[0].textContent = r.label;
        n.children[1].textContent = r.sub;
      } else if (r.k === 'f') {
        let x = PAD;
        for (let i = r.s; i < r.e; i++) {
          const fo = this.folders[i];
          const key = 'f' + i;
          const n = this.node(key, 'f');
          used.add(key);
          n.dataset.f = i;
          n.style.cssText = `transform:translate(${x}px,${r.y}px);width:${r.cw}px;height:${r.h}px`;
          const img = n.querySelector('img');
          const src = fo.cover ? this.o.thumbUrl(fo.cover, this.thumbSize(r.cw, r.cw * 0.72)) : '';
          if (load && img.dataset.s !== src) {
            img.dataset.s = src;
            img.style.visibility = src ? '' : 'hidden';
            if (src) img.src = src; else img.removeAttribute('src');
          }
          n.querySelector('.a').textContent = fo.n;
          n.querySelector('.b').textContent = fo.sub ?? (fo.count != null ? fo.count.toLocaleString('de-DE') : '');
          n.title = fo.n;
          x += r.cw + r.g;
        }
      } else {
        let x = PAD;
        let used_w = 0;
        const n_ = r.e - r.s;
        const gaps = (n_ - 1) * GAP;
        for (let i = r.s; i < r.e; i++) {
          const it = this.items[i];
          const key = 'i' + i;
          const n = this.node(key, 'i');
          used.add(key);
          let w = arOf(it) * r.h;
          if (r.full && i === r.e - 1) w = W - used_w - gaps; // Rundung ausgleichen
          w = Math.max(10, w);
          n.style.transform = `translate(${x}px,${r.y}px)`;
          n.style.width = w + 'px';
          n.style.height = r.h + 'px';
          n.dataset.i = i;
          const img = n.firstChild;
          if (n.dataset.id !== it.id) {
            n.dataset.id = it.id;
            n.dataset.src = '';
            img.classList.remove('ok');
            img.removeAttribute('src');
          }
          n.classList.toggle('on', isFav(it.id));
          if (load) {
            const src = this.o.thumbUrl(it, this.thumbSize(w, r.h));
            if (src && n.dataset.src !== src) {
              n.dataset.src = src;
              img.src = src;
            }
          }
          x += w + GAP;
          used_w += w;
        }
      }
    }
    for (const [key, n] of this.nodes) {
      if (!used.has(key)) {
        this.nodes.delete(key);
        n.remove();
        const kind = key[0];
        if (this.pool[kind].length < 400) this.pool[kind].push(n);
      }
    }
  }

  // Favoriten-Markierung ohne Neuaufbau aktualisieren
  refreshFavs() {
    const isFav = this.o.isFav || (() => false);
    for (const [key, n] of this.nodes) {
      if (key[0] === 'i') n.classList.toggle('on', isFav(n.dataset.id));
    }
  }

  scrollToKey(key, smooth = false) {
    const r = this.headers.find((h) => h.key === key);
    if (r) this.sc.scrollTo({ top: Math.max(0, r.y - 4), behavior: smooth ? 'smooth' : 'auto' });
  }

  // Abschnitt, der gerade oben im Bild ist
  currentKey() {
    const y = this.sc.scrollTop + 60;
    let cur = this.headers[0]?.key;
    let lo = 0, hi = this.headers.length - 1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (this.headers[m].y <= y) { cur = this.headers[m].key; lo = m + 1; } else hi = m - 1;
    }
    return cur;
  }
}
