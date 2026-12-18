// Anmeldung. Zwei Wege:
// 1. Freigeschaltetes Gerät (Familie und Moritz nach der Einrichtung): Der Schlüssel-Dienst
//    gibt immer wieder still einen frischen Zugangsschlüssel heraus – nie wieder anmelden.
// 2. Google direkt (nur Moritz, alter Weg): Schlüssel gilt 1 Stunde, Erneuern braucht ein Tippen.
import { CLIENT_ID, SCOPES, WORKER } from './config.js';

export class AuthError extends Error {}

let client = null;
let token = null;
let expires = 0;
let devKey = localStorage.getItem('ba_dev') || '';
let info = null;
const listeners = new Set();

try { info = JSON.parse(localStorage.getItem('ba_devinfo') || 'null'); } catch {}
// Neues Google-Projekt: alte Anmeldung gehört zum früheren Client und wird einmal verworfen
if (localStorage.getItem('ba_client') !== CLIENT_ID) {
  if (localStorage.getItem('ba_client') || localStorage.getItem('ba_token')) localStorage.removeItem('ba_token');
  localStorage.setItem('ba_client', CLIENT_ID);
}
try {
  const saved = JSON.parse(localStorage.getItem('ba_token') || 'null');
  if (saved && saved.expires > Date.now() + 60_000) ({ token, expires } = saved);
} catch {}

export function onChange(fn) { listeners.add(fn); }
function emit() { listeners.forEach((f) => f(!!getToken())); }

export function getToken() {
  return token && Date.now() < expires - 30_000 ? token : null;
}
export const isDevice = () => !!devKey;
export const isAdmin = () => !!devKey && !!info?.admin;
export const isFamily = () => !!devKey && !info?.admin;
export const devInfo = () => info || {};
// Anmeldung vorhanden (auf freigeschalteten Geräten immer – der Schlüssel kommt bei Bedarf)
export const hasAuth = () => !!devKey || !!getToken();

function keep(t, ms) {
  token = t;
  expires = Date.now() + ms;
  localStorage.setItem('ba_token', JSON.stringify({ token, expires }));
}

// Liefert einen gültigen Zugangsschlüssel (holt auf freigeschalteten Geräten still einen neuen)
export async function ensureToken() {
  const t = getToken();
  if (t) return t;
  if (!devKey || isFamily()) throw new AuthError('Nicht angemeldet');
  return refresh();
}

// ---------------------------------------------------------------- Schlüssel-Dienst
async function post(path, body, withKey = false) {
  const headers = { 'Content-Type': 'application/json' };
  if (withKey) headers.Authorization = `Device ${devKey}`;
  let r;
  try {
    r = await fetch(WORKER + path, { method: 'POST', headers, body: JSON.stringify(body || {}) });
  } catch {
    throw new Error('Keine Internetverbindung');
  }
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && withKey && devKey) { unpair(); throw new AuthError('Gerät nicht mehr freigeschaltet'); }
  if (!r.ok) throw Object.assign(new Error(d.error || `Fehler ${r.status}`), { status: r.status });
  return d;
}
export const api = (path, body) => post(path, body, true);

let inflight = null;
let badTok = '';
let timer = 0;
let lastRefresh = 0;
export const deviceAuth = () => `Device ${devKey}`;
export function refresh() {
  if (!devKey) return Promise.reject(new AuthError('Nicht freigeschaltet'));
  inflight ||= (async () => {
    try {
      const d = await post('/token', badTok ? { bad: badTok } : {}, true);
      badTok = '';
      lastRefresh = Date.now();
      // Familiengeräte bekommen keinen Google-Schlüssel – alles läuft über den Schlüssel-Dienst
      if (d.access_token) keep(d.access_token, (d.expires_in || 3000) * 1000);
      info = { name: d.name, admin: d.admin, media: d.media, rootId: d.rootId, rootName: d.rootName, idxAt: d.idxAt || 0, hideAt: d.hideAt || 0 };
      localStorage.setItem('ba_devinfo', JSON.stringify(info));
      schedule();
      emit();
      return token;
    } catch (e) {
      if (e.status === 401) { unpair(); throw new AuthError('Gerät nicht mehr freigeschaltet'); }
      throw e;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

// rechtzeitig vor Ablauf erneuern; nach dem Zurückholen aus dem Hintergrund sofort prüfen
function schedule() {
  clearTimeout(timer);
  if (!devKey || !info?.admin) return;
  timer = setTimeout(() => refresh().catch(() => {}), Math.min(3600_000, Math.max(30_000, expires - Date.now() - 5 * 60_000)));
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !devKey) return;
  if (info?.admin ? expires - Date.now() < 10 * 60_000 : Date.now() - lastRefresh > 10 * 60_000) refresh().catch(() => {});
});
if (devKey) schedule();

export function setDevice(key) {
  devKey = key;
  localStorage.setItem('ba_dev', key);
  token = null;
  expires = 0;
  navigator.storage?.persist?.().catch(() => {});
}

export function unpair() {
  devKey = '';
  info = null;
  clearTimeout(timer);
  localStorage.removeItem('ba_dev');
  localStorage.removeItem('ba_devinfo');
  invalidate();
}

// Freischalten per Code: Gerät holt sich einen Code und wartet, bis Moritz ihn eingibt
export const pairStart = () => post('/pair/start');
export async function pairPoll(id) {
  const d = await post('/pair/poll', { id });
  if (d.deviceKey) { setDevice(d.deviceKey); await refresh(); return true; }
  return false;
}

// ---------------------------------------------------------------- Google direkt
export function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => res();
    s.onerror = () => rej(new Error('Google-Anmeldung konnte nicht geladen werden'));
    document.head.appendChild(s);
  });
}

// Muss direkt aus einem Klick heraus aufgerufen werden (sonst blockiert der Browser das Fenster).
export function signIn() {
  return new Promise((res, rej) => {
    if (!client) {
      rej(new Error('Anmeldung noch nicht bereit'));
      return;
    }
    client.callback = (r) => {
      if (r.error) { rej(new Error(r.error)); return; }
      keep(r.access_token, (Number(r.expires_in) || 3600) * 1000);
      localStorage.setItem('ba_consented', '1');
      emit();
      res(token);
    };
    client.error_callback = (e) => rej(new Error(e?.type || 'Anmeldung abgebrochen'));
    client.requestAccessToken({ prompt: localStorage.getItem('ba_consented') ? '' : 'consent' });
  });
}

export async function initAuth() {
  await loadGis();
  makeClient();
}

function makeClient() {
  const hint = localStorage.getItem('ba_email') || undefined;
  client = google.accounts.oauth2.initTokenClient({
    client_id: CLIENT_ID,
    scope: SCOPES,
    login_hint: hint,
    callback: () => {},
  });
}

// E-Mail merken, damit die Erneuerung ohne Kontoauswahl durchläuft
export function setHint(email) {
  if (!email || localStorage.getItem('ba_email') === email) return;
  localStorage.setItem('ba_email', email);
  if (window.google?.accounts?.oauth2) makeClient();
}

// Einrichtung des dauerhaften Zugangs (Moritz, einmalig). Direkt aus einem Klick aufrufen.
export function setupOwner(opts) {
  return new Promise((res, rej) => {
    if (!window.google?.accounts?.oauth2) { rej(new Error('Google-Anmeldung lädt noch')); return; }
    const c = google.accounts.oauth2.initCodeClient({
      client_id: CLIENT_ID,
      scope: SCOPES,
      ux_mode: 'popup',
      login_hint: localStorage.getItem('ba_email') || undefined,
      callback: async (r) => {
        if (r.error) { rej(new Error(r.error === 'access_denied' ? 'Zugriff nicht erlaubt' : r.error)); return; }
        try {
          const d = await post('/setup', { code: r.code, ...opts }, !!devKey);
          if (d.again) { res({ again: true }); return; }
          if (d.deviceKey) setDevice(d.deviceKey);
          await refresh();
          res({ ok: true });
        } catch (e) { rej(e); }
      },
      error_callback: (e) => rej(new Error(e?.type === 'popup_closed' ? 'Fenster geschlossen' : e?.type || 'Abgebrochen')),
    });
    c.requestCode();
  });
}

export function invalidate() {
  // vom Schlüssel-Dienst: abgelehnten Schlüssel beim nächsten Holen melden
  if (token && devKey) badTok = token;
  token = null;
  expires = 0;
  localStorage.removeItem('ba_token');
  emit();
}

export async function signOut() {
  const wasDevice = !!devKey;
  if (wasDevice) {
    // eigenes Gerät beim Schlüssel-Dienst abmelden
    try { const d = await api('/devices', {}); await api('/devices/revoke', { id: d.me }); } catch {}
    unpair();
  }
  invalidate();
  localStorage.removeItem('ba_consented');
  localStorage.removeItem('ba_email');
}
