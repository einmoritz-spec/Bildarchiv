// Familienzugang: Freischalt-Code auf neuen Geräten, Verwaltung für Moritz,
// Angebot zum Ablegen auf dem Startbildschirm.
import * as auth from './auth.js';
import { WORKER } from './config.js';

const $ = (s, r = document) => r.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const ios = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

// ---------------------------------------------------------------- Freischalt-Code
let pairRun = 0;
export function pairScreen(onDone) {
  const run = ++pairRun;
  const box = $('#login');
  const codeEl = $('#paircode');
  const err = $('#loginerr');
  box.classList.remove('paired', 'open', 'leaving');
  festive(box);
  $('#iosadd').hidden = !(ios() && !standalone());
  const show = (c) => { codeEl.innerHTML = [...c].map((d) => `<span>${d}</span>`).join(''); };
  show('······');
  const alive = () => run === pairRun && !box.hidden;

  (async () => {
    while (alive()) {
      let p;
      try {
        p = await auth.pairStart();
        err.textContent = '';
      } catch (e) {
        err.textContent = e.message;
        await sleep(5000);
        continue;
      }
      show(p.code);
      const until = Date.now() + p.ttl - 10_000;
      while (alive() && Date.now() < until) {
        await sleep(document.hidden ? 6000 : 2000);
        if (!alive()) return;
        try {
          if (await auth.pairPoll(p.id)) {
            err.textContent = '';
            await unwrap(box, onDone);
            return;
          }
          err.textContent = '';
        } catch (e) {
          if (e.status === 410) break; // abgelaufen: neuen Code holen
          err.textContent = e.message;
        }
      }
    }
  })();
}

// Zur Weihnachtszeit (Dezember bis 6. Januar) schneit es und das Geschenk wünscht frohe Weihnachten
export function isXmas() {
  const d = new Date();
  return d.getMonth() === 11 || (d.getMonth() === 0 && d.getDate() <= 6);
}
function festive(box) {
  const xmas = isXmas();
  box.classList.toggle('xmas', xmas);
  $('#paired').textContent = xmas ? 'Frohe Weihnachten' : 'Freigeschaltet';
  const snow = $('#snow');
  if (!xmas) { snow.innerHTML = ''; return; }
  if (snow.firstChild) return;
  let h = '';
  for (let i = 0; i < 20; i++) {
    const s = 3 + (i * 7) % 5, dur = 7 + (i * 13) % 8;
    h += `<i style="left:${(i * 37 + 11) % 100}%;width:${s}px;height:${s}px;opacity:${0.35 + s / 12};--dx:${((i * 29) % 80) - 40}px;animation-duration:${dur}s;animation-delay:-${((i * 53) % (dur * 10)) / 10}s"></i>`;
  }
  snow.innerHTML = h;
}

// Weihnachtsbilder fürs Geschenk: fertig geladen und entpackt, damit beim Herausfliegen nichts ruckelt
async function giftPhotos() {
  const { ids = [] } = await auth.api('/gift');
  const media = auth.devInfo().media;
  if (!media) return [];
  const imgs = await Promise.all(ids.map((id) => loadImg(`${WORKER}/t/${media}/${id}/320`)));
  return imgs.filter(Boolean);
}
export function loadImg(src) {
  return new Promise((res) => {
    const im = new Image();
    im.decoding = 'async';
    im.alt = '';
    im.onerror = () => res(null);
    im.onload = () => (im.decode ? im.decode().then(() => res(im), () => res(im)) : res(im));
    im.src = src;
  });
}
export function fillPhotos(imgs) {
  const slots = [...document.querySelectorAll('#gift .gph i')];
  // das große Bild in der Mitte (letzter Platz) zuerst füllen
  [slots.pop(), ...slots].forEach((el, i) => { el.textContent = ''; if (imgs[i]) el.appendChild(imgs[i]); });
}

// Geschenk geht auf: Es rüttelt, bis die Bilder da sind (höchstens 4 s), dann fliegt der Deckel weg
// und die Bilder kommen heraus. Die App startet erst, wenn sich nichts mehr bewegt.
export async function unwrap(box, onDone) {
  box.classList.add('paired');
  navigator.vibrate?.(30);
  const photos = giftPhotos().catch(() => []);
  const [imgs] = await Promise.all([Promise.race([photos, sleep(4000).then(() => [])]), sleep(1100)]);
  fillPhotos(imgs);
  box.classList.add('open');
  navigator.vibrate?.([20, 60, 40]);
  await sleep(2100);
  onDone();
  await sleep(1900);
  box.classList.add('leaving');
  await sleep(520);
  box.hidden = true;
  box.classList.remove('paired', 'open', 'leaving');
  fillPhotos([]);
}

// ---------------------------------------------------------------- Verwaltung (Moritz)
const ICON_X = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>';

function ago(t) {
  const d = Math.floor((Date.now() - t) / 86_400_000);
  if (Date.now() - t < 2 * 3600_000) return 'gerade aktiv';
  if (d < 1) return 'heute';
  if (d === 1) return 'gestern';
  return `vor ${d} Tagen`;
}

export function panel(opts) {
  const el = $('#family');
  el.hidden = false;
  el.innerHTML = `<div class="fpanel">
    <div class="chead"><span class="ftitle">Familie</span>
      <button class="ib" id="fclose" data-tip="Schließen">${ICON_X}</button></div>
    <div class="fbody"></div></div>`;
  const close = () => { el.hidden = true; el.innerHTML = ''; };
  $('#fclose').onclick = close;
  el.onclick = (e) => { if (e.target === el) close(); };
  if (auth.isAdmin() || opts.demo) adminView(opts); else setupView(opts);
}

async function setupView(opts) {
  const body = $('#family .fbody');
  body.innerHTML = `
    <div class="fsetup">
      <input id="fsecret" placeholder="Client-Secret" autocomplete="off" spellcheck="false" hidden>
      <input id="fname" value="Moritz" placeholder="Name dieses Geräts" autocomplete="off">
      <button class="fbtn" id="fgo">Mit Google einrichten</button>
      <div class="ferr" id="ferr"></div>
    </div>`;
  const err = $('#ferr');
  // Client-Secret nur beim allerersten Mal nötig
  fetch(WORKER + '/').then((r) => r.json()).then((d) => { $('#fsecret').hidden = !!d.ready; })
    .catch(() => { $('#fsecret').hidden = false; });
  $('#fgo').onclick = () => {
    err.textContent = '';
    const secret = $('#fsecret').value.trim();
    if (!$('#fsecret').hidden && !secret) { err.textContent = 'Client-Secret fehlt'; $('#fsecret').focus(); return; }
    $('#fgo').disabled = true;
    auth.setupOwner({ secret, rootId: opts.rootId, rootName: opts.rootName, name: $('#fname').value.trim() || 'Moritz' })
      .then((r) => {
        if (r.again) {
          err.textContent = 'Google hat den Dauerzugang noch nicht freigegeben – bitte noch einmal tippen';
          $('#fgo').textContent = 'Noch einmal';
          return;
        }
        opts.onReady?.();
        adminView(opts);
      })
      .catch((e) => { err.textContent = e.message; })
      .finally(() => { const b = $('#fgo'); if (b) b.disabled = false; });
  };
}

async function adminView(opts) {
  api = opts.demo ? demoApi : auth.api;
  $('#family .ftitle').textContent = 'Familie';
  const body = $('#family .fbody');
  body.innerHTML = `
    <div class="fbroken" id="fbroken" hidden>
      <span>Google-Verbindung getrennt</span>
      <button class="fbtn" id="frecon">Neu verbinden</button>
    </div>
    <form class="fadd" id="fadd" autocomplete="off">
      <input id="fcode" maxlength="6" placeholder="Code" autocapitalize="characters" autocorrect="off" spellcheck="false">
      <input id="fwho" placeholder="Name" list="fnames">
      <datalist id="fnames"><option value="Oma"><option value="Mama"><option value="Papa"></datalist>
      <button class="fbtn" id="fok">Freischalten</button>
    </form>
    <div class="ferr" id="ferr"></div>
    <div class="flist" id="flist"><div class="chl">…</div></div>`;
  const err = $('#ferr');
  // Dauerzugang beim Schlüssel-Dienst getrennt: ohne ihn sieht die Familie nur graue Kästen
  if (!opts.demo) fetch(WORKER + '/').then((r) => r.json()).then((d) => { $('#fbroken').hidden = !d.broken; }).catch(() => {});
  $('#frecon').onclick = () => {
    err.textContent = '';
    $('#frecon').disabled = true;
    auth.setupOwner({ rootId: opts.rootId, rootName: opts.rootName })
      .then((r) => {
        if (r.again) { err.textContent = 'Bitte noch einmal tippen'; return; }
        $('#fbroken').hidden = true;
        err.innerHTML = '<span class="fokmsg">Wieder verbunden</span>';
        opts.onReady?.();
      })
      .catch((e) => { err.textContent = e.message; })
      .finally(() => { const b = $('#frecon'); if (b) b.disabled = false; });
  };
  $('#fcode').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6); });
  $('#fadd').onsubmit = async (e) => {
    e.preventDefault();
    const code = $('#fcode').value;
    if (code.length !== 6) { err.textContent = 'Der Code hat 6 Zeichen'; $('#fcode').focus(); return; }
    $('#fok').disabled = true;
    err.textContent = '';
    try {
      await api('/pair/approve', { code, name: $('#fwho').value.trim() });
      $('#fcode').value = '';
      $('#fwho').value = '';
      err.innerHTML = '<span class="fokmsg">Freigeschaltet</span>';
      list();
    } catch (e2) {
      err.textContent = e2.message;
    } finally {
      $('#fok').disabled = false;
    }
  };

  async function list() {
    const box = $('#flist');
    try {
      const [d, h, pp] = await Promise.all([
        api('/devices', {}),
        api('/hides', {}).catch(() => ({ hides: [] })),
        api('/people', {}).catch(() => ({ people: [] })),
      ]);
      const hid = new Map(h.hides.map((x) => [x.device, x.ids]));
      // Geräte mit gleichem Namen = eine Person; vorab angelegte Personen gehören dazu
      const people = new Map();
      const key = (n) => String(n).trim().toLowerCase();
      for (const x of d.devices) {
        const k = x.id === d.me ? '\u0000me' : key(x.name);
        if (!people.has(k)) people.set(k, { name: x.name, me: x.id === d.me, devs: [], pre: null });
        people.get(k).devs.push(x);
      }
      for (const x of pp.people) {
        const k = key(x.name);
        if (!people.has(k)) people.set(k, { name: x.name, me: false, devs: [], pre: null });
        people.get(k).pre = x;
      }
      const arr = [...people.values()];
      for (const p of arr) p.ids = p.me ? [] : hid.get(p.devs[0]?.id) || (p.pre && hid.get(p.pre.id)) || [];
      $('#fnames').innerHTML = [...new Set(['Oma', 'Mama', 'Papa', ...arr.filter((p) => !p.me).map((p) => p.name)])]
        .map((n) => `<option value="${esc(n)}">`).join('');
      box.innerHTML = arr.map((p, i) => {
        const n = p.devs.length;
        const what = p.me ? 'dieses Gerät' : n ? `${n > 1 ? n + ' Geräte · ' : ''}${ago(Math.max(...p.devs.map((x) => x.seen)))}` : 'noch kein Gerät';
        const ids = p.ids;
        return `<button class="frow fperson" data-i="${i}" ${p.me ? 'disabled' : ''}>
          <div class="fn2"><b>${esc(p.name)}</b><span>${what}</span></div>
          ${p.me ? '' : `<span class="fstate${ids.length ? ' some' : ''}">${ids.length ? `${ids.length} Ordner ausgeblendet` : 'Alles sichtbar'}</span><span class="fgo">›</span>`}
        </button>`;
      }).join('') + `<form class="frow fnew" id="fnew" autocomplete="off">
          <input id="fnewname" placeholder="Person anlegen" maxlength="40">
          <button class="fbtn" id="fnewok" disabled>Anlegen</button>
        </form>`;
      box.querySelectorAll('.fperson:not([disabled])').forEach((b) => {
        const p = arr[+b.dataset.i];
        b.onclick = () => personView(opts, p, p.ids, () => adminView(opts), arr);
      });
      const inp = $('#fnewname');
      inp.oninput = () => { $('#fnewok').disabled = !inp.value.trim(); };
      $('#fnew').onsubmit = async (e) => {
        e.preventDefault();
        const name = inp.value.trim();
        if (!name) return;
        const same = arr.find((p) => !p.me && key(p.name) === key(name));
        if (same) { personView(opts, same, same.ids, () => adminView(opts), arr); return; }
        $('#fnewok').disabled = true;
        err.textContent = '';
        try {
          const pre = await api('/people/add', { name });
          const p = { name: pre.name || name, me: false, devs: [], pre: { id: pre.id || 'demo', name } };
          personView(opts, p, [], () => adminView(opts), arr);
        } catch (e2) {
          err.textContent = e2.message;
          $('#fnewok').disabled = false;
        }
      };
    } catch (e) {
      box.innerHTML = `<div class="chl">${esc(e.message)}</div>`;
    }
  }
  list();
  // Ordner dieses Geräts auch für die Familie festlegen, falls noch keiner gesetzt ist
  if (opts.rootId && !auth.devInfo().rootId) auth.api('/config', { rootId: opts.rootId, rootName: opts.rootName }).catch(() => {});
}

// ---------------------------------------------------------------- Ordner je Person
// Schalter an = sichtbar. Ein ausgeschalteter Ordner blendet alle Unterordner mit aus.
const ICON_FOLDER = '<svg viewBox="0 0 24 24"><path d="M3.5 7a1.5 1.5 0 0 1 1.5-1.5h4.2l2 2.2H19a1.5 1.5 0 0 1 1.5 1.5v8.3A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z"/></svg>';
const num = (n) => n.toLocaleString('de-DE');

function personView(opts, person, startIds, back, everyone = []) {
  const { map, rootId } = opts.folders();
  const off = new Set(startIds.filter((id) => map.has(id)));
  // andere Personen mit ausgeblendeten Ordnern: ihre Einstellung lässt sich übernehmen
  const copyFrom = everyone.filter((p) => !p.me && p !== person && p.name.toLowerCase() !== person.name.toLowerCase() && p.ids.length);
  const open = new Set();
  const body = $('#family .fbody');
  $('#family .ftitle').innerHTML = `<button class="fback" aria-label="Zurück">‹</button>${esc(person.name)}`;
  $('#family .fback').onclick = back;
  body.innerHTML = `
    <div class="fsearch"><input id="fq" type="search" placeholder="Ordner suchen" autocomplete="off" spellcheck="false">${copyFrom.length ? `
      <select id="fcopy" aria-label="Einstellung kopieren"><option value="">Kopieren von …</option>${copyFrom.map((p, i) => `<option value="${i}">${esc(p.name)} · ${p.ids.length} Ordner aus</option>`).join('')}</select>` : ''}</div>
    <div class="ftree" id="ftree"></div>
    <div class="ffoot">
      <span id="fsum"></span>
      <button class="fbtn" id="fsave" disabled>Speichern</button>
    </div>
    <div class="ferr" id="ferr"></div>
    <div class="fdevs">${person.devs.map((x) => `
      <div class="frow" data-id="${esc(x.id)}">
        <div class="fn2"><b>${esc(x.name)}s Gerät</b><span>${ago(x.seen)}</span></div>
        <button class="fdel">Entfernen</button>
      </div>`).join('')}${person.devs.length ? '' : `
      <div class="frow fpre">
        <div class="fn2"><b>Noch kein Gerät</b><span>Beim Freischalten den Namen „${esc(person.name)}“ eingeben</span></div>
        <button class="fdel fpredel">Entfernen</button>
      </div>`}</div>`;
  const tree = $('#ftree');
  const err = $('#ferr');
  // ausgeblendet durch einen Ordner weiter oben?
  const offAbove = (f) => { for (let p = map.get(f.p); p && p.id !== rootId; p = map.get(p.p)) if (off.has(p.id)) return true; return false; };
  const someOff = (f) => f.kids.some((k) => off.has(k.id) || someOff(k));
  const pathOf = (f) => { const a = []; for (let p = map.get(f.p); p && p.id !== rootId; p = map.get(p.p)) a.unshift(p.n); return a.join(' / '); };
  const hiddenCount = () => {
    let n = 0;
    for (const id of off) { const f = map.get(id); if (f && !offAbove(f)) n += f.count; }
    return n;
  };
  const row = (f, depth, sub) => {
    const isOff = off.has(f.id), above = offAbove(f), part = !isOff && someOff(f);
    const kids = f.kids.length;
    return `<div class="fnode${isOff || above ? ' off' : ''}" style="--d:${depth}" data-id="${esc(f.id)}">
      <button class="ftw${kids ? '' : ' none'}${open.has(f.id) ? ' open' : ''}" ${kids ? '' : 'tabindex="-1"'}>›</button>
      <span class="fic">${ICON_FOLDER}</span>
      <span class="fnm"><b>${esc(f.n)}</b>${sub ? `<i>${esc(sub)}</i>` : ''}</span>
      <span class="fct">${part ? 'teilweise · ' : ''}${num(f.count)}</span>
      <button class="fsw${isOff || above ? '' : ' on'}" ${above ? 'disabled' : ''} role="switch" aria-checked="${!(isOff || above)}"><i></i></button>
    </div>`;
  };
  const draw = () => {
    const q = $('#fq').value.trim().toLowerCase();
    const out = [];
    if (q) {
      let n = 0;
      for (const f of map.values()) {
        if (f.id === rootId || !f.n.toLowerCase().includes(q)) continue;
        out.push(row(f, 0, pathOf(f)));
        if (++n >= 150) break;
      }
      if (!out.length) out.push('<div class="chl">Kein Ordner gefunden</div>');
    } else {
      const walk = (f, d) => { for (const k of f.kids) { out.push(row(k, d)); if (open.has(k.id)) walk(k, d + 1); } };
      walk(map.get(rootId), 0);
    }
    tree.innerHTML = out.join('');
    const n = off.size ? [...off].filter((id) => !offAbove(map.get(id))).length : 0;
    $('#fsum').textContent = n ? `${n} Ordner ausgeblendet · ${num(hiddenCount())} Bilder` : 'Alle Ordner sichtbar';
  };
  const same = () => off.size === startIds.length && startIds.every((id) => off.has(id));
  tree.onclick = (e) => {
    const node = e.target.closest('.fnode');
    if (!node) return;
    const id = node.dataset.id;
    if (e.target.closest('.fsw')) {
      if (e.target.closest('.fsw').disabled) return;
      if (off.has(id)) off.delete(id);
      else {
        off.add(id);
        // Unterordner sind jetzt ohnehin aus
        const f = map.get(id);
        const stack = [...f.kids];
        while (stack.length) { const k = stack.pop(); off.delete(k.id); stack.push(...k.kids); }
      }
      $('#fsave').disabled = same();
      draw();
    } else if (!e.target.closest('.ftw.none')) {
      if (open.has(id)) open.delete(id); else open.add(id);
      if ($('#fq').value) { $('#fq').value = ''; for (let p = map.get(map.get(id).p); p; p = map.get(p.p)) open.add(p.id); }
      draw();
    }
  };
  $('#fq').oninput = draw;
  const cp = $('#fcopy');
  if (cp) cp.onchange = () => {
    const p = copyFrom[+cp.value];
    if (!p) return;
    off.clear();
    for (const id of p.ids) if (map.has(id)) off.add(id);
    // ausgeblendete Ordner sichtbar machen: ihre Elternordner aufklappen
    for (const id of off) for (let q = map.get(map.get(id).p); q && q.id !== rootId; q = map.get(q.p)) open.add(q.id);
    cp.value = '';
    $('#fsave').disabled = same();
    err.innerHTML = `<span class="fokmsg">Von ${esc(p.name)} übernommen – jetzt speichern</span>`;
    draw();
  };
  $('#fsave').onclick = async () => {
    const b = $('#fsave');
    b.disabled = true;
    b.textContent = 'Speichert …';
    err.textContent = '';
    try {
      const ids = [...off].filter((id) => !offAbove(map.get(id)));
      if (opts.demo) await sleep(600); else await opts.saveHide([...person.devs.map((x) => x.id), ...(person.pre ? [person.pre.id] : [])], ids);
      startIds = ids;
      err.innerHTML = '<span class="fokmsg">Gespeichert</span>';
    } catch (e) {
      err.textContent = e.message;
      b.disabled = false;
    } finally {
      b.textContent = 'Speichern';
    }
  };
  const pd = body.querySelector('.fpredel');
  if (pd) pd.onclick = async () => {
    if (!confirm(`${person.name} entfernen?`)) return;
    try { await api('/people/remove', { id: person.pre.id }); back(); }
    catch (e) { err.textContent = e.message; }
  };
  body.querySelectorAll('.fdevs .fdel:not(.fpredel)').forEach((b) => {
    b.onclick = async () => {
      if (!confirm(`${person.name}s Gerät entfernen? Es kann dann keine Bilder mehr sehen.`)) return;
      try { await api('/devices/remove', { id: b.closest('.frow').dataset.id }); back(); }
      catch (e) { err.textContent = e.message; }
    };
  });
  draw();
}

// Testmodus: erfundene Familie
let api = auth.api;
const demoApi = async function (path) {
  const t = Date.now();
  if (path === '/devices') return { me: 'm', devices: [
    { id: 'm', name: 'Moritz', seen: t, admin: 1 },
    { id: 'o', name: 'Oma', seen: t - 3600_000 },
    { id: 'a', name: 'Mama', seen: t - 86400_000 * 2 }, { id: 'a2', name: 'Mama', seen: t - 86400_000 * 9 },
    { id: 'p', name: 'Papa', seen: t - 86400_000 },
  ] };
  if (path === '/hides') return { hides: demoHides };
  if (path === '/people') return { people: [{ id: 'pf', name: 'Felix', created: t }] };
  if (path === '/people/add') return { id: 'pn', name: arguments[1]?.name };
  return { ok: true };
};
let demoHides = [];
export function setDemoHides(h) { demoHides = h; }

// ---------------------------------------------------------------- Startbildschirm
let deferred = null;
export function installOffer() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e;
    maybeOffer();
  });
  auth.onChange(maybeOffer);
}
function maybeOffer() {
  const b = $('#install');
  if (!deferred || !auth.isDevice() || standalone() || localStorage.getItem('ba_noinstall')) { b.hidden = true; return; }
  b.hidden = false;
  $('#installgo').onclick = async () => {
    b.hidden = true;
    deferred.prompt();
    await deferred.userChoice.catch(() => {});
    deferred = null;
  };
  $('#installno').onclick = () => { b.hidden = true; localStorage.setItem('ba_noinstall', '1'); };
}
