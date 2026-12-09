// Großansicht mit Blättern, Vorladen der Nachbarbilder und Wischen.
const ICON = {
  fav: '<svg viewBox="0 0 24 24"><path d="M12 20.3 4.6 13a4.7 4.7 0 0 1 6.7-6.7l.7.7.7-.7a4.7 4.7 0 0 1 6.7 6.7z"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19.5h14"/></svg>',
  ext: '<svg viewBox="0 0 24 24"><path d="M14 4h6v6m0-6-8.5 8.5M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  prev: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>',
};

const fmt = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export class Viewer {
  constructor(root, o) {
    this.root = root;
    this.o = o;
    this.list = [];
    this.i = 0;
    root.innerHTML = `
      <img class="lo" alt="" referrerpolicy="no-referrer">
      <img class="hi" alt="" referrerpolicy="no-referrer">
      <button class="nav p" data-tip="Zurück">${ICON.prev}</button>
      <button class="nav n" data-tip="Weiter">${ICON.next}</button>
      <div class="vbar">
        <div class="vinfo"><div class="vn"></div><div class="vm"><span class="vd"></span><a class="vp" href="#"></a></div></div>
        <div class="vtools">
          <span class="vc"></span>
          <button class="ib vfav" data-tip="Favorit (S)">${ICON.fav}</button>
          <button class="ib vdl" data-tip="Original herunterladen">${ICON.down}</button>
          <a class="ib vext" target="_blank" rel="noopener" data-tip="In Drive öffnen">${ICON.ext}</a>
          <button class="ib vx" data-tip="Schließen (Esc)">${ICON.close}</button>
        </div>
      </div>`;
    this.lo = root.querySelector('.lo');
    this.hi = root.querySelector('.hi');
    this.hi.onload = () => this.hi.classList.add('ok');
    this.hi.onerror = () => this.bigError();
    root.querySelector('.p').onclick = () => this.go(-1);
    root.querySelector('.n').onclick = () => this.go(1);
    root.querySelector('.vx').onclick = () => this.close();
    root.querySelector('.vfav').onclick = () => this.toggleFav();
    root.querySelector('.vdl').onclick = () => this.o.download(this.cur());
    root.querySelector('.vp').onclick = (e) => {
      e.preventDefault();
      const it = this.cur();
      this.close();
      this.o.onFolder(it);
    };

    // Wischen
    let sx = 0, sy = 0, down = false;
    root.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.vbar,.nav')) return;
      down = true; sx = e.clientX; sy = e.clientY;
    });
    root.addEventListener('pointerup', (e) => {
      if (!down) return;
      down = false;
      const dx = e.clientX - sx, dy = e.clientY - sy;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) this.go(dx < 0 ? 1 : -1);
      else if (dy > 90) this.close();
    });

    // Leiste blendet sich nach kurzer Zeit ohne Mausbewegung aus
    root.addEventListener('pointermove', () => this.wake());
  }

  wake() {
    this.root.classList.remove('idle');
    clearTimeout(this.idleT);
    this.idleT = setTimeout(() => this.root.classList.add('idle'), 2500);
  }

  get isOpen() { return !this.root.hidden; }
  cur() { return this.list[this.i]; }

  bigSize() {
    const px = Math.max(innerWidth, innerHeight) * (window.devicePixelRatio || 1);
    return px > 2048 ? 2560 : px > 1600 ? 2048 : 1600;
  }

  open(list, i) {
    this.list = list;
    this.i = i;
    this.root.hidden = false;
    document.body.classList.add('viewing');
    this.show();
    this.wake();
  }

  close() {
    if (this.root.hidden) return;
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
  }

  show() {
    const it = this.cur();
    if (!it) return;
    this.tried = false;
    if (this.blobUrl) { URL.revokeObjectURL(this.blobUrl); this.blobUrl = null; }
    this.lo.src = this.o.thumbUrl(it, 400);
    this.hi.classList.remove('ok');
    this.hi.src = this.o.thumbUrl(it, this.bigSize());
    const q = (s) => this.root.querySelector(s);
    q('.vn').textContent = it.n;
    q('.vd').textContent = it.t ? fmt.format(new Date(it.t)) : '';
    q('.vp').textContent = this.o.folderPath(it);
    q('.vc').textContent = `${(this.i + 1).toLocaleString('de-DE')} / ${this.list.length.toLocaleString('de-DE')}`;
    q('.vext').href = `https://drive.google.com/file/d/${it.id}/view`;
    q('.vfav').classList.toggle('on', this.o.isFav(it.id));
    q('.p').style.visibility = this.i > 0 ? '' : 'hidden';
    q('.n').style.visibility = this.i < this.list.length - 1 ? '' : 'hidden';
    // Nachbarn vorladen
    for (const d of [1, -1, 2]) {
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
    else return false;
    return true;
  }
}
