import { DEMO, REINDEX_AFTER_H, WORKER } from './config.js';
import * as store from './store.js';
import * as auth from './auth.js';
import * as drive from './drive.js';
import { Grid } from './grid.js';
import { Viewer } from './viewer.js';
import { demoIndex, demoThumb } from './demo.js';
import { parseDate } from './datesearch.js';
import { folderDate, pickTime } from './dates.js';
import * as family from './family.js';

const $ = (s, r = document) => r.querySelector(s);
const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const num = (n) => n.toLocaleString('de-DE');
const pics = (n) => (n === 1 ? '1 Bild' : `${num(n)} Bilder`);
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
  favLists: [], // nur für Moritz: Favoriten der Familie [{ name, ids: Set }]
  favView: 'me',
  tab: 'zeit',
  folderId: '',
  sort: localStorage.getItem('ba_sort') || 'datum',
  // Zeitleiste: Älteste zuerst (Standard) oder Neueste zuerst
  asc: localStorage.getItem('ba_order') !== 'neu',
  mobile: matchMedia('(max-width: 760px)').matches,
  expanded: new Set(),
  indexing: false,
  indexedAt: 0,
  scroll: {},
  proxy: localStorage.getItem('ba_proxy') === '1',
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
  // ohne Google-Anmeldung im Browser laden manche Handys Googles Vorschaubilder nicht – dann über den Schlüssel-Dienst
  if (S.proxy && auth.devInfo().media) return `${WORKER}/t/${auth.devInfo().media}/${it.id}/${size}`;
  if (!it.th) return '';
  return it.th.replace(/=s\d+(-[\w-]*)?$/, '') + '=s' + size;
}

// ---------------------------------------------------------------- Daten aufbereiten
function apply(data) {
  const F = new Map();
  F.set(S.rootId, { id: S.rootId, n: S.rootName || 'Ordner', p: null, kids: [], own: [], count: 0, cover: null });
  for (const f of data.folders) F.set(f.id, { id: f.id, n: f.n, p: f.p, kids: [], own: [], count: 0, cover: null });
  for (const f of F.values()) if (f.p && F.has(f.p) && f.id !== S.rootId) F.get(f.p).kids.push(f);

  // Nur Ordner, die wirklich unter dem Hauptordner hängen
  const order = [];
  const stack = [F.get(S.rootId)];
  while (stack.length) {
    const f = stack.pop();
    order.push(f);
    // Jahr/Monat laut Ordnerpfad (tiefster Ordner mit Jahreszahl gewinnt)
    const own = folderDate(f.n);
    const par = f.p ? F.get(f.p) : null;
    if (own.y != null) { f.fy = own.y; f.fm = own.m; }
    else { f.fy = par?.fy ?? null; f.fm = own.m ?? par?.fm ?? null; }
    f.kids.sort((a, b) => a.n.localeCompare(b.n, 'de', { numeric: true }));
    for (const k of f.kids) stack.push(k);
  }
  if (order.length !== F.size) {
    const reach = new Set(order.map((f) => f.id));
    for (const id of [...F.keys()]) if (!reach.has(id)) F.delete(id);
  }
  const files = data.files.filter((f) => F.has(f.p));
  for (const f of files) {
    const fo = F.get(f.p);
    if (f.te === undefined) { f.te = f.t; f.tc = 0; } // älterer Zwischenspeicher
    f.t = pickTime(f.te, f.tc, fo.fy, fo.fm);
    fo.own.push(f);
  }

  // Anzahl (mit Unterordnern) und Titelbild je Ordner, von unten nach oben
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
  S.otd = null;
  for (const f of S.byDate) {
    const d = new Date(f.t);
    f.Y = d.getFullYear(); f.M = d.getMonth(); f.D = d.getDate();
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    if (!cur || cur.key !== key) {
      cur = { key, y: d.getFullYear(), label: `${MONTHS[d.getMonth()]} ${d.getFullYear()}`, items: [] };
      S.months.push(cur);
    }
    cur.items.push(f);
  }
  for (const m of S.months) m.sub = pics(m.items.length);
  S.years = [...new Set(S.months.map((m) => m.y))];
}

// ---- Anlass zu einem Bild: „12-Weihnachten“ → „Weihnachten 2010“
// Ordner ohne eigenen Anlass („Fotos 2010“, „DCIM“, „Handy“) werden übersprungen, dann zählt der Ordner darüber.
const GENERIC = /^(fotos?|bilder?|photos?|pictures?|pics|images?|img|dcim|camera( roll)?|eigene bilder|kamera|handy|smartphone|iphone|whatsapp( images?)?|screenshots?|neuer ordner|new folder|ordner|sonstiges?|diverses|div|misc|allgemein|unsortiert|bearbeitet|ausgewählt|auswahl|original(e)?|raw|jpe?g|export|panorama|videos?|filme?|\d{3}[a-z_]*|\d+)$/i;
const MONTH_RE = /\b(jan(uar|\.)?|feb(ruar|\.)?|m(ä|ae)rz|apr(il|\.)?|mai|juni?|juli?|aug(ust|\.)?|sep(t(ember|\.)?)?|okt(ober|\.)?|nov(ember|\.)?|dez(ember|\.)?)\b/gi;
function eventName(n) {
  if (GENERIC.test(n.trim())) return '';
  let s = n.replace(/[_]+/g, ' ')
    .replace(/(19|20)\d\d([-_. ]\d{1,2}){0,2}/g, ' ')  // 2010, 2004-07, 2004-07-12
    .replace(/\b\d{1,2}[.]\d{1,2}[.]?/g, ' ')          // 24.12.
    .replace(/^\s*\d{1,3}\s*[-.)]?\s*/, ' ')          // Nummerierung „12-“, „03 “
    .replace(/\s+/g, ' ').replace(/^[\s\-–.,·/]+|[\s\-–.,·/(]+$/g, '').trim();
  if (!s || GENERIC.test(s) || !s.replace(MONTH_RE, '').replace(/[\s\-–.,]/g, '')) return '';
  return s;
}
function viewTitle(it) {
  const y = it.t ? new Date(it.t).getFullYear() : null;
  let f = S.folders.get(it.p), ev = '';
  while (f && f.id !== S.rootId && !ev) {
    f._ev ??= eventName(f.n);
    ev = f._ev;
    f = f.p ? S.folders.get(f.p) : null;
  }
  if (ev) return y && !ev.includes(String(y)) ? `${ev} ${y}` : ev;
  return it.t ? `${MONTHS[new Date(it.t).getMonth()]} ${y}` : it.n;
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
  pad: () => (S.mobile ? 0 : 16),
  gap: () => (S.mobile ? 3 : 4),
  folderPad: () => (S.mobile ? 20 : 16),
  folderMin: () => (S.mobile ? 140 : 190),
  isFav: (id) => S.favs.has(id),
  onFav: toggleFav,
  onOpen: (list, i) => viewer.open(list, i),
  onFolder: (fo) => openFolder(fo.id),
  onStrip: (c) => viewer.open(c.items, 0, true),
  stripH: () => (S.mobile ? 186 : 220),
  onError: thumbError,
  onArFix: () => markDirty(),
  onScroll: () => { updateSubActive(); updateScrubPos(); },
  selectable: true,
  onSelect: selChanged,
});

const WEB_VIDEO = /\.(mp4|m4v|webm|mov|mkv)$/i;
const driveOnly = new Set(); // Videos, die nur der Drive-Player schafft
const viewer = new Viewer($('#viewer'), {
  thumbUrl,
  isFav: (id) => S.favs.has(id),
  onFav: toggleFav,
  folderPath: (it) => folderPath(it.p),
  title: viewTitle,
  onFolder: (it) => openFolder(it.p),
  download,
  share,
  videoUrl: (it) => {
    if (DEMO) { toast('Im Testmodus nicht verfügbar'); return null; }
    // freigeschaltete Geräte spielen Videos direkt ab (braucht kein Google-Konto im Browser).
    // Alte Formate (AVI, MTS, WMV …) kann kein Browser selbst abspielen – auf Moritz' Geräten
    // übernimmt dann der Drive-Player, der sie umwandelt.
    const m = auth.devInfo().media;
    const web = WEB_VIDEO.test(it.n) && !driveOnly.has(it.id);
    if (auth.isDevice() && m && (web || auth.isFamily())) return { src: `${WORKER}/v/${m}/${it.id}`, native: true };
    return { src: `https://drive.google.com/file/d/${it.id}/preview` };
  },
  onBigError: bigError,
  onVideoError: (it) => {
    if (!auth.isFamily() && !driveOnly.has(it.id)) { driveOnly.add(it.id); viewer.playVideo(); return; }
    const ext = (it.n.split('.').pop() || '').toUpperCase();
    toast(`Dieses Videoformat (${ext}) kann das Handy nicht abspielen`);
  },
});

// Anmeldung hat sich geändert (neuer Schlüssel, anderer Ordner, Gerät gesperrt)
let wasDevice = auth.isDevice();
auth.onChange(() => {
  applyMode();
  if (wasDevice && !auth.isDevice()) {
    // Gerät wurde entfernt: nichts bleibt zurück, es erscheint wieder der Freischalt-Code
    wasDevice = false;
    started = false;
    store.set('index', null).catch(() => {});
    S.rootId = '';
    ['ba_root', 'ba_rootName', 'ba_favs', 'ba_proxy'].forEach((k) => localStorage.removeItem(k));
    apply({ folders: [], files: [] });
    render(true);
    showPair();
    return;
  }
  wasDevice = auth.isDevice();
  if (started && auth.isDevice()) checkRoot();
});

// ---- Verlauf: Zurück-Geste/-Taste
// Der Verlauf ist immer so gestapelt: [Startseite] → [Reiter] → [Unterordner …] → [Bild/Suche/Auswahl].
// Zurück führt damit immer eine Ebene höher: Bild zu, Ordner hoch, aus jedem Reiter erst zur
// Startseite – erst von dort schließt Zurück die App.
function stackOf(tab, fid) {
  if (tab === 'favoriten') return ['#/favoriten'];
  if (tab !== 'ordner') return [];
  const chain = [];
  for (let f = S.folders.get(fid || S.rootId); f; f = f.p ? S.folders.get(f.p) : null) chain.unshift(f.id);
  return chain.length ? chain.map((id) => `#/ordner/${id}`) : ['#/ordner'];
}
let navBusy = false;
function overlays() {
  const st = history.state || {};
  return (st.v ? 1 : 0) + (st.s ? 1 : 0) + (st.sel ? 1 : 0);
}
async function navTo(tab, fid) {
  if (navBusy) return;
  const cur = stackOf(S.tab, S.folderId), want = stackOf(tab, fid);
  let k = 0;
  while (k < cur.length && k < want.length && cur[k] === want[k]) k++;
  const pop = cur.length - k + overlays();
  navBusy = true;
  if (pop) {
    const done = new Promise((r) => addEventListener('popstate', r, { once: true }));
    history.go(-pop);
    await done;
  }
  for (let i = k; i < want.length; i++) history.pushState({ d: i + 1 }, '', want[i]);
  route();
  setTimeout(() => { navBusy = false; }, 0);
}
// Beim Start (auch nach Neuladen mitten in einem Ordner) den Stapel neu aufbauen
let histReady = false;
function initHistory() {
  if (histReady) return;
  histReady = true;
  const h = location.hash.replace(/^#\/?/, '').split('/');
  const tab = h[0] === 'ordner' || h[0] === 'favoriten' ? h[0] : 'zeit';
  history.replaceState({ d: 0 }, '', '#/zeit');
  stackOf(tab, h[1]).forEach((u, i) => history.pushState({ d: i + 1 }, '', u));
}

function openFolder(id) {
  if (!S.folders.has(id)) return;
  navTo('ordner', id);
}

function folderUp() {
  if (S.tab === 'ordner') history.back();
}

function openTab(t) {
  if (t === 'ordner') navTo('ordner', S.lastFolder || S.rootId);
  else navTo(t);
}

function go(hash) {
  navTo(hash.replace(/^#\/?/, '').split('/')[0] || 'zeit');
}

function route() {
  const h = location.hash.replace(/^#\/?/, '').split('/');
  const prevKey = S.tab + ':' + S.folderId;
  S.scroll[prevKey] = scroller.scrollTop;
  if (h[0] === 'ordner') {
    S.tab = 'ordner';
    S.folderId = S.folders.has(h[1]) ? h[1] : S.rootId;
  } else if (h[0] === 'favoriten') {
    if (S.tab !== 'favoriten') loadFamilyFavs();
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

// Große Überschrift oben (Handy): Name des Bereichs, in Unterordnern der Ordnername mit Zurück-Pfeil
const TITLES = { zeit: 'Fotos', ordner: 'Ordner', favoriten: 'Favoriten' };
function renderTitle() {
  const cur = S.folders.get(S.folderId);
  const deep = S.tab === 'ordner' && !!cur?.p && S.folders.has(cur.p);
  const t = $('#title');
  t.classList.toggle('back', deep);
  t.querySelector('span').textContent = deep ? cur.n : TITLES[S.tab];
}
$('#title').onclick = () => { if ($('#title').classList.contains('back')) folderUp(); };

function render(keepScroll = false) {
  renderWelcome();
  document.querySelectorAll('#tabs a').forEach((a) => a.classList.toggle('on', a.dataset.tab === S.tab));
  document.body.dataset.tab = S.tab;
  renderTitle();
  const bo = $('#border');
  bo.classList.toggle('asc', S.asc);
  bo.dataset.tip = S.asc ? 'Neueste zuerst' : 'Älteste zuerst';
  bo.setAttribute('aria-label', bo.dataset.tip);
  renderSub();
  renderSidebar();
  if (!keepScroll) grid.clearSel();
  grid.setData(sections(), keepScroll);
  updateCount();
  renderScrubber();
  $('#empty').hidden = !!(grid.items.length || grid.folders.length) || S.indexing;
}

// ---- An diesem Tag: Bilder vom heutigen Datum aus früheren Jahren
const SHORT = ['Jan.', 'Feb.', 'März', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sep.', 'Okt.', 'Nov.', 'Dez.'];
function onThisDay() {
  const now = new Date();
  const dayKey = now.toDateString();
  if (S.otd && S.otd.day === dayKey) return S.otd.sec;
  const Y = now.getFullYear(), M = now.getMonth(), D = now.getDate();
  const collect = (near) => {
    const by = new Map();
    for (const f of S.byDate) {
      if (f.Y >= Y) continue;
      let hit;
      if (!near) hit = f.M === M && f.D === D;
      else {
        // Nachbartage (±3) im selben Jahr
        const diff = Math.round((Date.UTC(Y, f.M, f.D) - Date.UTC(Y, M, D)) / 86400000);
        hit = Math.abs(diff) <= 3;
      }
      if (hit) { let a = by.get(f.Y); if (!a) by.set(f.Y, (a = [])); a.push(f); }
    }
    return by;
  };
  let near = false;
  let by = collect(false);
  if (!by.size) { by = collect(true); near = true; }
  const cards = [...by.entries()].sort((a, b) => b[0] - a[0]).map(([y, items]) => {
    items.sort((a, b) => a.t - b.t);
    const ago = Y - y;
    return {
      title: ago === 1 ? 'Vor 1 Jahr' : `Vor ${ago} Jahren`,
      sub: `${near ? '' : D + '. '}${SHORT[M]} ${y} · ${num(items.length)}`,
      cover: items.find((x) => !x.v) || items[0],
      items,
    };
  });
  const sec = cards.length ? { key: 'otd', label: near ? 'Diese Woche' : 'An diesem Tag', strip: cards } : null;
  S.otd = { day: dayKey, sec };
  return sec;
}

// ---- Begrüßung nach dem Auspacken: zuerst nur ein paar Weihnachtsbilder je Jahr,
// der Knopf darunter führt zu allen Bildern (danach kommt die Begrüßung nie wieder)
const WELCOME_YEARS = DEMO ? [2009, 2016] : [2001, 2008];
const WELCOME_PER_YEAR = 6;
// Ordner (samt Unterordnern), die hier nie auftauchen sollen: „Moni60“ von 2002 und „Advent Weihnachtsbaum“ von 2004
const WELCOME_SKIP = [{ re: /moni[\s_.-]*60/i }, { re: /advent.*weihnachtsb(au|äu)m/i, y: 2004 }];
function welcomeSkips(id, y) {
  const path = folderPath(id).normalize('NFC');
  return WELCOME_SKIP.some((r) => (!r.y || r.y === y) && r.re.test(path));
}
let welcomeOn = DEMO ? new URLSearchParams(location.search).has('willkommen') : localStorage.getItem('ba_welcome') === '1';
function setWelcome(on) {
  welcomeOn = on;
  if (!DEMO) { if (on) localStorage.setItem('ba_welcome', '1'); else localStorage.removeItem('ba_welcome'); }
  document.body.classList.toggle('welcome', on);
}
function welcomeSections() {
  if (S.welcomeFor === S.files) return S.welcomeSec;
  const [from, to] = WELCOME_YEARS;
  const by = new Map();
  const add = (y, it) => { let a = by.get(y); if (!a) by.set(y, (a = [])); a.push(it); };
  // Ordner, die „Weihnachten“ heißen (Jahr laut Ordnerpfad) …
  for (const f of S.folders.values()) {
    if (!/weihnacht/i.test(f.n) || !(f.fy >= from && f.fy <= to) || welcomeSkips(f.id, f.fy)) continue;
    for (const it of f.own) if (!it.v) add(f.fy, it);
  }
  // … und für Jahre ohne so einen Ordner die Bilder vom 24.–26. Dezember
  const named = new Set(by.keys());
  for (const it of S.byDate) {
    if (!it.v && it.M === 11 && it.D >= 24 && it.D <= 26 && it.Y >= from && it.Y <= to && !named.has(it.Y) && !welcomeSkips(it.p, it.Y)) add(it.Y, it);
  }
  const sec = [...by.entries()].sort((a, b) => a[0] - b[0]).map(([y, all]) => {
    all.sort((a, b) => a.t - b.t);
    // gleichmäßig über den Tag verteilt statt die ersten paar
    const n = Math.min(WELCOME_PER_YEAR, all.length);
    const items = Array.from({ length: n }, (_, i) => all[Math.floor((i + 0.5) * all.length / n)]);
    return { key: 'w' + y, y, label: `Weihnachten ${y}`, sub: '', items };
  });
  S.welcomeFor = S.files;
  S.welcomeSec = sec;
  return sec;
}

// Eigene, ruhige Seite: je Jahr ein großes Bild mit der Jahreszahl, darunter kleinere –
// ohne Kopfzeile und Leisten. Unten „Weiter“ zur normalen App.
let welcomeBuilt = null;
function renderWelcome() {
  const box = $('#welcome');
  if (!welcomeOn) { box.hidden = true; return; }
  const w = welcomeSections();
  if (!w.length) {
    // Verzeichnis ist da, aber ohne passende Bilder: gleich zur normalen Ansicht
    if (S.files.length) setWelcome(false);
    box.hidden = true;
    return;
  }
  box.hidden = false;
  // nur neu aufbauen, wenn sich die Auswahl wirklich geändert hat (sonst springt die Seite nach oben)
  const sig = w.map((sec) => sec.items.map((it) => it.id).join()).join('|');
  if (welcomeBuilt === sig) return;
  const first = welcomeBuilt === null;
  welcomeBuilt = sig;
  const all = w.flatMap((sec) => sec.items);
  const big = S.mobile ? 900 : 1400, small = S.mobile ? 480 : 700;
  let n = 0;
  const pic = (it, size, cls) => `<button class="wp ${cls}" data-i="${n++}"><img alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" src="${thumbUrl(it, size)}"></button>`;
  box.querySelector('.wl').innerHTML = w.map((sec, k) => {
    const [first, ...rest] = sec.items;
    let h = `<div class="wy"><div class="wbig">${pic(first, big, '')}<span>${sec.y}</span></div>`;
    // danach abwechselnd Zweier- und Dreierreihen
    for (let i = 0, two = k % 2 === 0; i < rest.length; two = !two) {
      const c = Math.min(two ? 2 : 3, rest.length - i);
      h += `<div class="wr w${c}">${rest.slice(i, i + c).map((it) => pic(it, small, '')).join('')}</div>`;
      i += c;
    }
    return h + '</div>';
  }).join('');
  box.querySelectorAll('.wp img').forEach((im) => {
    im.onload = () => im.classList.add('ok');
    im.onerror = () => { im.closest('.wp').classList.add('bad'); };
  });
  box.querySelectorAll('.wp').forEach((b) => { b.onclick = () => viewer.open(all, +b.dataset.i); });
  if (first) box.scrollTop = 0;
}

// Monate in der gewählten Reihenfolge (Bilder im Monat ebenso)
function months() {
  if (!S.asc) return S.months;
  if (S.ascFor !== S.months) {
    S.ascFor = S.months;
    S.ascMonths = S.months.slice().reverse().map((m) => ({ ...m, items: m.items.slice().reverse() }));
  }
  return S.ascMonths;
}
const years = () => (S.asc ? S.years.slice().reverse() : S.years);
function setOrder(asc) {
  if (S.asc === asc) return;
  S.asc = asc;
  localStorage.setItem('ba_order', asc ? 'alt' : 'neu');
  S.scroll = {};
  render();
  scroller.scrollTop = 0;
  grid.render();
  updateScrubPos();
  toast(asc ? 'Älteste zuerst' : 'Neueste zuerst');
}

function sections() {
  if (S.tab === 'zeit') {
    const otd = onThisDay();
    return otd ? [otd, ...months()] : months();
  }
  if (S.tab === 'favoriten') {
    const set = S.favLists.find((l) => l.name === S.favView)?.ids || S.favs;
    return months()
      .map((m) => ({ ...m, items: m.items.filter((f) => set.has(f.id)) }))
      .filter((m) => m.items.length)
      .map((m) => ({ ...m, sub: pics(m.items.length) }));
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
    for (const y of years()) {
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
  } else if (S.tab === 'favoriten' && S.favLists.length) {
    if (!S.favLists.some((l) => l.name === S.favView)) S.favView = 'me';
    for (const [k, l] of [['me', 'Meine'], ...S.favLists.map((x) => [x.name, x.name])]) {
      const a = document.createElement('a');
      a.textContent = l;
      a.classList.toggle('on', S.favView === k);
      a.onclick = () => { S.favView = k; render(); scroller.scrollTop = 0; };
      sub.appendChild(a);
    }
  }
  document.body.classList.toggle('favlists', S.favLists.length > 0);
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
  const m = months().find((m) => m.y === y);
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
let sideFor = null;
function renderSidebar() {
  const sb = $('#sidebar');
  if (S.tab !== 'ordner') { sb.innerHTML = ''; return; }
  // Pfad zum aktuellen Ordner aufklappen – nur wenn ein anderer Ordner geöffnet wurde,
  // damit man Zugeklapptes nicht beim nächsten Zeichnen wieder offen hat
  if (S.folderId !== sideFor) {
    sideFor = S.folderId;
    let f = S.folders.get(S.folderId);
    while (f) { S.expanded.add(f.id); f = f.p ? S.folders.get(f.p) : null; }
  }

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
    r.onclick = () => (fo.id === S.folderId && fo.kids.length ? tg.onclick(new Event('click')) : openFolder(fo.id));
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
  pad: () => (S.mobile ? 0 : 16),
  gap: () => (S.mobile ? 3 : 4),
  folderPad: () => (S.mobile ? 20 : 16),
  folderMin: () => (S.mobile ? 120 : 135),
  isFav: (id) => S.favs.has(id),
  onFav: toggleFav,
  onOpen: (list, i) => viewer.open(list, i),
  onFolder: (fo) => openFolder(fo.id),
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

function folderNorm(f) {
  return (f._ps ??= norm(folderPath(f.id)));
}

const fmtDay = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'long', year: 'numeric' });
function doSearch() {
  const raw = searchInput.value.trim();
  const toks = norm(raw).split(/\s+/).filter(Boolean);
  if (!toks.length) { sgrid.setData([]); $('#sres').scrollTop = 0; $('#snone').hidden = true; return; }
  const { test, rest } = parseDate(toks);

  // Bilder: Datum passt und alle übrigen Wörter stehen im Namen oder im Ordnerpfad
  const im = [];
  const hitFolders = new Set();
  for (const f of S.byDate) {
    if (test && !test(f.Y, f.M, f.D)) continue;
    if (rest.length) {
      const s = (f._s ??= norm(f.n));
      const fo = S.folders.get(f.p);
      const ps = fo ? folderNorm(fo) : '';
      if (!rest.every((t) => s.includes(t) || ps.includes(t))) continue;
    }
    im.push(f);
    hitFolders.add(f.p);
  }

  // Ordner: Name passt (bei Datumssuche nur Ordner mit passenden Bildern)
  const fo = [];
  if (rest.length) {
    let withHits = null;
    if (test) {
      withHits = new Set();
      for (const id of hitFolders) for (let f = S.folders.get(id); f && !withHits.has(f.id); f = S.folders.get(f.p)) withHits.add(f.id);
    }
    for (const f of S.folders.values()) {
      if (f.id === S.rootId) continue;
      if (withHits && !withHits.has(f.id)) continue;
      const s = (f._s ??= norm(f.n));
      if (rest.every((t) => s.includes(t))) fo.push(f);
    }
    fo.sort((a, b) => b.count - a.count);
  }

  const secs = [];
  if (fo.length) {
    secs.push({
      key: 'sf',
      folderLabel: `Ordner · ${num(fo.length)}`,
      folders: fo.slice(0, 120).map((f) => ({ ...f, count: null, sub: `${folderPath(f.p)} · ${num(f.count)}` })),
    });
  }
  if (im.length) {
    let label = 'Bilder';
    if (test) {
      const a = im[im.length - 1].t, b = im[0].t;
      label = fmtDay.format(a) === fmtDay.format(b) ? fmtDay.format(a) : `${fmtDay.format(a)} – ${fmtDay.format(b)}`;
    }
    secs.push({ key: 'si', label, sub: num(im.length), items: im });
  }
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
  if (!auth.hasAuth()) { showLoginHint(); return; }
  try { await drive.saveFavs({ at: S.favAt, ids: [...S.favs] }); }
  catch (e) { console.warn(e); }
}

// Nur für Moritz: Favoriten der Familiengeräte (gleicher Name = eine Person)
async function loadFamilyFavs() {
  if (DEMO || !auth.isAdmin()) return;
  try {
    const { lists } = await auth.api('/f/allfavs', {});
    const by = new Map();
    for (const l of lists || []) {
      const n = (l.name || 'Gerät').trim();
      if (!by.has(n)) by.set(n, new Set());
      for (const id of l.ids) by.get(n).add(id);
    }
    S.favLists = [...by].map(([name, ids]) => ({ name, ids }));
    if (S.tab === 'favoriten') render(true); else document.body.classList.toggle('favlists', S.favLists.length > 0);
  } catch (e) { console.warn('Favoriten der Familie', e); }
}

async function syncFavs() {
  loadFamilyFavs();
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
// Abgelaufene Links werden ordnerweise erneuert: eine Anfrage liefert alle Links eines Ordners.
const thumbFolders = new Map();
let thumbActive = 0;
function thumbError(it, retry) {
  if (DEMO || auth.isFamily()) return;
  if (it._retried && Date.now() - it._retried < 30 * 60_000) {
    // frischer Link lädt trotzdem nicht: ab jetzt Vorschaubilder über den Schlüssel-Dienst
    if (auth.isDevice() && !S.proxy && auth.devInfo().media) {
      S.proxy = true;
      localStorage.setItem('ba_proxy', '1');
      retry();
      grid.reload();
      sgrid.reload();
    }
    return;
  }
  it._retried = Date.now();
  let q = thumbFolders.get(it.p);
  if (!q) { q = []; thumbFolders.set(it.p, q); }
  q.push(retry);
  pumpThumbs();
}
function pumpThumbs() {
  while (thumbActive < 3 && thumbFolders.size && auth.hasAuth()) {
    const [pid, retries] = thumbFolders.entries().next().value;
    thumbFolders.delete(pid);
    thumbActive++;
    drive.folderThumbs(pid)
      .then((map) => {
        for (const f of S.folders.get(pid)?.own || []) {
          const th = map.get(f.id);
          if (th && th !== f.th) { f.th = th; f._retried = Date.now(); }
        }
        markDirty();
        retries.forEach((r) => r());
        grid.reload();
        sgrid.reload();
      })
      .catch((e) => { if (e instanceof drive.AuthError) { thumbFolders.set(pid, retries); showLoginHint(); } })
      .finally(() => { thumbActive--; pumpThumbs(); });
  }
  if (thumbFolders.size && !auth.hasAuth()) showLoginHint();
}

async function bigError(it, cb) {
  if (DEMO) return;
  try {
    if (!it._bigRetry || it.v) {
      if (it._bigRetry) return;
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

// ---------------------------------------------------------------- Mehrfachauswahl
function selChanged(n) {
  const bar = $('#selbar');
  const was = !bar.hidden;
  bar.hidden = !n;
  if (!n) { if (was && history.state?.sel) history.back(); return; }
  $('#seln').textContent = `${n.toLocaleString('de-DE')} ausgewählt`;
  $('#selfav').classList.toggle('on', grid.selItems().every((it) => S.favs.has(it.id)));
  // Zurück-Taste beendet die Auswahl
  if (!was && !history.state?.sel) history.pushState({ ...(history.state || {}), sel: 1 }, '', location.href);
}
$('#selx').onclick = () => grid.clearSel();
$('#selfav').onclick = () => {
  const list = grid.selItems();
  const all = list.every((it) => S.favs.has(it.id));
  for (const it of list) { if (all) S.favs.delete(it.id); else S.favs.add(it.id); }
  S.favAt = Date.now();
  saveLocalFavs();
  grid.refreshFavs();
  sgrid.refreshFavs();
  clearTimeout(favT);
  favT = setTimeout(pushFavs, 1500);
  toast(all ? `${list.length} aus den Favoriten entfernt` : `${list.length} zu den Favoriten hinzugefügt`);
  grid.clearSel();
  if (S.tab === 'favoriten') render(true);
};
$('#seldl').onclick = async () => {
  const list = grid.selItems();
  grid.clearSel();
  if (DEMO) { toast('Im Testmodus nicht verfügbar'); return; }
  if (!auth.hasAuth()) { showLoginHint(); return; }
  let ok = 0;
  for (const it of list) {
    toast(`Lade ${ok + 1} von ${list.length} …`);
    try {
      const b = await drive.download(it.id);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(b);
      a.download = it.n;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
      ok++;
      await new Promise((r) => setTimeout(r, 350)); // Browser nicht mit Downloads überfahren
    } catch {}
  }
  toast(ok === list.length ? `${ok} heruntergeladen` : `${ok} von ${list.length} heruntergeladen`);
};
const SHARE_MAX = 30;
$('#selshare').onclick = async () => {
  let list = grid.selItems();
  if (DEMO) { toast('Im Testmodus nicht verfügbar'); return; }
  if (!navigator.share || !navigator.canShare) { $('#seldl').onclick(); return; }
  if (!auth.hasAuth()) { showLoginHint(); return; }
  if (list.length > SHARE_MAX) { toast(`Höchstens ${SHARE_MAX} Bilder auf einmal teilen`); return; }
  grid.clearSel();
  try {
    const files = [];
    for (const it of list) {
      toast(`Bereite ${files.length + 1} von ${list.length} vor …`);
      const b = await drive.download(it.id);
      files.push(new File([b], it.n, { type: b.type || (it.v ? 'video/mp4' : 'image/jpeg') }));
    }
    if (!navigator.canShare({ files })) { toast('Diese Dateien lassen sich hier nicht teilen'); return; }
    toast('');
    try { await navigator.share({ files }); }
    catch (e) { if (e.name === 'NotAllowedError') shareReady(files); }
  } catch (e) {
    if (e instanceof drive.AuthError) showLoginHint();
    toast('Teilen fehlgeschlagen');
  }
};

// Teilen über das normale Teilen-Menü des Handys (WhatsApp, Mail …)
async function share(it) {
  if (DEMO) { toast('Im Testmodus nicht verfügbar'); return; }
  if (!navigator.share || !navigator.canShare) { download(it); return; }
  if (!auth.hasAuth()) { showLoginHint(); toast('Bitte kurz neu anmelden'); return; }
  try {
    toast(it.v ? 'Video wird vorbereitet …' : 'Bild wird vorbereitet …');
    const b = await drive.download(it.id);
    const file = new File([b], it.n, { type: b.type || (it.v ? 'video/mp4' : 'image/jpeg') });
    if (!navigator.canShare({ files: [file] })) { toast(''); download(it); return; }
    toast('');
    try {
      await navigator.share({ files: [file] });
    } catch (e) {
      // Der Browser erlaubt Teilen nur direkt nach einem Tippen – dann zweiter Knopf
      if (e.name === 'NotAllowedError') shareReady(file);
    }
  } catch (e) {
    if (e instanceof drive.AuthError) showLoginHint();
    toast('Teilen fehlgeschlagen');
  }
}

function shareReady(file) {
  const b = $('#sharenow');
  b.hidden = false;
  b.onclick = () => {
    b.hidden = true;
    navigator.share({ files: Array.isArray(file) ? file : [file] }).catch(() => {});
  };
  setTimeout(() => { b.hidden = true; }, 15000);
}

// Diashow ab dem ersten sichtbaren Bild der aktuellen Ansicht
// Diashow: läuft wie ein Rückblick (Striche oben, Tippen = weiter, Halten = Pause).
// Im Ordner alle Bilder samt Unterordnern, ältestes zuerst; sonst ab dem ersten sichtbaren Bild.
function slideshow() {
  let list = grid.items.filter((f) => !f.v), start = 0;
  if (S.tab === 'ordner' && S.folderId) {
    const ids = new Set(), stack = [S.folders.get(S.folderId)];
    while (stack.length) { const f = stack.pop(); if (!f) continue; ids.add(f.id); stack.push(...f.kids); }
    list = S.files.filter((f) => !f.v && ids.has(f.p)).sort((a, b) => (a.t || 0) - (b.t || 0));
    const first = grid.items[grid.firstVisible()];
    if (first) start = Math.max(0, list.indexOf(first));
  } else if (list.length) {
    start = Math.max(0, list.indexOf(grid.items[grid.firstVisible()]));
  }
  if (!list.length) { toast('Hier gibt es keine Bilder für eine Diashow'); return; }
  viewer.open(list, start, 'show');
}

async function download(it) {
  if (DEMO) { toast('Im Testmodus nicht verfügbar'); return; }
  if (!auth.hasAuth()) { showLoginHint(); return; }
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
  const files = S.files.map(({ id, n, p, t, te, tc, w, h, th, v, d }) => ({ id, n, p, t, te, tc, w, h, th, v, d }));
  // als Text speichern: lädt auf alten Handys deutlich schneller als viele Einzelobjekte
  return store.set('index', JSON.stringify({ rootId: S.rootId, rootName: S.rootName, at: S.indexedAt, ct: S.changeToken, folders, files })).catch(() => {});
}

// ---------------------------------------------------------------- Einlesen
async function reindex(background) {
  if (auth.isFamily()) return loadSnapshot();
  if (S.indexing || DEMO || !S.rootId) return;
  S.indexing = true;
  S.indexProgress = { files: 0, folders: 0 };
  document.body.classList.add('busy');
  updateCount();
  const acc = { folders: [], files: [] };
  let lastApply = performance.now();
  try {
    // Merkpunkt vor dem Einlesen holen, damit keine Änderung verloren geht
    const ct = await drive.startToken();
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
    S.changeToken = ct;
    S.indexing = false;
    apply(res);
    render(true);
    await saveIndex();
    publish(true);
  } catch (e) {
    S.indexing = false;
    if (e instanceof drive.AuthError) { pendingSync = true; showLoginHint(); }
    else toast('Einlesen fehlgeschlagen: ' + e.message);
    console.error(e);
  } finally {
    document.body.classList.remove('busy');
    updateCount();
  }
}

// Familiengeräte: ganzes Verzeichnis in einem Stück vom Schlüssel-Dienst
async function loadSnapshot() {
  if (S.indexing || DEMO) return;
  let ok = false;
  S.indexing = true;
  document.body.classList.add('busy');
  updateCount();
  try {
    const text = await drive.familyIndex();
    if (!text) {
      if (!S.files.length) toast('Die Bilder werden noch vorbereitet – bitte später noch einmal öffnen');
      return;
    }
    const data = JSON.parse(text);
    if (data.rootId !== S.rootId) {
      if (!S.files.length) toast('Die Bilder werden noch vorbereitet – bitte später noch einmal öffnen');
      return;
    }
    S.indexedAt = data.at || Date.now();
    S.changeToken = data.ct || '';
    S.indexing = false;
    apply(data);
    render(true);
    await store.set('index', text).catch(() => {});
    ok = true;
  } catch (e) {
    if (e instanceof drive.AuthError) return;
    toast('Einlesen fehlgeschlagen: ' + e.message);
  } finally {
    S.indexing = false;
    document.body.classList.remove('busy');
    updateCount();
  }
  // was seit dem Abbild dazugekommen ist
  if (ok) syncChanges();
}

// Verwaltungsgerät: Verzeichnis für die Familie beim Schlüssel-Dienst ablegen.
// Ordnerliste bei jeder Änderung, das ganze Verzeichnis nach dem Einlesen bzw. höchstens alle 3 Tage.
let publishing = false;
async function publish(full) {
  if (!auth.isAdmin() || publishing || S.indexing || !S.files.length || !S.rootId) return;
  publishing = true;
  try {
    const ids = [S.rootId, ...[...S.folders.keys()].filter((id) => id !== S.rootId)];
    const prev = await store.get('pubFolders').catch(() => null);
    const reset = !prev || prev.root !== S.rootId;
    await drive.uploadFolders(ids, new Set(reset ? [] : prev.ids), reset);
    await store.set('pubFolders', { root: S.rootId, ids });
    const last = +localStorage.getItem('ba_pub') || 0;
    if (full || reset || !auth.devInfo().idxAt || Date.now() - last > 3 * 86400_000) {
      await drive.uploadIndex(indexText(), S.indexedAt);
      localStorage.setItem('ba_pub', Date.now());
      auth.devInfo().idxAt = S.indexedAt;
      // Personen mit ausgeblendeten Ordnern bekommen ihr gekürztes Verzeichnis neu
      const { hides } = await auth.api('/hides', {});
      const by = new Map();
      for (const h of hides) if (h.ids.length) {
        const k = JSON.stringify([...h.ids].sort());
        if (!by.has(k)) by.set(k, { ids: h.ids, devices: [] });
        by.get(k).devices.push(h.device);
      }
      for (const g of by.values()) await saveHide(g.devices, g.ids);
    }
  } catch (e) {
    console.warn('Familie:', e);
  } finally {
    publishing = false;
  }
}

// Verzeichnis als Text, ohne die ausgeblendeten Ordner (Familie)
function indexText(hidden) {
  const folders = [];
  for (const f of S.folders.values()) if (f.id !== S.rootId && !hidden?.has(f.id)) folders.push({ id: f.id, n: f.n, p: f.p });
  const list = hidden ? S.files.filter((f) => !hidden.has(f.p)) : S.files;
  const files = list.map(({ id, n, p, t, te, tc, w, h, v, d }) => ({ id, n, p, t, te, tc, w, h, v, d }));
  return JSON.stringify({ rootId: S.rootId, rootName: S.rootName, at: S.indexedAt, ct: S.changeToken, folders, files });
}
// gewählte Ordner samt allen Unterordnern
function withSubfolders(ids) {
  const out = new Set();
  const stack = ids.filter((id) => S.folders.has(id) && id !== S.rootId);
  while (stack.length) {
    const f = S.folders.get(stack.pop());
    if (!f || out.has(f.id)) continue;
    out.add(f.id);
    for (const k of f.kids) stack.push(k.id);
  }
  return out;
}
// Ordner für Geräte einer Person ausblenden: erst gekürztes Verzeichnis ablegen, dann die Einstellung
async function saveHide(devices, ids) {
  const all = withSubfolders(ids);
  if (all.size) {
    const text = indexText(all);
    await drive.uploadIndex(text, S.indexedAt, devices.join(','));
  }
  await auth.api('/hides/set', { devices, ids: all.size ? ids : [], all: [...all] });
}

// Holt nur die Änderungen seit dem letzten Mal (meist eine einzige kleine Anfrage)
async function syncChanges() {
  if (S.indexing || DEMO) return;
  if (!S.changeToken || !S.files.length) return reindex(S.files.length > 0);
  S.indexing = true;
  document.body.classList.add('busy');
  let full = false;
  try {
    const { changes, token } = await drive.changesSince(S.changeToken);
    const folders = new Map();
    for (const f of S.folders.values()) if (f.id !== S.rootId) folders.set(f.id, { id: f.id, n: f.n, p: f.p });
    const files = new Map(S.files.map((f) => [f.id, f]));
    const inTree = (pid) => pid === S.rootId || folders.has(pid);
    let changed = false;

    // Ordner zuerst (mehrere Durchgänge für neue verschachtelte Ordner), dann Dateien
    const fChanges = changes.filter((c) => c.file && drive.isFolder(c.file) && !c.file.trashed);
    for (let pass = 0, again = true; again && pass < 6; pass++) {
      again = false;
      for (const c of fChanges) {
        const f = c.file, p = f.parents?.[0];
        if (inTree(p)) {
          const old = folders.get(f.id);
          if (!old) {
            again = true;
            // ein bereits vorhandener Ordner wurde hierher verschoben: sein Inhalt fehlt noch
            if (Date.parse(f.createdTime) < S.indexedAt) full = true;
          }
          if (!old || old.n !== f.name || old.p !== p) { folders.set(f.id, { id: f.id, n: f.name, p }); changed = true; }
        } else if (folders.delete(f.id)) changed = true;
      }
    }
    for (const c of changes) {
      const f = c.file;
      if (c.removed || !f || f.trashed) {
        if (folders.delete(c.fileId) | files.delete(c.fileId)) changed = true;
        continue;
      }
      if (drive.isFolder(f) || !drive.isMedia(f)) continue;
      if (inTree(f.parents?.[0])) { files.set(f.id, drive.toFile(f)); changed = true; }
      else if (files.delete(f.id)) changed = true;
    }
    S.changeToken = token;
    S.indexedAt = Date.now();
    S.indexing = false;
    if (changed) {
      apply({ folders: [...folders.values()], files: [...files.values()] });
      render(true);
    }
    await saveIndex();
    publish(false);
  } catch (e) {
    S.indexing = false;
    if (e.gone) full = true;
    else if (e instanceof drive.AuthError) { pendingSync = true; showLoginHint(); }
    else console.warn(e);
  } finally {
    document.body.classList.remove('busy');
    updateCount();
  }
  if (full) reindex(true);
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
    if (auth.isAdmin()) auth.api('/config', { rootId: id, rootName: n }).catch((e) => toast('Familie: ' + e.message));
    await store.set('index', null);
    apply({ folders: [], files: [] });
    S.expanded.clear(); sideFor = null;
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
  // freigeschaltete Geräte erneuern still im Hintergrund
  if (auth.isDevice()) return;
  if (!localStorage.getItem('ba_consented') && !auth.getToken()) { showPair(); return; }
  document.body.classList.add('needlogin');
}

// Neues Gerät: Freischalt-Code zeigen (Moritz kann sich dort auch direkt mit Google anmelden)
function showPair() {
  $('#login').hidden = false;
  family.pairScreen(() => {
    // der Freischalt-Bildschirm blendet sich nach dem Auspacken selbst aus
    applyMode();
    // Familie sieht zur Weihnachtszeit zuerst die Auswahl der Weihnachtsbilder
    if (auth.isFamily() && family.isXmas()) setWelcome(true);
    if (!started) startApp(); else onToken();
  });
}

// Familiengeräte bekommen eine vereinfachte Oberfläche
function applyMode() {
  document.body.classList.toggle('family', auth.isFamily());
  // Familiengeräte laden Vorschaubilder immer über den Schlüssel-Dienst
  if (auth.isFamily()) S.proxy = true;
  document.body.classList.toggle('owner', !auth.isFamily() && (auth.isAdmin() || !!localStorage.getItem('ba_consented')));
}

// Ordner kommt auf freigeschalteten Geräten vom Schlüssel-Dienst (Moritz kann ihn ändern)
function checkRoot() {
  const i = auth.devInfo();
  if (!auth.isDevice() || !i.rootId || i.rootId === S.rootId) return false;
  S.rootId = i.rootId;
  S.rootName = i.rootName || 'Bilder';
  localStorage.setItem('ba_root', S.rootId);
  localStorage.setItem('ba_rootName', S.rootName);
  store.set('index', null).catch(() => {});
  apply({ folders: [], files: [] });
  S.expanded.clear(); sideFor = null;
  S.changeToken = '';
  route();
  reindex(false);
  return true;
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
    applyMode();
    if (!started) startApp(); else onToken();
  } catch (e) {
    $('#loginerr').textContent = e.message === 'access_denied' ? 'Zugriff nicht erlaubt' : e.message;
  } finally {
    loggingIn = false;
  }
}

let started = false;
let pendingSync = false;

// Startet sofort aus dem Zwischenspeicher – auch ohne gültige Anmeldung
async function startApp() {
  if (auth.isDevice() && !auth.devInfo().rootId) {
    // Ordner steht noch nicht fest: einmal beim Schlüssel-Dienst nachfragen
    try { await auth.refresh(); } catch {}
  }
  if (auth.isDevice() && auth.devInfo().rootId && auth.devInfo().rootId !== S.rootId) {
    S.rootId = auth.devInfo().rootId;
    S.rootName = auth.devInfo().rootName || 'Bilder';
    localStorage.setItem('ba_root', S.rootId);
    localStorage.setItem('ba_rootName', S.rootName);
    await store.set('index', null).catch(() => {});
  }
  if (!S.rootId) {
    if (auth.isFamily()) { toast('Moritz hat noch keinen Ordner gewählt'); return; }
    if (auth.hasAuth()) { started = true; chooseFolder(); } else showPair();
    return;
  }
  let cached = await store.get('index').catch(() => null);
  if (typeof cached === 'string') { try { cached = JSON.parse(cached); } catch { cached = null; } }
  const hasCache = cached && cached.rootId === S.rootId && cached.files?.length;
  if (!hasCache && !auth.hasAuth()) { showPair(); return; }
  started = true;
  if (hasCache) {
    S.indexedAt = cached.at || 0;
    S.changeToken = cached.ct || '';
    apply(cached);
    initHistory();
    route();
    pendingSync = true; // Änderungen holen kostet nur eine kleine Anfrage
  } else {
    apply({ folders: [], files: [] });
    initHistory();
    route();
    pendingSync = true;
  }
  if (auth.hasAuth()) onToken();
  // ohne gültige Anmeldung nur nachfragen, wenn der Stand schon etwas älter ist
  else if (!S.files.length || Date.now() - S.indexedAt > REINDEX_AFTER_H * 3600_000) showLoginHint();
}

// Wird nach jeder (auch stillen) Anmeldung aufgerufen
function onToken() {
  if (checkRoot()) return;
  // Familie: Moritz hat die sichtbaren Ordner geändert → Verzeichnis neu holen
  if (auth.isFamily()) {
    const h = auth.devInfo().hideAt || 0, seen = localStorage.getItem('ba_hideAt');
    if (seen !== String(h)) {
      localStorage.setItem('ba_hideAt', h);
      if (seen !== null || h) { pendingSync = false; loadSnapshot(); }
    }
  }
  pumpThumbs();
  if (!auth.isDevice() && !localStorage.getItem('ba_email')) drive.whoami().then(auth.setHint).catch(() => {});
  if (pendingSync) {
    pendingSync = false;
    syncChanges();
  } else if (auth.isAdmin() && !auth.devInfo().idxAt) publish(true);
  syncFavs();
}

// Beim Zurückholen der App (Handy: lag im Hintergrund) und um Mitternacht:
// „An diesem Tag“ auf das heutige Datum umstellen und Änderungen holen
const SYNC_AFTER_MIN = 5;
let shownDay = new Date().toDateString();
function checkDay() {
  const d = new Date().toDateString();
  if (d === shownDay) return;
  shownDay = d;
  S.otd = null;
  if (S.tab === 'zeit' && (started || DEMO)) render(true);
}
function onResume() {
  if (document.visibilityState !== 'visible') return;
  checkDay();
  if (DEMO || !started || S.indexing) return;
  if (Date.now() - S.indexedAt < SYNC_AFTER_MIN * 60_000) return;
  if (auth.hasAuth()) syncChanges(); else pendingSync = true;
}
document.addEventListener('visibilitychange', onResume);
window.addEventListener('pageshow', onResume);
window.addEventListener('focus', onResume);
(function atMidnight() {
  const n = new Date();
  const next = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1, 0, 0, 5);
  setTimeout(() => { checkDay(); atMidnight(); }, next - n);
})();

// Abgelaufene Anmeldung still beim nächsten Tippen erneuern (Google erlaubt das
// Anmeldefenster nur nach einer Berührung). Ist man bei Google angemeldet, schließt
// es sich von selbst wieder.
let lastSilent = 0;
document.addEventListener('click', () => {
  if (DEMO || !started || auth.isDevice() || !document.body.classList.contains('needlogin')) return;
  if (Date.now() - lastSilent < 20_000) return;
  lastSilent = Date.now();
  doLogin();
}, true);

async function logout() {
  await auth.signOut();
  await store.clearAll();
  ['ba_root', 'ba_rootName', 'ba_favs', 'ba_side', 'ba_sort', 'ba_proxy'].forEach((k) => localStorage.removeItem(k));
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
      const ys = years();
      const y = k ? +k.slice(0, 4) : ys[0];
      const i = ys.indexOf(y) + d;
      if (ys[i] != null) jumpYear(ys[i]);
    } else if (S.tab === 'ordner') setSort(S.sort === 'datum' ? 'name' : 'datum');
    e.preventDefault();
    return;
  }
  if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && S.tab === 'ordner' && !document.body.classList.contains('sidecol')) {
    const rows = [...document.querySelectorAll('#sidebar .tr')];
    const i = rows.findIndex((r) => r.classList.contains('on')) + (e.key === 'ArrowDown' ? 1 : -1);
    if (rows[i]) openFolder(rows[i].dataset.id);
    e.preventDefault();
    return;
  }
  if (e.key === 'Escape' && grid.sel?.size) { grid.clearSel(); return; }
  if (e.key === 'Escape') {
    if (S.tab !== 'zeit') history.back();
    return;
  }
  if (e.key === 'f') { e.preventDefault(); openSearch(); return; }
  if (e.key === 'h') { document.body.classList.toggle('nohead'); return; }
  if (e.key === ' ' || e.key === 'd') { e.preventDefault(); slideshow(); return; }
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
$('#border').onclick = () => setOrder(!S.asc);
$('.logo').onclick = (e) => { e.preventDefault(); navTo('zeit'); };
$('#bshow').onclick = slideshow;
$('#brefresh').onclick = () => {
  if (auth.hasAuth() || DEMO) reindex(S.files.length > 0);
  else { pendingSync = true; showLoginHint(); }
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
  if (a === 'show') slideshow();
  if (a === 'refresh') $('#brefresh').click();
  if (a === 'folder') $('#bfolder').click();
  if (a === 'logout') $('#blogout').click();
  if (a === 'family') openFamily();
};
$('#bfamily').onclick = () => openFamily();
function openFamily() {
  if (DEMO) {
    const ost = [...S.folders.values()].find((f) => /Urlaub Italien/.test(f.n));
    family.setDemoHides([{ device: 'a', ids: ost ? [ost.id] : [] }, { device: 'a2', ids: ost ? [ost.id] : [] }]);
  }
  family.panel({
    rootId: S.rootId, rootName: S.rootName, onReady: () => { applyMode(); onToken(); },
    folders: () => ({ map: S.folders, rootId: S.rootId }),
    saveHide,
    demo: DEMO,
  });
}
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
viewer.open = (list, i, mem) => {
  history.pushState({ ...(history.state || {}), v: 1 }, '', location.href);
  openViewer(list, i, mem);
};
viewer.close = () => {
  if (!viewer.isOpen) return;
  if (history.state?.v) history.back(); else closeViewerNow();
};
window.addEventListener('popstate', () => {
  const st = history.state || {};
  if (viewer.isOpen && !st.v) closeViewerNow();
  if (!searchEl.hidden && !st.s) closeSearchNow();
  if (!st.sel && grid.sel?.size) grid.clearSel();
});

window.addEventListener('hashchange', () => {
  if (navBusy) return;
  route();
  if (S.tab === 'ordner') S.lastFolder = S.folderId;
});

// ---------------------------------------------------------------- Start
async function boot() {
  loadLocalFavs();
  document.body.classList.toggle('welcome', welcomeOn);
  $('#wgo').onclick = () => {
    setWelcome(false);
    $('#welcome').hidden = true;
    S.scroll = {};
    render();
    scroller.scrollTop = 0;
    grid.render();
    updateScrubPos();
  };
  applyMode();
  family.installOffer();
  if (DEMO) {
    const d = demoIndex();
    S.rootId = d.rootId;
    S.rootName = d.rootName;
    apply(d);
    S.favs = new Set(S.byDate.filter((_, i) => i % 97 === 0).map((f) => f.id));
    S.favLists = [['Oma', 61], ['Mama', 83], ['Papa', 131]].map(([name, k]) => ({ name, ids: new Set(S.byDate.filter((_, i) => i % k === 5).map((f) => f.id)) }));
    initHistory();
    route();
    return;
  }
  // Familiengeräte brauchen die Google-Anmeldung nicht (spart auf alten Handys Ladezeit)
  const gis = auth.isFamily() ? Promise.resolve() : auth.initAuth().catch((e) => { $('#loginerr').textContent = e.message; });
  // Ganz neues Gerät: sofort den Freischalt-Code zeigen
  if (!auth.isDevice() && !auth.getToken() && !localStorage.getItem('ba_consented')) { showPair(); return; }
  await gis;
  startApp();
  // Verwaltungsgerät: getrennte Google-Verbindung gleich melden (sonst sieht die Familie nur graue Kästen)
  if (auth.isAdmin()) fetch(WORKER + '/').then((r) => r.json()).then((d) => { if (d.broken) toast('Google-Verbindung getrennt – unter Familie neu verbinden'); }).catch(() => {});
}

if ('serviceWorker' in navigator && !DEMO && location.protocol === 'https:') {
  // Neue Version sofort übernehmen: einmal neu laden, sobald der neue Hintergrunddienst bereit ist
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloaded) { reloaded = true; location.reload(); }
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((r) => {
    r.update();
    // Liegt die App lange im Hintergrund (Handy), wird sie nie neu gestartet –
    // daher auch beim Zurückholen nach einer neuen Version fragen
    let last = Date.now();
    const check = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < 60_000) return;
      last = Date.now();
      r.update().catch(() => {});
    };
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
  }).catch(() => {});
}

boot();
