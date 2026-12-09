// Google-Anmeldung (Google Identity Services, Token-Modell).
// Der Zugangsschlüssel (gilt bei Google nur 1 Stunde) bleibt auf diesem Gerät, damit man
// sich nicht bei jedem Öffnen neu anmelden muss. Danach wird er still erneuert.
import { CLIENT_ID, SCOPES } from './config.js';

let client = null;
let token = null;
let expires = 0;
const listeners = new Set();

try {
  const saved = JSON.parse(localStorage.getItem('ba_token') || 'null');
  if (saved && saved.expires > Date.now() + 60_000) ({ token, expires } = saved);
} catch {}

export function onChange(fn) { listeners.add(fn); }
function emit() { listeners.forEach((f) => f(!!getToken())); }

export function getToken() {
  return token && Date.now() < expires - 30_000 ? token : null;
}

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
      token = r.access_token;
      expires = Date.now() + (Number(r.expires_in) || 3600) * 1000;
      localStorage.setItem('ba_token', JSON.stringify({ token, expires }));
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

export function invalidate() {
  token = null;
  expires = 0;
  localStorage.removeItem('ba_token');
  emit();
}

export function signOut() {
  const t = token;
  invalidate();
  localStorage.removeItem('ba_consented');
  localStorage.removeItem('ba_email');
  if (t && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(t, () => {});
}
