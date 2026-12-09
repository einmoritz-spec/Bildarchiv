import { DEMO, REINDEX_AFTER_H } from './config.js';
import * as store from './store.js';
import * as auth from './auth.js';
import * as drive from './drive.js';
import { Grid } from './grid.js';
import { Viewer } from './viewer.js';
import { demoIndex, demoThumb } from './demo.js';

const $ = (s, r = document) => r.querySelector(s);
const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const num = (n) => n.toLocaleString('de-DE');
const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

// ---------------------------------------------------------------- Zustand
const S = {
  rootId: localStorage.getItem('ba_root') || '',
  rootName: localStorage.getItem('ba_rootName') || '',
  folders: new Map(),
  files: [],
  byDate: [],
  months: [],
  years: [],
  favs: new Set(),
  favAt: 0,
  tab: 'zeit',
  folderId: '',
  sort: localStorage.getItem('ba_sort') || 'datum',
  mobile: matchMedia('(max-width: 760px)').matches,
  expanded: new Set(),
  indexing: false,
  indexedAt: 0,
  scroll: {},
};

const mq = matchMedia('(max-width: 760px)');
const rowKey = () => (S.mobile ? 'ba_rowH_m' : 'ba_rowH');
S.rowH = +localStorage.getItem(rowKey()) || (S.mobile ? 118 : 230);
mq.addEventListener('change', () => {
  S.mobile = mq.matches;
  S.rowH = +localStorage.getItem(rowKey()) || (S.mobile ? 118 : 230);
  renderSub();
  grid.relayout();
  renderScrubber();
});

// ---------------------------------------------------------------- Vorschaubilder
function thumbUrl(it, size) {
  if (DEMO) return demoThumb(it, size);
  if (!it.th) return '';
  return it.th.replace(/=s\d+(-[\w-]*)?$/, '') + '=s' + size;
}

// ---------------------------------------------------------------- Daten aufbereiten
function apply(data) {
  const F = new Map();
  F.set(S.rootId, { id: S.rootId, n: S.rootName || 'Ordner', p: null, kids: [], own: [], count: 0, cover: null });
  for (const f of data.folders) F.set(f.id, { id: f.id, n: f.n, p: f.p, kids: [], own: [], count: 0, cover: null });
  for (const f of F.values()) if (f.p && F.has(f.p)) F.get(f.p).kids.push(f);
  const files = data.files.filter((f) => F.has(f.p));
  for (const f of files) F.get(f.p).own.push(f);

  // Anzahl (mit Unterordnern) und Titelbild je Ordner, von unten nach oben
  const order = [];
  const stack = [F.get(S.rootId)];
  while (stack.length) {
    const f = stack.pop();
    order.push(f);
    f.kids.sort((a, b) => a.n.localeCompare(b.n, 'de', { numeric: true }));
    for (const k of f.kids) stack.push(k);
  }
  for (let i = order.length - 1; i >= 0; i--) {
    const f = order[i];
    f.own.sort((a, b) => b.t - a.t);
    f.count = f.own.length + f.kids.reduce((s, k) => s + k.count, 0);
    f.newest = Math.max(f.own[0]?.t || 0, ...f.kids.map((k) => k.newest || 0));
    f.cover = f.own[0] || f.kids.reduce((best, k) => (!best || (k.cover && k.newest > best.t) ? k.cover || best : best), null);
  }

  S.folders = F;
  S.files = files;
  S.byDate = files.slice().sort((a, b) => b.t - a.t);
  S.months = [];
  let cur = null;
  for (const f of S.byDate) {
    const d = new Date(f.t);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    if (!cur || cur.key !== key) {
      cur = { key, y: d.getFullYear(), label: `${MONTHS[d.getMonth()]} ${d.getFullYear()}`, items: [] };
      S.months.push(cur);
    }
    cur.items.push(f);
  }
  for (const m of S.months) m.sub = num(m.items.length);
  S.years = [...new Set(S.months.map((m) => m.y))];
}

function folderPath(id) {
  const parts = [];
  let f = S.folders.get(id);
  while (f) { parts.unshift(f.n); f = f.p ? S.folders.get(f.p) : null; }
  return parts.join(' / ');
}

// ---------------------------------------------------------------- Oberfläche
const scroller = $('#scroller');
const grid = new Grid(scroller, {
  thumbUrl,
  rowH: () => S.rowH,
  pad: () => (S.mobile ? 3 : 16),
  gap: () => (S.mobile ? 2 : 4),
  folderMin: () => (S.mobile ? 140 : 190),
  isFav: (id) => S.favs.has(id),
  onFav: toggleFav,
  onOpen: (list, i) => viewer.open(list, i),
  onFolder: (fo) => openFolder(fo.id),
  onError: thumbError,
  onArFix: () => markDirty(),
  onScroll: () => { updateSubActive(); updateScrubPos(); },
});

const viewer = new Viewer($('#viewer'), {
  thumbUrl,
  isFav: (id) => S.favs.has(id),
  onFav: toggleFav,
  folderPath: (it) => folderPath(it.p),
  onFolder: (it) => { closeViewerNow(); openFolder(it.p, history.state?.v); },
  download,
  onBigError: bigError,
});

// ---- Verlauf: Zurück-Geste/-Taste
// Ordner werden so in den Verlauf gelegt, dass „Zurück“ immer in den übergeordneten Ordner führt.
function openFolder(id, replace = false) {
  const target = S.folders.get(id);
  if (!target) return;
  const chain = [];
  for (let f = target; f; f = f.p ? S.folders.get(f.p) : null) chain.unshift(f.id);
  const cur = S.tab === 'ordner' && !replace ? S.folderId : null;
  let i = 0;
  if (cur && chain.includes(cur)) i = chain.indexOf(cur) + 1;
  if (i >= chain.length) return;
  const first = i;
  for (; i < chain.length; i++) {
    const st = { f: chain[i], pp: i > 0 && (i > first || !!cur) };
    if (replace && i === first) history.replaceState(st, '', `#/ordner/${chain[i]}`);
    else history.pushState(st, '', `#/ordner/${chain[i]}`);
  }
  route();
}

function folderUp() {
  const f = S.folders.get(S.folderId);
  if (!f?.p || !S.folders.has(f.p)) return;
  if (history.state?.pp) history.back();
  else { history.replaceState({ f: f.p }, '', `#/ordner/${f.p}`); route(); }
}

function openTab(t) {
  if (t === 'ordner') openFolder(S.lastFolder || S.rootId);
  else go(`#/${t}`);
}

function go(hash) {
  if (location.hash === hash) route();
  else location.hash = hash;
}

function route() {
  const h = location.hash.replace(/^#\/?/, '').split('/');
  const prevKey = S.tab + ':' + S.folderId;
  S.scroll[prevKey] = scroller.scrollTop;
  if (h[0] === 'ordner') {
    S.tab = 'ordner';
    S.folderId = S.folders.has(h[1]) ? h[1] : S.rootId;
  } else if (h[0] === 'favoriten') {
    S.tab = 'favoriten';
    S.folderId = '';
  } else {
    S.tab = 'zeit';
    S.folderId = '';
  }
  if (S.tab === 'ordner') S.lastFolder = S.folderId;
  render();
  const k = S.tab + ':' + S.folderId;
  scroller.scrollTop = S.scroll[k] || 0;
  grid.render();
  updateSubActive();
  updateScrubPos();
}

function render(keepScroll = false) {
  document.querySelectorAll('#tabs a').forEach((a) => a.classList.toggle('on', a.dataset.tab === S.tab));
  document.body.dataset.tab = S.tab;
  renderSub();
  renderSidebar();
  grid.setData(sections(), keepScroll);
  renderScrubber();
  $('#empty').hidden = !!(grid.items.length || grid.folders.length) || S.indexing;
}

function sections() {
  if (S.tab === 'zeit') return S.months;
  if (S.tab === 'favoriten') {
    return S.months
      .map((m) => ({ ...m, items: m.items.filter((f) => S.favs.has(f.id)) }))
      .filter((m) => m.items.length)
      .map((m) => ({ ...m, sub: num(m.items.length) }));
  }
  const f = S.folders.get(S.folderId);
  if (!f) return [];
  const own = S.sort === 'name'
    ? f.own.slice().sort((a, b) => a.n.localeCompare(b.n, 'de', { numeric: true }))
    : f.own;
  const kids = S.sort === 'name' ? f.kids : f.kids.slice().sort((a, b) => (b.newest || 0) - (a.newest || 0));
  return [{ key: 'fo', folders: kids, items: own }];
}

// ---- Unterleiste
function renderSub() {
  lastSubKey = null;
  const sub = $('#subitems');
  sub.innerHTML = '';
  const cur = S.folders.get(S.folderId);
  $('#here').textContent = S.tab === 'ordner' && cur ? cur.n : '';
  $('#up').style.visibility = cur?.p && S.folders.has(cur.p) ? '' : 'hidden';
  if (S.tab === 'zeit') {
    for (const y of S.years) {
      const a = document.createElement('a');
      a.textContent = y;
      a.dataset.y = y;
      a.onclick = () => jumpYear(y);
      sub.appendChild(a);
    }
  } else if (S.tab === 'ordner') {
    for (const [k, l] of [['datum', 'Datum'], ['name', 'Name']]) {
      const a = document.createElement('a');
      a.textContent = l;
      a.dataset.sort = k;
      a.classList.toggle('on', S.sort === k);
      a.onclick = () => setSort(k);
      sub.appendChild(a);
    }
  }
  updateCount();
}

function updateCount() {
  let t = '';
  if (S.indexing) t = `Einlesen … ${num(S.indexProgress?.files || 0)} Bilder · ${num(S.indexProgress?.folders || 0)} Ordner`;
  else if (S.tab === 'ordner') t = num(S.folders.get(S.folderId)?.count || 0);
  else if (S.tab === 'favoriten') t = num(grid.items.length);
  else t = num(S.files.length);
  $('#count').textContent = t;
}

function jumpYear(y) {
  const m = S.months.find((m) => m.y === y);
  if (m) grid.scrollToKey(m.key);
}

function setSort(k) {
  S.sort = k;
  localStorage.setItem('ba_sort', k);
  renderSub();
  grid.setData(sections());
  scroller.scrollTop = 0;
}

let lastSubKey = null;
function updateSubActive() {
  if (S.tab !== 'zeit') return;
  const k = grid.currentKey();
  if (k === lastSubKey) return;
  lastSubKey = k;
  const y = k ? +k.slice(0, 4) : null;
  document.querySelectorAll('#subitems a').forEach((a) => a.classList.toggle('on', +a.dataset.y === y));
}

// ---- Seitenleiste (Ordnerbaum)
function renderSidebar() {
  const sb = $('#sidebar');
  if (S.tab !== 'ordner') { sb.innerHTML = ''; return; }
  // Pfad zum aktuellen Ordner aufklappen
  let f = S.folders.get(S.folderId);
  while (f) { S.expanded.add(f.id); f = f.p ? S.folders.get(f.p) : null; }

  const rows = [];
  const walk = (fo, depth) => {
    rows.push([fo, depth]);
    if (S.expanded.has(fo.id)) for (const k of fo.kids) walk(k, depth + 1);
  };
  walk(S.folders.get(S.rootId), 0);

  sb.innerHTML = '';
  rows.forEach(([fo, depth], i) => {
    const r = document.createElement('div');
    r.className = 'tr' + (fo.id === S.folderId ? ' on' : '');
    r.style.paddingLeft = 10 + depth * 14 + 'px';
    r.dataset.id = fo.id;
    const tg = document.createElement('span');
    tg.className = 'tg' + (fo.kids.length ? '' : ' no') + (S.expanded.has(fo.id) ? ' open' : '');
    tg.onclick = (e) => {
      e.stopPropagation();
      if (S.expanded.has(fo.id)) S.expanded.delete(fo.id); else S.expanded.add(fo.id);
      renderSidebar();
    };
    const n = document.createElement('span');
    n.className = 'tn';
    n.textContent = fo.n;
    const c = document.createElement('span');
    c.className = 'tc';
    c.textContent = num(fo.count);
    r.append(tg, n, c);
    if (i === 0) {
      const col = document.createElement('button');
      col.className = 'collapse';
      col.textContent = '‹';
      col.title = '';
      col.onclick = (e) => { e.stopPropagation(); setSide(false); };
      r.appendChild(col);
    }
    r.onclick = () => openFolder(fo.id);
    sb.appendChild(r);
  });
  sb.querySelector('.tr.on')?.scrollIntoView({ block: 'nearest' });
}

function setSide(open) {
  document.body.classList.toggle('sidecol', !open);
  localStorage.setItem('ba_side', open ? '1' : '0');
}
setSide(localStorage.getItem('ba_side') !== '0');
$('#sideopen').onclick = () => setSide(true);

// ---- Zeitleiste rechts
const scrub = $('#scrubber');
function renderScrubber() {
  scrub.querySelectorAll('.ym').forEach((n) => n.remove());
  const on = S.tab !== 'ordner' && grid.headers.length > 0;
  document.body.classList.toggle('scrub', on);
  S.scrubOn = on;
  if (!on) return;
  requestAnimationFrame(() => {
    scrubH = scrub.clientHeight;
    const PADS = scrubPad();
    const H = scrubH - 2 * PADS;
    const max = Math.max(1, grid.total - scroller.clientHeight);
    let lastY = -99, lastYear = null;
    for (const h of grid.headers) {
      const y = +h.key.slice(0, 4);
      if (y === lastYear) continue;
      lastYear = y;
      const py = PADS + Math.min(1, h.y / max) * H;
      if (py - lastY < (S.mobile ? 24 : 18)) continue;
      lastY = py;
      const m = document.createElement('div');
      m.className = 'ym';
      m.style.top = py + 'px';
      m.textContent = y;
      scrub.appendChild(m);
    }
    updateScrubPos();
  });
}

let scrubH = 0;
// Auf dem Handy braucht der Griff oben und unten Platz, damit er nicht abgeschnitten wird
const scrubPad = () => (S.mobile ? 32 : 10);
function updateScrubPos() {
  if (!S.scrubOn) return;
  const max = Math.max(1, grid.total - grid.vh);
  const P = scrubPad();
  const H = scrubH - 2 * P;
  $('#scrubpos').style.transform = `translateY(${P + Math.min(1, (grid.st ?? 0) / max) * H}px)`;
}

{
  let drag = false, grab = 0, lastLabel = '', lastYear = null, hideT = 0;
  const bubble = $('#bubble');
  const handle = $('#scrubpos');
  const move = (e) => {
    const r = scrub.getBoundingClientRect();
    const P = scrubPad();
    const H = r.height - 2 * P;
    const frac = Math.min(1, Math.max(0, (e.clientY - r.top - grab - P) / H));
    scroller.scrollTop = frac * (grid.total - grid.vh);
    grid.fast = true; // während des Ziehens keine Bilder anfordern
    grid.render();
    updateScrubPos();
    const k = grid.currentKey();
    const m = S.months.find((x) => x.key === k) || grid.sections.find((x) => x.key === k);
    const label = m?.label || '';
    if (label !== lastLabel) {
      lastLabel = label;
      bubble.textContent = label;
      const y = k ? k.slice(0, 4) : null;
      if (S.mobile && lastYear && y !== lastYear) navigator.vibrate?.(6);
      lastYear = y;
    }
    bubble.style.transform = `translateY(${P + frac * H}px) translateY(-50%)`;
  };
  scrub.addEventListener('pointerdown', (e) => {
    // Auf dem Handy nur am Griff ziehen, damit Tippen auf Bilder am Rand nicht springt
    if (S.mobile && !e.target.closest('#scrubpos')) return;
    e.preventDefault();
    drag = true;
    lastYear = null;
    e.target.setPointerCapture(e.pointerId);
    const hr = handle.getBoundingClientRect();
    grab = S.mobile ? e.clientY - (hr.top + hr.height / 2) : 0;
    scrub.classList.add('drag');
    move(e);
  });
  scrub.addEventListener('pointermove', (e) => drag && move(e));
  const end = () => {
    if (!drag) return;
    drag = false;
    scrub.classList.remove('drag');
    grid.fast = false;
    grid.render();
    showHandle();
  };
  scrub.addEventListener('pointerup', end);
  scrub.addEventListener('pointercancel', end);
  scrub.addEventListener('lostpointercapture', end);
  scrub.addEventListener('wheel', (e) => { scroller.scrollTop += e.deltaY; e.preventDefault(); }, { passive: false });

  // Griff erscheint beim Scrollen und verschwindet nach kurzer Ruhe
  var showHandle = () => {
    if (!S.mobile) return;
    document.body.classList.add('scrolling');
    clearTimeout(hideT);
    hideT = setTimeout(() => { if (!drag) document.body.classList.remove('scrolling'); }, 1800);
  };
  scroller.addEventListener('scroll', showHandle, { passive: true });
  new ResizeObserver(() => renderScrubber()).observe(scrub);
}

// ---------------------------------------------------------------- Suche
const searchEl = $('#search');
const searchInput = $('#q');
const sgrid = new Grid($('#sres'), {
  thumbUrl,
  rowH: () => (S.mobile ? 100 : 170),
  pad: () => (S.mobile ? 3 : 16),
  gap: () => (S.mobile ? 2 : 4),
  folderMin: () => (S.mobile ? 120 : 135),
  isFav: (id) => S.favs.has(id),
  onFav: toggleFav,
  onOpen: (list, i) => viewer.open(list, i),
  onFolder: (fo) => { closeSearchNow(); openFolder(fo.id, !!history.state?.s); },
  onError: thumbError,
});

function openSearch() {
  if (!history.state?.s) history.pushState({ ...(history.state || {}), s: 1 }, '', location.href);
  searchEl.hidden = false;
  searchInput.select();
  searchInput.focus();
  doSearch();
}
function closeSearchNow() { searchEl.hidden = true; searchInput.blur(); }
function closeSearch() {
  if (searchEl.hidden) return;
  if (history.state?.s) history.back(); else closeSearchNow();
}

let sT = 0;
searchInput.addEventListener('input', () => { clearTimeout(sT); sT = setTimeout(doSearch, S.mobile ? 220 : 120); });
searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.stopPropagation(); closeSearch(); }
  if (e.key === 'Enter' && sgrid.items.length) viewer.open(sgrid.items, 0);
});
searchEl.addEventListener('click', (e) => { if (e.target === searchEl) closeSearch(); });

function doSearch() {
  const toks = norm(searchInput.value.trim()).split(/\s+/).filter(Boolean);
  if (!toks.length) { sgrid.setData([]); $('#sres').scrollTop = 0; return; }
  const fo = [];
  for (const f of S.folders.values()) {
    if (f.id === S.rootId) continue;
    const s = f._s ??= norm(f.n);
    if (toks.every((t) => s.includes(t))) fo.push(f);
  }
  fo.sort((a, b) => b.count - a.count);
  const im = [];
  for (const f of S.byDate) {
    const s = f._s ??= norm(f.n);
    if (toks.every((t) => s.includes(t))) im.push(f);
  }
  const secs = [];
  if (fo.length) {
    secs.push({
      key: 'sf',
      folderLabel: `Ordner · ${num(fo.length)}`,
      folders: fo.slice(0, 120).map((f) => ({ ...f, count: null, sub: `${folderPath(f.p)} · ${num(f.count)}` })),
    });
  }
  if (im.length) secs.push({ key: 'si', label: 'Bilder', sub: num(im.length), items: im });
  sgrid.setData(secs);
  $('#sres').scrollTop = 0;
  $('#snone').hidden = !!secs.length;
}

// ---------------------------------------------------------------- Favoriten
function loadLocalFavs() {
  try {
    const d = JSON.parse(localStorage.getItem('ba_favs') || 'null');
    if (d) { S.favs = new Set(d.ids); S.favAt = d.at || 0; }
  } catch {}
}
function saveLocalFavs() {
  localStorage.setItem('ba_favs', JSON.stringify({ at: S.favAt, ids: [...S.favs] }));
}

let favT = 0;
function toggleFav(it) {
  if (!it) return;
  if (S.favs.has(it.id)) S.favs.delete(it.id); else S.favs.add(it.id);
  S.favAt = Date.now();
  saveLocalFavs();
  grid.refreshFavs();
  sgrid.refreshFavs();
  if (S.tab === 'favoriten' && !viewer.isOpen) render(true);
  clearTimeout(favT);
  favT = setTimeout(pushFavs, 1500);
}

async function pushFavs() {
  if (DEMO) return;
  if (!auth.getToken()) { showLoginHint(); return; }
  try { await drive.saveFavs({ at: S.favAt, ids: [...S.favs] }); }
  catch (e) { console.warn(e); }
}

async function syncFavs() {
  if (DEMO) return;
  try {
    const remote = await drive.loadFavs();
    if (remote && (remote.at || 0) > S.favAt) {
      S.favs = new Set(remote.ids || []);
      S.favAt = remote.at;
      saveLocalFavs();
      grid.refreshFavs();
      if (S.tab === 'favoriten') render(true);
    } else if (S.favAt && (!remote || remote.at < S.favAt)) {
      await pushFavs();
    }
  } catch (e) { console.warn('Favoriten', e); }
}

// ---------------------------------------------------------------- Fehlerhafte Vorschaulinks
const thumbQ = [];
let thumbActive = 0, errBurst = 0;
function thumbError(it, retry) {
  if (DEMO || it._retried) return;
  it._retried = true;
  errBurst++;
  if (errBurst > 25 && !S.indexing) {
    if (auth.getToken()) reindex(true); else pendingReindex = true;
  }
  thumbQ.push([it, retry]);
  pumpThumbs();
}
function pumpThumbs() {
  while (thumbActive < 4 && thumbQ.length && auth.getToken()) {
    const [it, retry] = thumbQ.shift();
    thumbActive++;
    drive.freshThumb(it.id)
      .then((th) => { if (th) { it.th = th; markDirty(); retry(); } })
      .catch(() => {})
      .finally(() => { thumbActive--; pumpThumbs(); });
  }
  if (thumbQ.length && !auth.getToken()) showLoginHint();
}

async function bigError(it, cb) {
  if (DEMO) return;
  try {
    if (!it._bigRetry) {
      it._bigRetry = true;
      it.th = await drive.freshThumb(it.id);
      markDirty();
      cb(null);
    } else {
      const b = await drive.download(it.id);
      cb(URL.createObjectURL(b));
    }
  } catch (e) {
    if (e instanceof drive.AuthError) showLoginHint();
  }
}

async function download(it) {
  if (DEMO) { toast('Im Testmodus nicht verfügbar'); return; }
  if (!auth.getToken()) { showLoginHint(); return; }
  try {
    toast('Lade Original …');
    const b = await drive.download(it.id);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(b);
    a.download = it.n;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    toast('');
  } catch (e) { toast('Download fehlgeschlagen'); }
}

// ---------------------------------------------------------------- Speichern
let dirtyT = 0;
function markDirty() {
  if (DEMO) return;
  clearTimeout(dirtyT);
  dirtyT = setTimeout(saveIndex, 5000);
}
function saveIndex() {
  if (DEMO || !S.rootId) return;
  const folders = [];
  for (const f of S.folders.values()) if (f.id !== S.rootId) folders.push({ id: f.id, n: f.n, p: f.p });
  const files = S.files.map(({ id, n, p, t, w, h, th }) => ({ id, n, p, t, w, h, th }));
  // als Text speichern: lädt auf alten Handys deutlich schneller als viele Einzelobjekte
  return store.set('index', JSON.stringify({ rootId: S.rootId, rootName: S.rootName, at: S.indexedAt, folders, files })).catch(() => {});
}

// ---------------------------------------------------------------- Einlesen
async function reindex(background) {
  if (S.indexing || DEMO) return;
  S.indexing = true;
  S.indexProgress = { files: 0, folders: 0 };
  document.body.classList.add('busy');
  updateCount();
  const acc = { folders: [], files: [] };
  let lastApply = performance.now();
  try {
    const res = await drive.indexTree(S.rootId, (b) => {
      acc.folders.push(...b.folders);
      acc.files.push(...b.files);
      S.indexProgress = { files: b.totalFiles, folders: b.totalFolders };
      updateCount();
      // Beim ersten Mal schon während des Einlesens anzeigen
      if (!background && performance.now() - lastApply > 1500) {
        lastApply = performance.now();
        apply(acc);
        render(true);
      }
    });
    S.indexedAt = Date.now();
    S.indexing = false;
    errBurst = 0;
    apply(res);
    render(true);
    await saveIndex();
  } catch (e) {
    S.indexing = false;
    if (e instanceof drive.AuthError) { pendingReindex = true; showLoginHint(); }
    else toast('Einlesen fehlgeschlagen: ' + e.message);
    console.error(e);
  } finally {
    document.body.classList.remove('busy');
    updateCount();
  }
}

// ---------------------------------------------------------------- Ordner wählen
async function chooseFolder() {
  const el = $('#chooser');
  el.hidden = false;
  const stack = [{ id: 'root', n: 'Meine Ablage' }];
  const list = $('#chlist');
  const show = async () => {
    const cur = stack[stack.length - 1];
    $('#chtitle').textContent = cur.n;
    $('#chback').style.visibility = stack.length > 1 ? '' : 'hidden';
    list.innerHTML = '<div class="chl">…</div>';
    try {
      const fs = await drive.listSubfolders(cur.id);
      list.innerHTML = '';
      for (const f of fs) {
        const r = document.createElement('div');
        r.className = 'chr';
        r.textContent = f.name;
        r.onclick = () => { stack.push({ id: f.id, n: f.name }); show(); };
        list.appendChild(r);
      }
      if (!fs.length) list.innerHTML = '<div class="chl">Keine Unterordner</div>';
    } catch (e) {
      list.innerHTML = `<div class="chl">${e.message}</div>`;
    }
  };
  $('#chback').onclick = () => { if (stack.length > 1) { stack.pop(); show(); } };
  $('#chclose').onclick = () => { if (S.rootId) el.hidden = true; };
  $('#chclose').style.visibility = S.rootId ? '' : 'hidden';
  const use = async (id, n) => {
    el.hidden = true;
    S.rootId = id;
    S.rootName = n;
    localStorage.setItem('ba_root', id);
    localStorage.setItem('ba_rootName', n);
    await store.set('index', null);
    apply({ folders: [], files: [] });
    S.expanded.clear();
    go('#/zeit');
    reindex(false);
  };
  $('#chuse').onclick = () => { const c = stack[stack.length - 1]; use(c.id, c.n); };
  $('#chlink').onchange = async (e) => {
    const v = e.target.value.trim();
    const id = (/folders\/([\w-]+)/.exec(v) || /[?&]id=([\w-]+)/.exec(v) || [, v])[1];
    try {
      const f = await drive.getFolder(id);
      e.target.value = '';
      use(f.id, f.name);
    } catch { e.target.value = ''; e.target.placeholder = 'Ordner nicht gefunden'; }
  };
  show();
}

// ---------------------------------------------------------------- Anmeldung
function showLoginHint() {
  document.body.classList.add('needlogin');
}

let loggingIn = false;
async function doLogin() {
  if (loggingIn) return;
  loggingIn = true;
  try {
    await auth.signIn();
    $('#loginerr').textContent = '';
    document.body.classList.remove('needlogin');
    $('#login').hidden = true;
    if (!started) startApp(); else onToken();
  } catch (e) {
    $('#loginerr').textContent = e.message === 'access_denied' ? 'Zugriff nicht erlaubt' : e.message;
  } finally {
    loggingIn = false;
  }
}

let started = false;
let pendingReindex = false;

// Startet sofort aus dem Zwischenspeicher – auch ohne gültige Anmeldung
async function startApp() {
  if (!S.rootId) {
    if (auth.getToken()) { started = true; chooseFolder(); } else $('#login').hidden = false;
    return;
  }
  let cached = await store.get('index').catch(() => null);
  if (typeof cached === 'string') { try { cached = JSON.parse(cached); } catch { cached = null; } }
  const hasCache = cached && cached.rootId === S.rootId && cached.files?.length;
  if (!hasCache && !auth.getToken()) { $('#login').hidden = false; return; }
  started = true;
  if (hasCache) {
    S.indexedAt = cached.at || 0;
    apply(cached);
    route();
    if (Date.now() - S.indexedAt > REINDEX_AFTER_H * 3600_000) pendingReindex = true;
  } else {
    apply({ folders: [], files: [] });
    route();
    pendingReindex = true;
  }
  if (auth.getToken()) onToken();
  else if (pendingReindex) showLoginHint();
}

// Wird nach jeder (auch stillen) Anmeldung aufgerufen
function onToken() {
  pumpThumbs();
  if (!localStorage.getItem('ba_email')) drive.whoami().then(auth.setHint).catch(() => {});
  if (pendingReindex) {
    pendingReindex = false;
    reindex(S.files.length > 0);
  }
  syncFavs();
}

// Abgelaufene Anmeldung still beim nächsten Tippen erneuern (Google erlaubt das
// Anmeldefenster nur nach einer Berührung). Ist man bei Google angemeldet, schließt
// es sich von selbst wieder.
let lastSilent = 0;
document.addEventListener('click', () => {
  if (DEMO || !started || !document.body.classList.contains('needlogin')) return;
  if (Date.now() - lastSilent < 20_000) return;
  lastSilent = Date.now();
  doLogin();
}, true);

async function logout() {
  auth.signOut();
  await store.clearAll();
  ['ba_root', 'ba_rootName', 'ba_favs', 'ba_side', 'ba_sort'].forEach((k) => localStorage.removeItem(k));
  location.hash = '';
  location.reload();
}

// ---------------------------------------------------------------- Kleinkram
let toastT = 0;
function toast(t) {
  const el = $('#toast');
  el.textContent = t;
  el.classList.toggle('on', !!t);
  clearTimeout(toastT);
  if (t) toastT = setTimeout(() => el.classList.remove('on'), 4000);
}

function setRowH(d) {
  S.rowH = Math.min(420, Math.max(70, S.rowH + d));
  localStorage.setItem(rowKey(), S.rowH);
  grid.relayout();
  renderScrubber();
}

// ---------------------------------------------------------------- Tastatur
document.addEventListener('keydown', (e) => {
  if (!$('#login').hidden || !$('#chooser').hidden) return;
  if (viewer.isOpen) { if (viewer.key(e)) e.preventDefault(); return; }
  if (!searchEl.hidden) { if (e.key === 'Escape') closeSearch(); return; }
  if (e.target.matches('input,textarea')) return;

  const tabs = ['zeit', 'ordner', 'favoriten'];
  if ((e.ctrlKey || e.metaKey) && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    const i = tabs.indexOf(S.tab) + (e.key === 'ArrowRight' ? 1 : -1);
    if (tabs[i]) openTab(tabs[i]);
    e.preventDefault();
    return;
  }
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    const d = e.key === 'ArrowRight' ? 1 : -1;
    if (S.tab === 'zeit') {
      const k = grid.currentKey();
      const y = k ? +k.slice(0, 4) : S.years[0];
      const i = S.years.indexOf(y) + d;
      if (S.years[i] != null) jumpYear(S.years[i]);
    } else if (S.tab === 'ordner') setSort(S.sort === 'datum' ? 'name' : 'datum');
    e.preventDefault();
    return;
  }
  if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && S.tab === 'ordner' && !document.body.classList.contains('sidecol')) {
    const rows = [...document.querySelectorAll('#sidebar .tr')];
    const i = rows.findIndex((r) => r.classList.contains('on')) + (e.key === 'ArrowDown' ? 1 : -1);
    if (rows[i]) openFolder(rows[i].dataset.id, true);
    e.preventDefault();
    return;
  }
  if (e.key === 'Escape') {
    if (S.tab === 'ordner') {
      folderUp();
    } else history.back();
    return;
  }
  if (e.key === 'f') { e.preventDefault(); openSearch(); return; }
  if (e.key === 'h') { document.body.classList.toggle('nohead'); return; }
  if (e.key === '+') setRowH(30);
  if (e.key === '-') setRowH(-30);
});

// ---------------------------------------------------------------- Knöpfe
document.querySelectorAll('#tabs a').forEach((a) => {
  a.onclick = (e) => {
    e.preventDefault();
    const t = a.dataset.tab;
    openTab(t);
  };
});
$('#bsearch').onclick = openSearch;
$('#brefresh').onclick = () => {
  if (auth.getToken() || DEMO) reindex(S.files.length > 0);
  else { pendingReindex = true; showLoginHint(); }
};
$('#bfolder').onclick = () => (DEMO ? toast('Im Testmodus nicht verfügbar') : chooseFolder());
$('#blogout').onclick = () => (DEMO ? toast('Im Testmodus nicht verfügbar') : logout());
$('#blogin').onclick = doLogin;
$('#loginbtn').onclick = doLogin;
$('#sclose').onclick = closeSearch;
$('#up').onclick = () => {
  folderUp();
};
$('#bmenu').onclick = (e) => { e.stopPropagation(); $('#menu').hidden = !$('#menu').hidden; };
document.addEventListener('click', () => { $('#menu').hidden = true; });
$('#menu').onclick = (e) => {
  const a = e.target.closest('[data-act]')?.dataset.act;
  $('#menu').hidden = true;
  if (a === 'refresh') $('#brefresh').click();
  if (a === 'folder') $('#bfolder').click();
  if (a === 'logout') $('#blogout').click();
};
// Zwei Finger auseinander/zusammen im Raster: Bilder größer/kleiner
{
  let d0 = 0, h0 = 0;
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  scroller.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) { d0 = dist(e.touches); h0 = S.rowH; }
  }, { passive: true });
  scroller.addEventListener('touchmove', (e) => {
    if (e.touches.length !== 2 || !d0) return;
    e.preventDefault();
    const h = Math.round(Math.min(320, Math.max(70, h0 * dist(e.touches) / d0)) / 10) * 10;
    if (h !== S.rowH) {
      S.rowH = h;
      clearTimeout(pinchT);
      pinchT = setTimeout(() => { localStorage.setItem(rowKey(), S.rowH); grid.relayout(); renderScrubber(); }, 60);
    }
  }, { passive: false });
  scroller.addEventListener('touchend', () => { d0 = 0; }, { passive: true });
}
var pinchT = 0;
// Großansicht im Verlauf: Zurück schließt sie
const closeViewerNow = viewer.close.bind(viewer);
const openViewer = viewer.open.bind(viewer);
viewer.open = (list, i) => {
  history.pushState({ ...(history.state || {}), v: 1 }, '', location.href);
  openViewer(list, i);
};
viewer.close = () => {
  if (!viewer.isOpen) return;
  if (history.state?.v) history.back(); else closeViewerNow();
};
window.addEventListener('popstate', () => {
  const st = history.state || {};
  if (viewer.isOpen && !st.v) closeViewerNow();
  if (!searchEl.hidden && !st.s) closeSearchNow();
});

window.addEventListener('hashchange', () => {
  route();
  if (S.tab === 'ordner') S.lastFolder = S.folderId;
});

// ---------------------------------------------------------------- Start
async function boot() {
  loadLocalFavs();
  if (DEMO) {
    const d = demoIndex();
    S.rootId = d.rootId;
    S.rootName = d.rootName;
    apply(d);
    S.favs = new Set(S.byDate.filter((_, i) => i % 97 === 0).map((f) => f.id));
    route();
    return;
  }
  try {
    await auth.initAuth();
  } catch (e) {
    $('#loginerr').textContent = e.message;
  }
  startApp();
}

if ('serviceWorker' in navigator && !DEMO && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

boot();
