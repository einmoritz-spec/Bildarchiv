// Virtuelles Bilderraster ohne Zuschnitt (Zeilen auf volle Breite gestreckt).
// Im DOM liegen immer nur die gerade sichtbaren Kacheln.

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
    this.pool = { i: [], h: [], f: [], s: [] };
    this.strips = [];
    this.total = 0;
    this.width = 0;
    this.lastTop = 0;
    this.lastT = 0;
    this.fast = false;
    this.raf = 0;

    this.sc.addEventListener('scroll', () => this.onScroll(), { passive: true });
    new ResizeObserver(() => {
      if (!this.el.isConnected || !this.sc.clientWidth) return;
      this.vh = this.sc.clientHeight;
      if (Math.abs(this.sc.clientWidth - this.width) > 1) this.relayout();
      else this.render();
    }).observe(this.sc);

    // Auswahl gibt es immer (leer), auch in Rastern ohne Mehrfachauswahl wie der Suche
    this.sel = new Set();
    if (this.o.selectable) this.selection();

    this.el.addEventListener('click', (e) => {
      if (this.noClick) { this.noClick = false; e.stopPropagation(); return; }
      const t = e.target.closest('[data-i]');
      const fo = e.target.closest('[data-f]');
      const sc = e.target.closest('[data-c]');
      if (sc) {
        const st = sc.closest('[data-si]');
        this.o.onStrip?.(this.strips[+st.dataset.si][+sc.dataset.c]);
        return;
      }
      if (t && this.sel.size) { this.toggleSel(+t.dataset.i); return; }
      if (this.sel.size) return;
      if (t) this.o.onOpen?.(this.items, +t.dataset.i);
      else if (fo) this.o.onFolder?.(this.folders[+fo.dataset.f]);
    });
  }

  rowH() {
    return this.o.rowH?.() || 230;
  }

  // ---- Mehrfachauswahl: lange drücken wählt aus, danach markiert jeder Tipp;
  // nach dem langen Drücken weiterziehen wählt alle Bilder dazwischen mit aus (wie Google Fotos)
  selection() {
    this.sel = new Set();
    let timer = 0, down = null, drag = null;
    const tileAt = (x, y) => document.elementFromPoint(x, y)?.closest?.('[data-i]');
    const cancel = () => { clearTimeout(timer); timer = 0; down = null; };
    this.el.addEventListener('contextmenu', (e) => { if (e.target.closest('[data-i]')) e.preventDefault(); });
    this.el.addEventListener('pointerdown', (e) => {
      const t = e.target.closest('[data-i]');
      if (!t || e.button > 0) return;
      down = { x: e.clientX, y: e.clientY, i: +t.dataset.i };
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = 0;
        if (!down) return;
        navigator.vibrate?.(15);
        const i = down.i, it = this.items[i];
        // Ziehen markiert oder entfernt – je nachdem, wie das erste Bild danach dasteht
        const on = !this.sel.has(it.id);
        drag = { from: i, last: i, on, base: new Set(this.sel) };
        this.setRange(drag);
        this.noClick = true;
      }, 420);
    });
    this.el.addEventListener('pointermove', (e) => {
      if (drag) {
        const t = tileAt(e.clientX, e.clientY);
        if (t && +t.dataset.i !== drag.last) { drag.last = +t.dataset.i; this.setRange(drag); }
        // am Rand weiterscrollen
        const r = this.sc.getBoundingClientRect();
        this.edge = e.clientY < r.top + 60 ? -1 : e.clientY > r.bottom - 60 ? 1 : 0;
        if (this.edge && !this.edgeRaf) this.edgeScroll(e.clientX, e.clientY, drag);
        return;
      }
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 10) cancel();
    });
    const up = () => { cancel(); drag = null; this.edge = 0; };
    this.el.addEventListener('pointerup', up);
    this.el.addEventListener('pointercancel', () => { if (!drag) up(); });
    this.sc.addEventListener('scroll', () => { if (timer) cancel(); }, { passive: true });
    // beim Ziehen-Auswählen darf die Seite nicht mitscrollen
    this.el.addEventListener('touchmove', (e) => { if (drag) e.preventDefault(); }, { passive: false });
    this.el.addEventListener('touchend', () => { if (drag) up(); });
  }
  edgeScroll(x, y, drag) {
    const step = () => {
      if (!this.edge) { this.edgeRaf = 0; return; }
      this.sc.scrollTop += this.edge * 14;
      const t = document.elementFromPoint(x, y)?.closest?.('[data-i]');
      if (t && +t.dataset.i !== drag.last) { drag.last = +t.dataset.i; this.setRange(drag); }
      this.edgeRaf = requestAnimationFrame(step);
    };
    this.edgeRaf = requestAnimationFrame(step);
  }
  setRange(d) {
    const a = Math.min(d.from, d.last), b = Math.max(d.from, d.last);
    this.sel = new Set(d.base);
    for (let k = a; k <= b; k++) { const id = this.items[k]?.id; if (id) d.on ? this.sel.add(id) : this.sel.delete(id); }
    this.selChanged();
  }
  toggleSel(i) {
    const id = this.items[i]?.id;
    if (!id) return;
    if (this.sel.has(id)) this.sel.delete(id); else this.sel.add(id);
    this.selChanged();
  }
  clearSel() {
    if (!this.sel?.size) return;
    this.sel.clear();
    this.selChanged();
  }
  selItems() {
    const by = new Map(this.items.map((it) => [it.id, it]));
    return [...this.sel].map((id) => by.get(id)).filter(Boolean);
  }
  selChanged() {
    this.el.classList.toggle('selecting', this.sel.size > 0);
    for (const [key, n] of this.nodes) if (key[0] === 'i') n.classList.toggle('sel', this.sel.has(n.dataset.id));
    this.o.onSelect?.(this.sel.size);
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
    for (const [key, n] of this.nodes) {
      const kind = key[0];
      if (this.pool[kind].length < 300) { n.style.display = 'none'; this.pool[kind].push(n); }
      else n.remove();
    }
    this.nodes.clear();
  }

  layout() {
    this.ver = (this.ver || 0) + 1;
    this.vh = this.sc.clientHeight;
    this.P = this.o.pad?.() ?? 16;
    this.G = this.o.gap?.() ?? 4;
    const W = Math.max(200, this.sc.clientWidth - this.P * 2);
    this.width = this.sc.clientWidth;
    const H = this.rowH();
    const rows = [];
    const headers = [];
    let y = 12;
    this.strips = [];

    for (const sec of this.sections) {
      // waagerecht wischbare Leiste (z. B. „An diesem Tag“)
      if (sec.strip?.length) {
        rows.push({ k: 'h', y, h: HEAD_H, label: sec.label, sub: sec.sub || '', key: sec.key });
        y += HEAD_H;
        const sh = this.o.stripH?.() || 190;
        rows.push({ k: 's', y, h: sh, si: this.strips.length, key: sec.key });
        this.strips.push(sec.strip);
        y += sh + SEC_GAP * 2;
        continue;
      }
      if (sec.folders?.length) {
        const fm = this.o.folderMin;
        const minW = (typeof fm === 'function' ? fm() : fm) || 190, g = 14;
        // Ordnerkarten haben einen eigenen Seitenrand (das Bildraster darf bis an den Rand gehen)
        const fp = this.o.folderPad?.() ?? this.P, FW = Math.max(200, this.sc.clientWidth - fp * 2);
        const per = Math.max(1, Math.floor((FW + g) / (minW + g)));
        const cw = (FW - (per - 1) * g) / per;
        const ch = cw * 0.8 + 52;
        if (sec.folderLabel) {
          rows.push({ k: 'h', y, h: HEAD_H, label: sec.folderLabel, sub: '', key: sec.key + ':f' });
          y += HEAD_H;
        }
        for (let i = 0; i < sec.folders.length; i += per) {
          rows.push({ k: 'f', y, h: ch, s: sec._f + i, e: sec._f + Math.min(i + per, sec.folders.length), cw, g, x: fp });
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
        if (sum * H + (n - 1) * this.G >= W) {
          const h = (W - (n - 1) * this.G) / sum;
          rows.push({ k: 'r', y, h, s: sec._i + s, e: sec._i + i + 1, full: true });
          y += h + this.G;
          s = i + 1;
          sum = 0;
        }
      }
      if (s < its.length) {
        rows.push({ k: 'r', y, h: H, s: sec._i + s, e: sec._i + its.length, full: false });
        y += H + this.G;
      }
      if (its.length) y += SEC_GAP;
    }
    this.rows = rows;
    this.headers = headers;
    this.total = y + 60 + (this.o.tail?.() || 0);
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
    const px = Math.max(w, h) * Math.min(2, window.devicePixelRatio || 1);
    return BUCKETS.find((b) => b >= px) || BUCKETS[BUCKETS.length - 1];
  }

  node(key, kind) {
    let n = this.nodes.get(key);
    if (n) return n;
    n = this.pool[kind].pop();
    if (n) {
      n.style.display = '';
      this.nodes.set(key, n);
      return n;
    }
    {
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
        // Herz nur als Anzeige – Favorit setzen geht in der Großansicht (verklickt man sich sonst)
        const f = document.createElement('span');
        f.className = 'fav';
        f.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 20.3 4.6 13a4.7 4.7 0 0 1 6.7-6.7l.7.7.7-.7a4.7 4.7 0 0 1 6.7 6.7z"/></svg>';
        const ck = document.createElement('span');
        ck.className = 'ck';
        ck.innerHTML = '<svg viewBox="0 0 24 24"><path d="M7 12.5l3.2 3.2L17 9"/></svg>';
        const vb = document.createElement('span');
        vb.className = 'vb';
        n.append(img, f, ck, vb);
      } else if (kind === 's') {
        n.className = 'gs';
      } else if (kind === 'h') {
        n.className = 'gh';
        n.innerHTML = '<span class="l"></span><span class="s"></span>';
      } else {
        n.className = 'fc';
        n.innerHTML = '<div class="fi"><img referrerpolicy="no-referrer" decoding="async" alt=""></div><div class="fn"><span class="a"></span><span class="b"></span></div>';
        const im = n.querySelector('img');
        // abgelaufener Link beim Ordner-Titelbild: verstecken und Link erneuern lassen
        im.onerror = () => {
          im.style.visibility = 'hidden';
          if (im._cover) this.o.onError?.(im._cover, () => { im.dataset.s = ''; n._src = null; this.render(); });
        };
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
        n._done = false;
        this.render();
      }
    });
  }

  render() {
    if (!this.rows.length) {
      this.clearNodes();
      return;
    }
    const vh = this.vh || (this.vh = this.sc.clientHeight);
    const st = (this.st = this.sc.scrollTop);
    const top = st - vh * 0.5;
    const bot = st + vh * 1.5;
    const W = this.width - this.P * 2;
    const load = !this.fast;
    const isFav = this.o.isFav || (() => false);
    const ver = this.ver;
    const fid = (this.fid = (this.fid || 0) + 1);

    for (let ri = this.findRow(top); ri < this.rows.length && this.rows[ri].y <= bot; ri++) {
      const r = this.rows[ri];
      if (r.k === 'h') {
        const key = 'h' + r.key;
        const n = this.node(key, 'h');
        n._f = fid;
        if (n._k === key && n._v === ver) continue;
        n._k = key; n._v = ver;
        n.style.transform = `translate(${this.P}px,${r.y}px)`;
        n.style.width = W + 'px';
        // „Dezember 2025“: die Jahreszahl steht leichter hinter dem Namen
        const m = /^(.*\S)\s+((?:19|20)\d\d)$/.exec(r.label);
        n.children[0].textContent = m ? m[1] + ' ' : r.label;
        if (m) { const y = document.createElement('span'); y.textContent = m[2]; n.children[0].appendChild(y); }
        n.children[1].textContent = r.sub;
      } else if (r.k === 's') {
        const key = 's' + r.key;
        const n = this.node(key, 's');
        n._f = fid;
        if (n._k === key && n._v === ver) continue;
        n._k = key; n._v = ver;
        n.dataset.si = r.si;
        n.style.cssText = `transform:translate(0px,${r.y}px);width:${this.width}px;height:${r.h}px;padding:0 ${this.o.folderPad?.() ?? this.P}px`;
        const cw = Math.round(r.h * 0.8);
        const ts = this.thumbSize(cw, r.h);
        n.innerHTML = this.strips[r.si].map((c, i) =>
          `<div class="sc" data-c="${i}" style="width:${cw}px"><div class="si"><img referrerpolicy="no-referrer" decoding="async" alt="" src="${this.o.thumbUrl(c.cover, ts)}"></div>` +
          `<div class="st"><b></b><span></span></div></div>`).join('');
        this.strips[r.si].forEach((c, i) => {
          const el = n.children[i];
          const im = el.querySelector('img');
          im.style.visibility = 'hidden';
          im.onload = () => { im.style.visibility = ''; };
          im.onerror = () => this.o.onError?.(c.cover, () => { n._k = null; this.render(); });
          el.querySelector('b').textContent = c.title;
          el.querySelector('span').textContent = c.sub;
        });
      } else if (r.k === 'f') {
        let x = r.x ?? this.P;
        for (let i = r.s; i < r.e; i++, x += r.cw + r.g) {
          const fo = this.folders[i];
          const key = 'f' + i;
          const n = this.node(key, 'f');
          n._f = fid;
          if (!(n._k === key && n._v === ver)) {
            n._k = key; n._v = ver; n._src = null;
            n.dataset.f = i;
            n.style.cssText = `transform:translate(${x}px,${r.y}px);width:${r.cw}px;height:${r.h}px`;
            n.querySelector('.a').textContent = fo.n;
            n.querySelector('.b').textContent = fo.sub ?? (fo.count != null ? (fo.count === 1 ? '1 Bild' : fo.count.toLocaleString('de-DE') + ' Bilder') : '');
            n.title = fo.n;
          }
          if (load && n._src === null) {
            const img = n.querySelector('img');
            img._cover = fo.cover;
            const src = fo.cover ? this.o.thumbUrl(fo.cover, this.thumbSize(r.cw, r.cw * 0.72)) : '';
            n._src = src;
            if (img.dataset.s !== src) {
              img.dataset.s = src;
              img.style.visibility = src ? '' : 'hidden';
              if (src) img.src = src; else img.removeAttribute('src');
            }
          }
        }
      } else {
        let x = this.P;
        let usedW = 0;
        const gaps = (r.e - r.s - 1) * this.G;
        for (let i = r.s; i < r.e; i++) {
          const it = this.items[i];
          let w = arOf(it) * r.h;
          if (r.full && i === r.e - 1) w = W - usedW - gaps; // Rundung ausgleichen
          w = Math.max(10, w);
          const key = 'i' + i;
          const n = this.node(key, 'i');
          n._f = fid;
          if (!(n._k === key && n._v === ver)) {
            n._k = key; n._v = ver;
            n.style.transform = `translate(${x}px,${r.y}px)`;
            n.style.width = w + 'px';
            n.style.height = r.h + 'px';
            n.dataset.i = i;
            n._sz = this.thumbSize(w, r.h);
            n._done = false;
            if (n.dataset.id !== it.id) {
              n.dataset.id = it.id;
              n.dataset.src = '';
              n.firstChild.classList.remove('ok');
              n.firstChild.removeAttribute('src');
            }
            n.classList.toggle('on', isFav(it.id));
            n.classList.toggle('sel', !!this.sel?.has(it.id));
            n.classList.toggle('vid', !!it.v);
            if (it.v) n.lastChild.textContent = it.d ? `${Math.floor(it.d / 60)}:${String(it.d % 60).padStart(2, '0')}` : '';
          }
          if (load && !n._done) {
            n._done = true;
            const src = this.o.thumbUrl(it, n._sz);
            if (src && n.dataset.src !== src) {
              n.dataset.src = src;
              n.firstChild.src = src;
            }
          }
          x += w + this.G;
          usedW += w;
        }
      }
    }
    for (const [key, n] of this.nodes) {
      if (n._f !== fid) {
        this.nodes.delete(key);
        n._k = null;
        const kind = key[0];
        if (this.pool[kind].length < 300) { n.style.display = 'none'; this.pool[kind].push(n); }
        else n.remove();
      }
    }
  }

  firstVisible() {
    const st = this.sc.scrollTop;
    for (let i = this.findRow(st); i < this.rows.length; i++) if (this.rows[i].k === 'r') return this.rows[i].s;
    return 0;
  }

  // Bildquellen neu berechnen (z. B. nach frischen Vorschaulinks)
  reload() {
    for (const [key, n] of this.nodes) {
      n._done = false;
      if (n._src !== undefined) n._src = null;
      if (key[0] === 's') n._k = null;
    }
    this.render();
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
    const y = (this.st ?? this.sc.scrollTop) + 60;
    let cur = this.headers[0]?.key;
    let lo = 0, hi = this.headers.length - 1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (this.headers[m].y <= y) { cur = this.headers[m].key; lo = m + 1; } else hi = m - 1;
    }
    return cur;
  }
}
