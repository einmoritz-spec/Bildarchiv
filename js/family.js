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
  box.classList.remove('paired');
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
            box.classList.add('paired');
            navigator.vibrate?.(30);
            await sleep(1400);
            box.classList.remove('paired');
            onDone();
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
  if (auth.isAdmin()) adminView(opts); else setupView(opts);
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
  const body = $('#family .fbody');
  body.innerHTML = `
    <form class="fadd" id="fadd" autocomplete="off">
      <input id="fcode" maxlength="6" placeholder="Code" autocapitalize="characters" autocorrect="off" spellcheck="false">
      <input id="fwho" placeholder="Name" list="fnames">
      <datalist id="fnames"><option value="Oma"><option value="Mama"><option value="Papa"></datalist>
      <button class="fbtn" id="fok">Freischalten</button>
    </form>
    <div class="ferr" id="ferr"></div>
    <div class="flist" id="flist"><div class="chl">…</div></div>`;
  const err = $('#ferr');
  $('#fcode').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6); });
  $('#fadd').onsubmit = async (e) => {
    e.preventDefault();
    const code = $('#fcode').value;
    if (code.length !== 6) { err.textContent = 'Der Code hat 6 Zeichen'; $('#fcode').focus(); return; }
    $('#fok').disabled = true;
    err.textContent = '';
    try {
      await auth.api('/pair/approve', { code, name: $('#fwho').value.trim() });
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
      const d = await auth.api('/devices', {});
      box.innerHTML = d.devices.map((x) => `
        <div class="frow" data-id="${esc(x.id)}">
          <div class="fn2"><b>${esc(x.name)}</b><span>${x.id === d.me ? 'dieses Gerät' : ago(x.seen)}</span></div>
          ${x.id === d.me ? '' : `<button class="fdel" data-name="${esc(x.name)}">Entfernen</button>`}
        </div>`).join('');
      box.querySelectorAll('.fdel').forEach((b) => {
        b.onclick = async () => {
          if (!confirm(`${b.dataset.name} entfernen? Das Gerät kann dann keine Bilder mehr sehen.`)) return;
          try { await auth.api('/devices/remove', { id: b.closest('.frow').dataset.id }); list(); }
          catch (e) { err.textContent = e.message; }
        };
      });
    } catch (e) {
      box.innerHTML = `<div class="chl">${esc(e.message)}</div>`;
    }
  }
  list();
  // Ordner dieses Geräts auch für die Familie festlegen, falls noch keiner gesetzt ist
  if (opts.rootId && !auth.devInfo().rootId) auth.api('/config', { rootId: opts.rootId, rootName: opts.rootName }).catch(() => {});
}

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
