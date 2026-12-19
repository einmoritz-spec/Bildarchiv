// Großansicht mit Blättern, Vorladen der Nachbarbilder und Wischen.
const ICON = {
  fav: '<svg viewBox="0 0 24 24"><path d="M12 20.3 4.6 13a4.7 4.7 0 0 1 6.7-6.7l.7.7.7-.7a4.7 4.7 0 0 1 6.7 6.7z"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19.5h14"/></svg>',
  ext: '<svg viewBox="0 0 24 24"><path d="M14 4h6v6m0-6-8.5 8.5M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  prev: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>',
  share: '<svg viewBox="0 0 24 24"><path d="M14 5.5 20 11.5l-6 6M20 11.5h-8.5A7 7 0 0 0 4.5 18.5v1"/></svg>',
  show: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M8.5 5.5v13M15.5 5.5v13"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M9 6.5v11l9-5.5z"/></svg>',
};
const SHOW_MS = 5000;
const GAP = 24;           // Abstand zwischen den Bildern beim Wischen
const STORY_MS = 6500;   // Rückblick: so lange bleibt ein Bild stehen
const STORY_BARS = 10;   // mehr Striche zeigt die Leiste oben nie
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
      <img class="sbg" alt="" referrerpolicy="no-referrer">
      <div class="track">${'<div class="pane"><img class="lo" alt="" referrerpolicy="no-referrer"><img class="hi" alt="" referrerpolicy="no-referrer"></div>'.repeat(3)}</div>
      <button class="vplay" aria-label="Video abspielen">${ICON.play}<span></span></button>
      <div class="vframe"></div>
      <button class="nav p" data-tip="Zurück">${ICON.prev}</button>
      <button class="nav n" data-tip="Weiter">${ICON.next}</button>
      <div class="vbar">
        <button class="ib vback" aria-label="Zurück"><svg viewBox="0 0 24 24"><path d="M14.5 5.5 8 12l6.5 6.5"/></svg></button>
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
      </div>
      <div class="vact">
        <button class="vshare2">${ICON.share}<span>Teilen</span></button>
        <button class="vsave">${ICON.down}<span>Speichern</span></button>
        <button class="vfav">${ICON.fav}<span>Favorit</span></button>
      </div>
      <div class="sbars"></div>
      <div class="spop"></div>
      <button class="sx" aria-label="Schließen">${ICON.close}</button>
      <div class="sbot">
        <div class="sinfo"><div class="vo"></div><a class="vn" href="#"><span></span><i>›</i></a><div class="vd"></div></div>
        <div class="sbtns">
          <button class="sb sshare" aria-label="Teilen">${ICON.share}</button>
          <button class="sb sdl" aria-label="Herunterladen">${ICON.down}</button>
          <button class="sb vfav" aria-label="Favorit">${ICON.fav}</button>
        </div>
      </div>`;
    // Karussell wie bei Google Fotos: vorheriges, aktuelles und nächstes Bild liegen bereit
    this.track = root.querySelector('.track');
    this.panes = [...root.querySelectorAll('.pane')]; // [vorher, aktuell, nachher]
    this.layout();
    for (const p of this.panes) {
      const hi = p.querySelector('.hi');
      hi.onload = () => {
        hi.classList.add('ok');
        if (p === this.stage && hi.src === this.want) this.storyGo();
      };
      hi.onerror = () => { if (p === this.stage) this.bigError(); };
    }
    root.querySelector('.p').onclick = () => this.go(-1);
    root.querySelector('.n').onclick = () => this.go(1);
    root.querySelector('.vx').onclick = () => this.close();
    root.querySelector('.vback').onclick = () => this.close();
    root.querySelector('.vshare2').onclick = () => this.o.share(this.cur());
    root.querySelector('.vsave').onclick = () => this.o.download(this.cur());
    root.querySelectorAll('.vfav').forEach((b) => { b.onclick = () => this.toggleFav(); });
    root.querySelector('.sx').onclick = () => this.close();
    root.querySelector('.sshare').onclick = () => { this.pause(true); this.o.share(this.cur()); };
    root.querySelector('.sdl').onclick = () => { this.pause(true); this.o.download(this.cur()); };
    this.sbg = root.querySelector('.sbg');
    this.bars = root.querySelector('.sbars');
    this.bars.addEventListener('animationend', () => { if (this.story && !this.paused) this.storyNext(); });
    root.querySelector('.vdl').onclick = () => this.o.download(this.cur());
    root.querySelector('.vshare').onclick = () => this.o.share(this.cur());
    root.querySelector('.vshow').onclick = () => (this.playing ? this.stopShow() : this.startShow());
    root.querySelector('.vplay').onclick = () => this.playVideo();
    document.addEventListener('visibilitychange', () => {
      if (this.playing && document.visibilityState === 'visible') this.lockScreen();
    });
    root.querySelectorAll('.vn').forEach((a) => {
      a.onclick = (e) => {
        e.preventDefault();
        this.o.onFolder(this.cur());
      };
    });

    this.gestures();

    // Leiste blendet sich nach kurzer Zeit ohne Mausbewegung aus
    root.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') this.wake(); });
  }

  get stage() { return this.panes[1]; }
  get lo() { return this.panes[1].querySelector('.lo'); }
  get hi() { return this.panes[1].querySelector('.hi'); }

  // Rollen der drei Flächen verteilen (aktuelle in der Mitte, Nachbarn links/rechts daneben)
  layout() {
    this.panes.forEach((p, k) => {
      p.className = 'pane' + (k === 1 ? ' stage' : k === 0 ? ' prev' : ' next');
      p.style.transform = '';
      p.style.transition = '';
    });
  }

  // Eine Fläche mit einem Bild füllen – schon gefüllt: nichts tun (sonst flackert es)
  fill(p, it) {
    const lo = p.querySelector('.lo'), hi = p.querySelector('.hi');
    if (!it) { p.dataset.id = ''; lo.removeAttribute('src'); hi.removeAttribute('src'); hi.classList.remove('ok'); return; }
    if (p.dataset.id === it.id) return;
    p.dataset.id = it.id;
    lo.src = this.o.thumbUrl(it, 400);
    hi.classList.remove('ok');
    hi.src = this.o.thumbUrl(it, this.bigSize());
    if (hi.complete && hi.naturalWidth) hi.classList.add('ok');
  }

  // Streifen mitziehen; am Anfang/Ende gibt er nur gebremst nach
  drag(dx) {
    if ((dx > 0 && this.i === 0) || (dx < 0 && this.i === this.list.length - 1)) dx /= 3;
    this.track.style.transition = 'none';
    this.track.style.transform = `translate3d(${dx}px,0,0)`;
  }

  // Zum Nachbarbild gleiten (d = ±1) oder zurückfedern (d = 0)
  slide(d, ms = 280) {
    if (this.sliding) this.finishSlide();
    const j = this.i + d;
    if (d && (j < 0 || j >= this.list.length)) d = 0;
    const W = this.root.clientWidth + GAP;
    this.track.style.transition = `transform ${ms}ms cubic-bezier(.22,.8,.3,1)`;
    this.track.style.transform = d ? `translate3d(${-d * W}px,0,0)` : 'translate3d(0,0,0)';
    if (!d) return;
    this.sliding = d;
    const done = () => { if (this.sliding === d) this.finishSlide(); };
    this.track.addEventListener('transitionend', done, { once: true });
    this.slideT = setTimeout(done, ms + 80);
  }
  finishSlide() {
    const d = this.sliding;
    this.sliding = 0;
    clearTimeout(this.slideT);
    if (!d) return;
    // Flächen weiterreichen statt Bilder neu zu laden: das sichtbare Bild bleibt einfach stehen
    this.resetZoom();
    if (d > 0) this.panes.push(this.panes.shift()); else this.panes.unshift(this.panes.pop());
    this.layout();
    this.track.style.transition = 'none';
    this.track.style.transform = '';
    this.i += d;
    this.show();
    if (this.playing) this.tick();
  }

  // Wischen zum Blättern, zwei Finger oder Doppeltipp zum Zoomen, Ziehen im Zoom
  gestures() {
    const P = new Map();
    let start = null, pinch = null, lastTap = 0, moved = false, held = false, holdT = 0;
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
      if (e.target.closest('.vbar,.vact,.nav,.vplay,.sbot,.sx')) return;
      if (this.playing) { this.stopShow(); return; }
      P.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (P.size === 1) {
        start = { x: e.clientX, y: e.clientY, zx: z.x, zy: z.y, t: Date.now() }; moved = false; held = false;
        // Rückblick: gedrückt halten hält an
        clearTimeout(holdT);
        if (this.story) holdT = setTimeout(() => { if (!moved && P.size === 1) { held = true; if (!this.paused) this.pause(true, true); } }, 380);
      }
      else clearTimeout(holdT);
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
        if (Math.abs(dx) + Math.abs(dy) > 8) { moved = true; if (!held) clearTimeout(holdT); }
        if (z.s > 1) { z.x = start.zx + dx; z.y = start.zy + dy; clamp(); apply(false); }
        else if (moved && Math.abs(dx) > Math.abs(dy) && !this.story) this.drag(dx);
      }
    });
    const up = (e) => {
      if (!P.has(e.pointerId)) return;
      P.delete(e.pointerId);
      if (P.size === 1) { const [a] = [...P.values()]; start = { x: a.x, y: a.y, zx: z.x, zy: z.y, t: Date.now() }; pinch = null; return; }
      if (P.size) return;
      clearTimeout(holdT);
      pinch = null;
      if (!start) return;
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      if (z.s === 1) {
        const v = dx / Math.max(1, Date.now() - start.t); // Wischtempo (px/ms)
        const flick = Math.abs(dx) > this.root.clientWidth * 0.22 || (Math.abs(v) > 0.35 && Math.abs(dx) > 24);
        if (this.story) {
          // Rückblick: kein Blättern per Wischen; nach unten ziehen schließt weiterhin
          if (moved && !held && dy > 90 && Math.abs(dy) > Math.abs(dx)) this.close();
          else if (!moved && !held) this.storyTap(e.clientX);
          start = null;
          return;
        } else if (moved && Math.abs(dx) > Math.abs(dy)) {
          // Restweg je nach Tempo: schnelles Wischen gleitet kürzer
          this.slide(flick ? (dx < 0 ? 1 : -1) : 0, flick ? Math.max(160, Math.min(320, (this.root.clientWidth - Math.abs(dx)) / Math.max(1.2, Math.abs(v)))) : 220);
        } else if (moved && dy > 90 && Math.abs(dy) > Math.abs(dx)) this.close();
        else this.slide(0, 200);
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
          // Rückblick: Tippen hält an bzw. läuft weiter
          setTimeout(() => { if (lastTap === now) { if (this.story) this.pause(!this.paused); else this.root.classList.toggle('idle'); } }, 300);
        }
      }
      start = null;
    };
    r.addEventListener('contextmenu', (e) => { if (this.story) e.preventDefault(); });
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
    this.story = !!mem;        // true = Rückblick, 'show' = Diashow im selben Aussehen
    this.memo = mem === true;
    this.paused = false;
    this.ended = false;
    this.root.classList.toggle('story', this.story);
    this.root.classList.remove('spaused');
    this.sliding = 0;
    this.track.style.transition = 'none';
    this.track.style.transform = '';
    if (this.story) { this.lockScreen(); for (const p of this.panes) this.fill(p, null); }
    this.root.hidden = false;
    document.body.classList.add('viewing');
    this.root.classList.remove('idle');
    this.show();
    if (matchMedia('(hover: hover)').matches) this.wake();
  }

  close() {
    if (this.root.hidden) return;
    this.stopShow();
    if (this.story) { this.story = false; this.lock?.release?.().catch(() => {}); this.lock = null; }
    this.sbg.removeAttribute('src');
    this.stopVideo();
    this.root.hidden = true;
    document.body.classList.remove('viewing');
    for (const p of this.panes) this.fill(p, null);
    if (this.blobUrl) { URL.revokeObjectURL(this.blobUrl); this.blobUrl = null; }
    this.o.onClose?.(this.cur());
  }

  go(d) {
    const j = this.i + d;
    if (j < 0 || j >= this.list.length) return;
    this.ended = false;
    if (!this.story && !this.playing && !this.root.hidden) { this.slide(d); return; }
    this.i = j;
    this.show();
    if (this.playing) this.tick();
  }

  // ---- Rückblick (wie Geschichten): Striche oben, läuft von selbst weiter
  // Höchstens STORY_BARS Striche; bei mehr Bildern wandert der Ausschnitt mit,
  // ein blasser Strich am Rand zeigt, dass es dort weitergeht.
  storyBars() {
    const n = this.list.length, w = Math.min(n, STORY_BARS);
    const a = Math.max(0, Math.min(this.i - Math.floor(w / 2) + 1, n - w));
    let h = '';
    for (let k = a; k < a + w; k++) {
      const more = (k === a && a > 0) || (k === a + w - 1 && a + w < n);
      h += `<span class="${k < this.i ? 'done' : k === this.i ? 'now' : ''}${more ? ' more' : ''}"><i></i></span>`;
    }
    this.bars.innerHTML = h;
    this.bars.style.setProperty('--ms', STORY_MS + 'ms');
    this.started = false;
    this.root.classList.remove('srun');
    clearTimeout(this.storyT);
    // lädt zu lange: trotzdem loslaufen (aber erst, wenn das neue Bild steht)
    this.storyT = setTimeout(() => { if (this.swapped === this.cur()) this.storyGo(); else this.storyT = setTimeout(() => this.storyGo(), 1500); }, 2500);
  }
  // Zeit läuft erst, wenn das Bild zu sehen ist; Videos bleiben stehen
  storyGo() {
    if (!this.story || this.started || this.cur()?.v) return;
    this.started = true;
    clearTimeout(this.storyT);
    void this.root.offsetWidth;
    this.root.classList.add('srun');
  }
  // Tippen: angehalten → läuft weiter; sonst nächstes Bild (ganz links: vorheriges)
  storyTap(x) {
    this.resetZoom();
    if (this.paused) {
      if (this.ended) { this.close(); return; }
      this.pause(false, true);
    } else if (x < this.root.clientWidth * 0.22 && this.i > 0) this.go(-1);
    else this.storyNext();
  }
  storyNext() {
    if (this.i < this.list.length - 1) this.go(1);
    else { this.ended = true; this.pause(true); } // am Ende stehen bleiben und die Infos zeigen
  }
  // pop: kurz ein Pause-/Weiter-Zeichen in der Mitte zeigen
  pause(on, pop) {
    if (!this.story) return;
    this.paused = on;
    this.root.classList.toggle('spaused', on);
    if (!pop) return;
    const el = this.root.querySelector('.spop');
    el.innerHTML = on ? ICON.pause : ICON.play;
    el.classList.remove('pop');
    void el.offsetWidth;
    el.classList.add('pop');
    if (on) navigator.vibrate?.(12);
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
    const loUrl = this.o.thumbUrl(it, 400), hiUrl = this.o.thumbUrl(it, this.bigSize());
    this.want = hiUrl;
    if (!this.story) {
      this.swapped = it;
      this.fill(this.stage, it);
      this.fill(this.panes[0], this.list[this.i - 1]);
      this.fill(this.panes[2], this.list[this.i + 1]);
    }
    const swap = () => {
      if (!this.story || this.cur() !== it || this.swapped === it) return;
      this.stage.dataset.id = it.id;
      this.swapped = it;
      this.lo.src = loUrl;
      if (this.story) {
        this.sbg.src = loUrl;
        // Bild ähnlich geformt wie der Bildschirm: ganz ausfüllen (wenig abgeschnitten), sonst mit unscharfem Hintergrund
        const ar = it.w && it.h ? it.w / it.h : 0, sr = innerWidth / innerHeight;
        this.root.classList.toggle('sfill', !!ar && Math.max(ar, sr) / Math.min(ar, sr) < 1.3);
      }
      this.hi.classList.remove('ok');
      this.hi.src = hiUrl;
      if (this.story && this.hi.complete && this.hi.naturalWidth) { this.hi.classList.add('ok'); this.storyGo(); }
    };
    this.swapped = null;
    // Rückblick: altes Bild stehen lassen, bis das neue geladen ist – kein schwarzes Aufblitzen beim Wischen
    if (this.story && this.lo.getAttribute('src')) {
      const pre = new Image();
      pre.referrerPolicy = 'no-referrer';
      pre.src = loUrl;
      if (pre.complete && pre.naturalWidth) swap();
      else { pre.onload = pre.onerror = swap; setTimeout(swap, 1500); }
    } else swap();
    const q = (s) => this.root.querySelector(s);
    const all = (s, f) => this.root.querySelectorAll(s).forEach(f);
    all('.vn span', (e) => { e.textContent = this.o.title(it); });
    all('.vn', (e) => { e.title = `${it.n}\n${this.o.folderPath(it)}`; });
    all('.vd', (e) => { e.textContent = when(it.t); });
    if (innerWidth < 761) this.root.querySelector('.sinfo .vd').textContent = when(it.t).replace(/ Uhr$/, '');
    all('.vo', (e) => { e.textContent = it.t && this.memo ? ago(it.t) : ''; });
    q('.vc').textContent = `${(this.i + 1).toLocaleString('de-DE')} / ${this.list.length.toLocaleString('de-DE')}`;
    q('.vext').href = `https://drive.google.com/file/d/${it.id}/view`;
    all('.vfav', (e) => e.classList.toggle('on', this.o.isFav(it.id)));
    q('.p').style.visibility = this.i > 0 ? '' : 'hidden';
    q('.n').style.visibility = this.i < this.list.length - 1 ? '' : 'hidden';
    // Nachbarn vorladen (die direkten liegen in der normalen Ansicht schon bereit)
    if (this.story) this.storyBars();
    for (const d of this.story ? [1, -1] : [2, -2]) {
      const n = this.list[this.i + d];
      if (n) {
        for (const sz of [400, this.bigSize()]) { const im = new Image(); im.referrerPolicy = 'no-referrer'; im.src = this.o.thumbUrl(n, sz); }
      }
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
    const on = this.o.isFav(it.id);
    this.root.querySelectorAll('.vfav').forEach((b) => b.classList.toggle('on', on));
  }

  key(e) {
    if (e.key === 'ArrowRight') this.go(1);
    else if (e.key === 'ArrowLeft') this.go(-1);
    else if (e.key === 'Escape') this.close();
    else if (e.key === 's' || e.key === 'S') this.toggleFav();
    else if (e.key === ' ' && this.story) this.pause(!this.paused);
    else if (e.key === ' ') this.playing ? this.stopShow() : this.startShow();
    else return false;
    return true;
  }
}
