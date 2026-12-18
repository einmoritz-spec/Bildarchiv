// Großansicht mit Blättern, Vorladen der Nachbarbilder und Wischen.
const ICON = {
  fav: '<svg viewBox="0 0 24 24"><path d="M12 20.3 4.6 13a4.7 4.7 0 0 1 6.7-6.7l.7.7.7-.7a4.7 4.7 0 0 1 6.7 6.7z"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19.5h14"/></svg>',
  ext: '<svg viewBox="0 0 24 24"><path d="M14 4h6v6m0-6-8.5 8.5M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  prev: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>',
  share: '<svg viewBox="0 0 24 24"><path d="M12 15V3.5m0 0L7.5 8M12 3.5 16.5 8M7 11H5.5A1.5 1.5 0 0 0 4 12.5v6A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5v-6a1.5 1.5 0 0 0-1.5-1.5H17"/></svg>',
  show: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M8.5 5.5v13M15.5 5.5v13"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M9 6.5v11l9-5.5z"/></svg>',
};
const SHOW_MS = 5000;
const dur = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

const fmtDay = new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
const fmtDayShort = new Intl.DateTimeFormat('de-DE', { weekday: 'short', day: 'numeric', month: 'long' });
const fmtTime = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' });
// „Samstag, 18. Dezember · 15:28 Uhr“ – das Jahr steht schon im Titel
function when(t) {
  if (!t) return '';
  const d = new Date(t);
  return `${(innerWidth < 420 ? fmtDayShort : fmtDay).format(d)} · ${fmtTime.format(d)} Uhr`;
}
// „Heute vor 16 Jahren“ / „Vor 3 Jahren“
function ago(t) {
  const d = new Date(t), now = new Date();
  const n = now.getFullYear() - d.getFullYear();
  if (n < 1) return '';
  const today = d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  const j = n === 1 ? 'einem Jahr' : `${n} Jahren`;
  return today ? `Heute vor ${j}` : `Vor ${j}`;
}

export class Viewer {
  constructor(root, o) {
    this.root = root;
    this.o = o;
    this.list = [];
    this.i = 0;
    root.innerHTML = `
      <div class="stage"><img class="lo" alt="" referrerpolicy="no-referrer"><img class="hi" alt="" referrerpolicy="no-referrer"></div>
      <button class="vplay" aria-label="Video abspielen">${ICON.play}<span></span></button>
      <div class="vframe"></div>
      <button class="nav p" data-tip="Zurück">${ICON.prev}</button>
      <button class="nav n" data-tip="Weiter">${ICON.next}</button>
      <div class="vbar">
        <div class="vinfo"><div class="vo"></div><a class="vn" href="#"><span></span><i>›</i></a><div class="vd"></div></div>
        <div class="vtools">
          <span class="vc"></span>
          <button class="ib vshow" data-tip="Diashow (Leertaste)">${ICON.show}</button>
          <button class="ib vshare" data-tip="Teilen">${ICON.share}</button>
          <button class="ib vfav" data-tip="Favorit (S)">${ICON.fav}</button>
          <button class="ib vdl" data-tip="Original herunterladen">${ICON.down}</button>
          <a class="ib vext" target="_blank" rel="noopener" data-tip="In Drive öffnen">${ICON.ext}</a>
          <button class="ib vx" data-tip="Schließen (Esc)">${ICON.close}</button>
        </div>
      </div>`;
    this.stage = root.querySelector('.stage');
    this.lo = root.querySelector('.lo');
    this.hi = root.querySelector('.hi');
    this.hi.onload = () => this.hi.classList.add('ok');
    this.hi.onerror = () => this.bigError();
    root.querySelector('.p').onclick = () => this.go(-1);
    root.querySelector('.n').onclick = () => this.go(1);
    root.querySelector('.vx').onclick = () => this.close();
    root.querySelector('.vfav').onclick = () => this.toggleFav();
    root.querySelector('.vdl').onclick = () => this.o.download(this.cur());
    root.querySelector('.vshare').onclick = () => this.o.share(this.cur());
    root.querySelector('.vshow').onclick = () => (this.playing ? this.stopShow() : this.startShow());
    root.querySelector('.vplay').onclick = () => this.playVideo();
    document.addEventListener('visibilitychange', () => {
      if (this.playing && document.visibilityState === 'visible') this.lockScreen();
    });
    root.querySelector('.vn').onclick = (e) => {
      e.preventDefault();
      this.o.onFolder(this.cur());
    };

    this.gestures();

    // Leiste blendet sich nach kurzer Zeit ohne Mausbewegung aus
    root.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') this.wake(); });
  }

  // Wischen zum Blättern, zwei Finger oder Doppeltipp zum Zoomen, Ziehen im Zoom
  gestures() {
    const P = new Map();
    let start = null, pinch = null, lastTap = 0, moved = false;
    const z = { s: 1, x: 0, y: 0 };
    this.z = z;
    const apply = (anim) => {
      this.stage.style.transition = anim ? 'transform .2s' : 'none';
      this.stage.style.transform = z.s === 1 ? '' : `translate(${z.x}px,${z.y}px) scale(${z.s})`;
      this.root.classList.toggle('zoomed', z.s > 1);
    };
    this.resetZoom = () => { z.s = 1; z.x = 0; z.y = 0; apply(false); };
    const clamp = () => {
      const mx = (innerWidth * (z.s - 1)) / 2, my = (innerHeight * (z.s - 1)) / 2;
      z.x = Math.max(-mx, Math.min(mx, z.x));
      z.y = Math.max(-my, Math.min(my, z.y));
    };
    const zoomAt = (ns, cx, cy) => {
      ns = Math.max(1, Math.min(5, ns));
      const ox = cx - innerWidth / 2, oy = cy - innerHeight / 2;
      z.x = ox - ((ox - z.x) * ns) / z.s;
      z.y = oy - ((oy - z.y) * ns) / z.s;
      z.s = ns;
      if (z.s <= 1.01) { z.s = 1; z.x = 0; z.y = 0; }
      clamp();
    };
    const r = this.root;
    r.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.vbar,.nav,.vplay')) return;
      if (this.playing) { this.stopShow(); return; }
      P.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (P.size === 1) { start = { x: e.clientX, y: e.clientY, zx: z.x, zy: z.y, t: Date.now() }; moved = false; }
      if (P.size === 2) {
        const [a, b] = [...P.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), s: z.s, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, zx: z.x, zy: z.y };
      }
    });
    r.addEventListener('pointermove', (e) => {
      if (!P.has(e.pointerId)) return;
      P.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (P.size === 2 && pinch) {
        const [a, b] = [...P.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        z.s = pinch.s; z.x = pinch.zx; z.y = pinch.zy;
        zoomAt(pinch.s * d / pinch.d, pinch.x, pinch.y);
        moved = true;
        apply(false);
      } else if (P.size === 1 && start) {
        const dx = e.clientX - start.x, dy = e.clientY - start.y;
        if (Math.abs(dx) + Math.abs(dy) > 8) moved = true;
        if (z.s > 1) { z.x = start.zx + dx; z.y = start.zy + dy; clamp(); apply(false); }
        else if (moved && Math.abs(dx) > Math.abs(dy)) this.stage.style.transform = `translateX(${dx}px)`, this.stage.style.transition = 'none';
      }
    });
    const up = (e) => {
      if (!P.has(e.pointerId)) return;
      P.delete(e.pointerId);
      if (P.size === 1) { const [a] = [...P.values()]; start = { x: a.x, y: a.y, zx: z.x, zy: z.y, t: Date.now() }; pinch = null; return; }
      if (P.size) return;
      pinch = null;
      if (!start) return;
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      if (z.s === 1) {
        if (moved && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) { this.stage.style.transform = ''; this.go(dx < 0 ? 1 : -1); }
        else if (moved && dy > 90 && Math.abs(dy) > Math.abs(dx)) this.close();
        else this.stage.style.transform = '';
      }
      if (!moved) {
        const now = Date.now();
        if (now - lastTap < 300) {
          if (z.s > 1) { z.s = 1; z.x = 0; z.y = 0; } else zoomAt(2.5, e.clientX, e.clientY);
          apply(true);
          lastTap = 0;
        } else {
          lastTap = now;
          // einfacher Tipp: Leiste ein-/ausblenden
          setTimeout(() => { if (lastTap === now) this.root.classList.toggle('idle'); }, 300);
        }
      }
      start = null;
    };
    r.addEventListener('pointerup', up);
    r.addEventListener('pointercancel', up);
    r.addEventListener('wheel', (e) => {
      e.preventDefault();
      zoomAt(z.s * (e.deltaY < 0 ? 1.15 : 1 / 1.15), e.clientX, e.clientY);
      apply(false);
    }, { passive: false });
  }

  wake() {
    this.root.classList.remove('idle');
    clearTimeout(this.idleT);
    this.idleT = setTimeout(() => this.root.classList.add('idle'), 2500);
  }

  get isOpen() { return !this.root.hidden; }
  cur() { return this.list[this.i]; }

  bigSize() {
    const px = Math.max(innerWidth, innerHeight) * Math.min(2, window.devicePixelRatio || 1);
    return px > 2048 ? 2560 : px > 1600 ? 2048 : 1600;
  }

  // mem: als Erinnerung („An diesem Tag“) geöffnet – Infos groß unten
  open(list, i, mem = false) {
    this.list = list;
    this.i = i;
    this.root.classList.toggle('mem', !!mem);
    this.root.hidden = false;
    document.body.classList.add('viewing');
    this.root.classList.remove('idle');
    this.show();
    if (matchMedia('(hover: hover)').matches) this.wake();
  }

  close() {
    if (this.root.hidden) return;
    this.stopShow();
    this.stopVideo();
    this.root.hidden = true;
    document.body.classList.remove('viewing');
    this.hi.removeAttribute('src');
    this.lo.removeAttribute('src');
    if (this.blobUrl) { URL.revokeObjectURL(this.blobUrl); this.blobUrl = null; }
    this.o.onClose?.(this.cur());
  }

  go(d) {
    const j = this.i + d;
    if (j < 0 || j >= this.list.length) return;
    this.i = j;
    this.show();
    if (this.playing) this.tick();
  }

  // ---- Diashow
  startShow() {
    if (!this.list.some((x) => !x.v)) return;
    this.playing = true;
    this.root.classList.add('playing', 'idle');
    this.root.querySelector('.vshow').innerHTML = ICON.pause;
    if (this.cur()?.v) { this.advance(); return; }
    // Vollbild und Bildschirm wach halten (wichtig auf dem Handy)
    try { if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {}); } catch {}
    this.lockScreen();
    this.tick();
  }

  stopShow() {
    if (!this.playing) return;
    this.playing = false;
    clearTimeout(this.showT);
    this.root.classList.remove('playing', 'idle');
    this.root.querySelector('.vshow').innerHTML = ICON.show;
    this.lock?.release?.().catch(() => {});
    this.lock = null;
  }

  lockScreen() {
    navigator.wakeLock?.request('screen').then((l) => { this.lock = l; }).catch(() => {});
  }

  tick() {
    clearTimeout(this.showT);
    this.showT = setTimeout(() => this.advance(), SHOW_MS);
  }

  advance() {
    if (!this.playing) return;
    const n = this.list.length;
    let j = this.i;
    for (let k = 0; k < n; k++) { j = (j + 1) % n; if (!this.list[j].v) break; }
    // erst umschalten, wenn das nächste Bild geladen ist
    const im = new Image();
    im.referrerPolicy = 'no-referrer';
    let done = false;
    const go = () => {
      if (done || !this.playing) return;
      done = true;
      this.i = j;
      this.show(true);
      this.tick();
    };
    im.onload = im.onerror = go;
    setTimeout(go, 4000);
    im.src = this.o.thumbUrl(this.list[j], this.bigSize());
  }

  // ---- Video
  playVideo() {
    const it = this.cur();
    if (!it?.v) return;
    const v = this.o.videoUrl(it);
    if (!v) return;
    this.stopShow();
    const f = this.root.querySelector('.vframe');
    if (v.native) {
      f.innerHTML = '<video controls autoplay playsinline preload="auto"></video>';
      const el = f.firstChild;
      el.src = v.src;
      el.onerror = () => this.o.onVideoError?.(it);
    } else {
      f.innerHTML = `<iframe src="${v.src}" allow="autoplay; fullscreen" allowfullscreen></iframe>`;
    }
    this.root.classList.add('vplaying');
  }

  stopVideo() {
    const f = this.root.querySelector('.vframe');
    const v = f.querySelector('video');
    if (v) { v.pause(); v.removeAttribute('src'); v.load(); }
    if (f.firstChild) f.innerHTML = '';
    this.root.classList.remove('vplaying');
  }

  show(fade = false) {
    const it = this.cur();
    if (!it) return;
    this.resetZoom();
    this.stopVideo();
    this.root.classList.toggle('isvideo', !!it.v);
    this.root.querySelector('.vplay span').textContent = it.v && it.d ? dur(it.d) : '';
    if (fade) {
      this.stage.classList.remove('fade');
      void this.stage.offsetWidth;
      this.stage.classList.add('fade');
    }
    this.tried = false;
    if (this.blobUrl) { URL.revokeObjectURL(this.blobUrl); this.blobUrl = null; }
    this.lo.src = this.o.thumbUrl(it, 400);
    this.hi.classList.remove('ok');
    this.hi.src = this.o.thumbUrl(it, this.bigSize());
    const q = (s) => this.root.querySelector(s);
    q('.vn span').textContent = this.o.title(it);
    q('.vn').title = `${it.n}\n${this.o.folderPath(it)}`;
    q('.vd').textContent = when(it.t);
    q('.vo').textContent = it.t ? ago(it.t) : '';
    q('.vc').textContent = `${(this.i + 1).toLocaleString('de-DE')} / ${this.list.length.toLocaleString('de-DE')}`;
    q('.vext').href = `https://drive.google.com/file/d/${it.id}/view`;
    q('.vfav').classList.toggle('on', this.o.isFav(it.id));
    q('.p').style.visibility = this.i > 0 ? '' : 'hidden';
    q('.n').style.visibility = this.i < this.list.length - 1 ? '' : 'hidden';
    // Nachbarn vorladen
    for (const d of innerWidth < 760 ? [1, -1] : [1, -1, 2]) {
      const n = this.list[this.i + d];
      if (n) { const im = new Image(); im.referrerPolicy = 'no-referrer'; im.src = this.o.thumbUrl(n, this.bigSize()); }
    }
  }

  bigError() {
    const it = this.cur();
    if (!it || !this.hi.getAttribute('src')) return;
    if (!this.tried) {
      this.tried = true;
      this.o.onBigError(it, (blobUrl) => {
        if (this.cur() !== it) return;
        if (blobUrl) { this.blobUrl = blobUrl; this.hi.src = blobUrl; }
        else { this.lo.src = this.o.thumbUrl(it, 400); this.hi.src = this.o.thumbUrl(it, this.bigSize()); }
      });
    }
  }

  toggleFav() {
    const it = this.cur();
    this.o.onFav(it);
    this.root.querySelector('.vfav').classList.toggle('on', this.o.isFav(it.id));
  }

  key(e) {
    if (e.key === 'ArrowRight') this.go(1);
    else if (e.key === 'ArrowLeft') this.go(-1);
    else if (e.key === 'Escape') this.close();
    else if (e.key === 's' || e.key === 'S') this.toggleFav();
    else if (e.key === ' ') this.playing ? this.stopShow() : this.startShow();
    else return false;
    return true;
  }
}
