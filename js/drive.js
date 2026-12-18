// Zugriff auf die Google-Drive-API (nur lesen + versteckter App-Ordner für Favoriten).
import { ensureToken, invalidate, isDevice, isFamily, api, deviceAuth, devInfo, unpair, AuthError } from './auth.js';
import { WORKER } from './config.js';

export { AuthError };

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER = 'application/vnd.google-apps.folder';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function req(url, opts = {}, tries = 5) {
  let renewed = false;
  for (let i = 0; ; i++) {
    const t = await ensureToken();
    const r = await fetch(url, {
      ...opts,
      headers: { ...(opts.headers || {}), Authorization: `Bearer ${t}` },
    });
    if (r.status === 401) {
      invalidate();
      // freigeschaltete Geräte holen sich einfach einen neuen Schlüssel
      if (isDevice() && !renewed) { renewed = true; continue; }
      throw new AuthError('Anmeldung abgelaufen');
    }
    if ((r.status === 429 || r.status === 403 || r.status >= 500) && i < tries) {
      // 403 kann bei Drive "rate limit exceeded" bedeuten
      if (r.status === 403) {
        const body = await r.clone().json().catch(() => null);
        const reason = body?.error?.errors?.[0]?.reason || '';
        if (!/rate|limit/i.test(reason)) return r;
      }
      await sleep(400 * 2 ** i + Math.random() * 300);
      continue;
    }
    return r;
  }
}

async function json(url, opts) {
  const r = await req(url, opts);
  if (!r.ok) throw new Error(`Drive ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

function qs(o) {
  return new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined)).toString();
}

const ALL = { supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' };

export async function whoami() {
  const d = await json(`${API}/about?fields=user(emailAddress)`);
  return d.user?.emailAddress || '';
}

// --- Ordnerauswahl -------------------------------------------------------
export async function listSubfolders(parentId) {
  const out = [];
  let pageToken;
  do {
    const d = await json(`${API}/files?${qs({
      ...ALL,
      q: `'${parentId}' in parents and mimeType = '${FOLDER}' and trashed = false`,
      fields: 'nextPageToken, files(id,name)',
      orderBy: 'name',
      pageSize: 1000,
      pageToken,
    })}`);
    out.push(...d.files);
    pageToken = d.nextPageToken;
  } while (pageToken);
  return out;
}

export async function getFolder(id) {
  return json(`${API}/files/${id}?${qs({ supportsAllDrives: 'true', fields: 'id,name,mimeType' })}`);
}

// --- Verzeichnis einlesen ------------------------------------------------
const FILE_FIELDS =
  'id,name,mimeType,parents,createdTime,thumbnailLink,imageMediaMetadata(width,height,rotation,time),videoMediaMetadata(width,height,durationMillis)';
const MEDIA = `(mimeType contains 'image/' or mimeType contains 'video/')`;
export const isFolder = (f) => f.mimeType === FOLDER;
export const isMedia = (f) => /^(image|video)\//.test(f.mimeType || '');

function exifTime(s) {
  // "2019:07:14 18:22:05"
  const m = /^(\d{4}):(\d\d):(\d\d)[ T](\d\d):(\d\d):(\d\d)/.exec(s || '');
  if (!m) return NaN;
  const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
  return m[1] > '1970' ? t : NaN;
}

export function toFile(f) {
  const video = f.mimeType?.startsWith('video/');
  const md = (video ? f.videoMediaMetadata : f.imageMediaMetadata) || {};
  let w = md.width || 0, h = md.height || 0;
  if (md.rotation === 1 || md.rotation === 3) [w, h] = [h, w];
  const te = exifTime(md.time);
  const tc = Date.parse(f.createdTime) || 0;
  // t wird später mit dem Ordner abgeglichen (siehe dates.js)
  const o = { id: f.id, n: f.name, p: f.parents?.[0], t: Number.isNaN(te) ? tc : te, te: Number.isNaN(te) ? 0 : te, tc, w, h, th: f.thumbnailLink || '' };
  if (video) { o.v = 1; o.d = Math.round((+md.durationMillis || 0) / 1000); }
  return o;
}

// Liest den Ordner rootId mit allen Unterordnern ein (Ebene für Ebene,
// mehrere Ordner pro Anfrage). onBatch wird laufend mit neuen Daten aufgerufen.
export async function indexTree(rootId, onBatch) {
  const folders = [];
  const files = [];
  let level = [rootId];
  const CHUNK = 40;
  const PARALLEL = 4;

  while (level.length) {
    const next = [];
    const chunks = [];
    for (let i = 0; i < level.length; i += CHUNK) chunks.push(level.slice(i, i + CHUNK));

    let ci = 0;
    const worker = async () => {
      while (ci < chunks.length) {
        const ids = chunks[ci++];
        let pageToken;
        do {
          const d = await json(`${API}/files?${qs({
            ...ALL,
            q: `(${ids.map((id) => `'${id}' in parents`).join(' or ')}) and trashed = false and (mimeType = '${FOLDER}' or ${MEDIA})`,
            fields: `nextPageToken, files(${FILE_FIELDS})`,
            pageSize: 1000,
            pageToken,
          })}`);
          const nf = [], nfi = [];
          for (const f of d.files) {
            if (f.mimeType === FOLDER) {
              const fo = { id: f.id, n: f.name, p: f.parents?.[0] };
              nf.push(fo);
              next.push(f.id);
            } else {
              nfi.push(toFile(f));
            }
          }
          folders.push(...nf);
          files.push(...nfi);
          onBatch?.({ folders: nf, files: nfi, totalFolders: folders.length, totalFiles: files.length });
          pageToken = d.nextPageToken;
        } while (pageToken);
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    level = next;
  }
  return { folders, files };
}

// --- Änderungen seit dem letzten Einlesen ---------------------------------
export async function startToken() {
  const d = await json(`${API}/changes/startPageToken?supportsAllDrives=true`);
  return d.startPageToken;
}

// Liefert alle Änderungen seit token. Wirft {gone:true}, wenn der Token zu alt ist.
export async function changesSince(token) {
  if (isFamily()) return familyChanges(token);
  const changes = [];
  let pageToken = token;
  for (;;) {
    const r = await req(`${API}/changes?${qs({
      ...ALL,
      pageToken,
      pageSize: 1000,
      includeRemoved: 'true',
      fields: `nextPageToken,newStartPageToken,changes(removed,fileId,file(${FILE_FIELDS},trashed))`,
    })}`);
    if (r.status === 404 || r.status === 410) throw Object.assign(new Error('Token abgelaufen'), { gone: true });
    if (!r.ok) throw new Error(`Drive ${r.status}`);
    const d = await r.json();
    changes.push(...d.changes);
    if (d.newStartPageToken) return { changes, token: d.newStartPageToken };
    pageToken = d.nextPageToken;
  }
}

// Frische Vorschaulinks für alle Bilder eines Ordners (eine Anfrage statt vieler)
export async function folderThumbs(parentId) {
  const out = new Map();
  if (isFamily()) return out;
  let pageToken;
  do {
    const d = await json(`${API}/files?${qs({
      ...ALL,
      q: `'${parentId}' in parents and trashed = false and ${MEDIA}`,
      fields: 'nextPageToken, files(id,thumbnailLink)',
      pageSize: 1000,
      pageToken,
    })}`);
    for (const f of d.files) out.set(f.id, f.thumbnailLink || '');
    pageToken = d.nextPageToken;
  } while (pageToken);
  return out;
}

// Frischer Vorschaulink für eine Datei (die Links laufen nach einigen Stunden ab)
export async function freshThumb(id) {
  if (isFamily()) return '';
  const d = await json(`${API}/files/${id}?${qs({ supportsAllDrives: 'true', fields: 'thumbnailLink' })}`);
  return d.thumbnailLink || '';
}

// Originaldatei als Blob
export async function download(id) {
  if (isFamily()) {
    const f = await fetch(`${WORKER}/v/${devInfo().media}/${id}`).catch(() => null);
    if (!f?.ok) throw new Error('Download fehlgeschlagen');
    return f.blob();
  }
  const r = await req(`${API}/files/${id}?alt=media&supportsAllDrives=true`);
  if (!r.ok) throw new Error(`Download fehlgeschlagen (${r.status})`);
  return r.blob();
}

// --- Favoriten im versteckten App-Ordner ---------------------------------
const FAV_NAME = 'favoriten.json';
let favFileId = null;

export async function loadFavs() {
  if (isFamily()) return (await api('/f/favs', {})).data || null;
  const d = await json(`${API}/files?${qs({
    spaces: 'appDataFolder',
    q: `name = '${FAV_NAME}'`,
    fields: 'files(id)',
  })}`);
  if (!d.files.length) return null;
  favFileId = d.files[0].id;
  const r = await req(`${API}/files/${favFileId}?alt=media`);
  if (!r.ok) return null;
  return r.json().catch(() => null);
}

export async function saveFavs(data) {
  if (isFamily()) { await api('/f/favs', { data }); return; }
  const body = JSON.stringify(data);
  if (favFileId) {
    await json(`${UPLOAD}/files/${favFileId}?uploadType=media`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    return;
  }
  const boundary = 'ba' + Math.random().toString(36).slice(2);
  const meta = JSON.stringify({ name: FAV_NAME, parents: ['appDataFolder'] });
  const multipart =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n` +
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${boundary}--`;
  const d = await json(`${UPLOAD}/files?uploadType=multipart&fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: multipart,
  });
  favFileId = d.id;
}

// ---------------------------------------------------------------- Familiengeräte
// Änderungen kommen gefiltert vom Schlüssel-Dienst (nur Dateien aus dem Bildarchiv)
async function familyChanges(token) {
  const changes = [];
  let t = token;
  for (let i = 0; i < 200; i++) {
    const d = await api('/f/changes', { token: t });
    if (d.gone) throw Object.assign(new Error('Token abgelaufen'), { gone: true });
    changes.push(...d.changes);
    if (d.newStart) return { changes, token: d.newStart };
    t = d.next;
  }
  throw Object.assign(new Error('Zu viele Änderungen'), { gone: true });
}

// Ganzes Verzeichnis in einem Stück (Moritz' Gerät hat es vorbereitet)
export async function familyIndex() {
  let r;
  try { r = await fetch(`${WORKER}/index`, { headers: { Authorization: deviceAuth() } }); }
  catch { throw new Error('Keine Internetverbindung'); }
  if (r.status === 404) return null;
  if (r.status === 401) { unpair(); throw new AuthError('Gerät nicht mehr freigeschaltet'); }
  if (!r.ok) throw new Error(`Fehler ${r.status}`);
  return r.text();
}

// ---------------------------------------------------------------- Verwaltungsgerät
// Verzeichnis gepackt beim Schlüssel-Dienst ablegen
export async function uploadIndex(text, at, device = '') {
  const gz = await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  const r = await fetch(`${WORKER}/index`, {
    method: 'POST',
    headers: { Authorization: deviceAuth(), 'Content-Type': 'application/octet-stream', 'X-At': String(at), ...(device ? { 'X-Device': device } : {}) },
    body: gz,
  });
  if (!r.ok) throw new Error(`Verzeichnis hochladen: ${r.status}`);
}

// Ordnerliste des Bildarchivs (nur Unterschiede seit dem letzten Mal)
export async function uploadFolders(ids, prev, reset) {
  const now = new Set(ids);
  const add = reset ? [...now] : ids.filter((id) => !prev.has(id));
  const del = reset ? [] : [...prev].filter((id) => !now.has(id));
  if (!reset && !add.length && !del.length) return;
  let first = true;
  for (let i = 0; i < Math.max(add.length, del.length) || first; i += 900) {
    await api('/folders', { reset: reset && first, add: add.slice(i, i + 900), remove: del.slice(i, i + 900) });
    first = false;
  }
}
