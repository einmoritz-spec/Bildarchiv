// Schlüssel-Dienst fürs Bildarchiv (Cloudflare Worker + D1).
// Hält den dauerhaften Google-Zugang von Moritz und gibt freigeschalteten Geräten
// Zugangsschlüssel. Geräte werden per 6-stelligem Code gekoppelt und können einzeln
// entfernt werden. Familiengeräte bekommen nie einen Google-Schlüssel: Verzeichnis,
// Änderungen, Vorschaubilder, Videos und die eigenen Favoriten je Gerät laufen über diesen Dienst, und er
// gibt nur Dateien aus Ordnern des Bildarchivs heraus (Liste in der Tabelle folders).

const CLIENT_ID = '26982013124-hfsurr47q7lcvaijvnn1abjhcoij2q2o.apps.googleusercontent.com';
const ORIGINS = ['https://einmoritz-spec.github.io', 'http://localhost:8000', 'http://127.0.0.1:8000'];
const DRIVE = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const GTOKEN = 'https://oauth2.googleapis.com/token';
const FOLDER = 'application/vnd.google-apps.folder';
const FILE_FIELDS =
  'id,name,mimeType,parents,createdTime,imageMediaMetadata(width,height,rotation,time),videoMediaMetadata(width,height,durationMillis)';
const PAIR_MS = 15 * 60_000;
const ABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const rand = (n) => b64u(crypto.getRandomValues(new Uint8Array(n)));
const sha = async (s) => b64u(await crypto.subtle.digest('SHA-256', enc.encode(s)));
async function hmac(key, msg) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64u(await crypto.subtle.sign('HMAC', k, enc.encode(msg))).slice(0, 22);
}
const fail = (status, msg) => Object.assign(new Error(msg), { status });

function cors(origin) {
  if (!ORIGINS.includes(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Range, X-At, X-Device',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

// ---------------------------------------------------------------- Einstellungen
async function cfg(env) {
  const r = await env.DB.prepare('SELECT k, v FROM config').all();
  const o = {};
  for (const x of r.results) o[x.k] = x.v;
  return o;
}
async function setCfg(env, obj) {
  const st = env.DB.prepare('INSERT INTO config (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v');
  await env.DB.batch(Object.entries(obj).map(([k, v]) => st.bind(k, v == null ? '' : String(v))));
}

// kurzer Zwischenspeicher pro Worker-Instanz (spart Datenbankabfragen bei Vorschaubildern)
const memo = new Map();
async function cached(key, ms, fn) {
  const m = memo.get(key);
  if (m && m.t > Date.now()) return m.v;
  const v = await fn();
  memo.set(key, { v, t: Date.now() + ms });
  return v;
}

// ---------------------------------------------------------------- Google-Zugang
let memTok = null;
// bad: Schlüssel, den Google gerade abgelehnt hat – der wird nie wieder herausgegeben
async function googleToken(env, c, minLeft = 120_000, bad = '') {
  if (memTok && memTok.t !== bad && memTok.exp > Date.now() + minLeft) return memTok;
  if (c.at && c.at !== bad && +c.at_exp > Date.now() + minLeft) return (memTok = { t: c.at, exp: +c.at_exp });
  // hat eine andere Anfrage inzwischen erneuert (oder ist die Verbindung getrennt)? Frisch nachsehen.
  const f = await cfg(env);
  if (f.at && f.at !== bad && f.at !== c.at && +f.at_exp > Date.now() + minLeft) return (memTok = { t: f.at, exp: +f.at_exp });
  if (f.broken) throw fail(503, 'Google-Verbindung getrennt – Moritz muss sie neu verbinden');
  return renewToken(env, f);
}
async function renewToken(env, c) {
  if (!c.refresh) throw fail(503, 'Noch nicht eingerichtet');
  const r = await fetch(GTOKEN, {
    method: 'POST',
    body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: c.secret, refresh_token: c.refresh, grant_type: 'refresh_token' }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (d.error === 'invalid_grant') await setCfg(env, { broken: '1' });
    throw fail(503, 'Google-Zugang abgelaufen – Moritz muss ihn neu verbinden');
  }
  memTok = { t: d.access_token, exp: Date.now() + (d.expires_in || 3600) * 1000 };
  await setCfg(env, { at: memTok.t, at_exp: memTok.exp, broken: '' });
  memo.delete('cfg');
  return memTok;
}

// Anfrage an Google mit dem gespeicherten Zugang. Lehnt Google ihn ab (401),
// wird er sofort erneuert und die Anfrage einmal wiederholt.
let lastErrAt = 0;
async function gfetch(env, c, url, headers = {}) {
  let t = await googleToken(env, c);
  let r = await fetch(url, { headers: { ...headers, Authorization: `Bearer ${t.t}` } });
  if (r.status !== 401) return r;
  t = await googleToken(env, c, 120_000, t.t);
  r = await fetch(url, { headers: { ...headers, Authorization: `Bearer ${t.t}` } });
  if (r.status === 401 && Date.now() - lastErrAt > 60_000) {
    // Grund festhalten (ohne Schlüssel), damit man es später nachlesen kann
    lastErrAt = Date.now();
    const txt = (await r.clone().text().catch(() => '')).slice(0, 300);
    await setCfg(env, { lasterr: `${new Date().toISOString()} 401 ${txt}` }).catch(() => {});
  }
  return r;
}

// ---------------------------------------------------------------- Geräte
async function newDevice(env, name, admin) {
  const id = rand(9);
  const secret = rand(24);
  const now = Date.now();
  await env.DB.prepare('INSERT INTO devices (id, name, hash, admin, created, seen, revoked) VALUES (?, ?, ?, ?, ?, ?, 0)')
    .bind(id, String(name || 'Gerät').slice(0, 40), await sha(secret), admin ? 1 : 0, now, now).run();
  return { id, key: `${id}.${secret}` };
}

async function device(req, env) {
  const m = /^Device ([\w-]+)\.([\w-]+)$/.exec(req.headers.get('Authorization') || '');
  if (!m) throw fail(401, 'Gerät nicht freigeschaltet');
  const d = await env.DB.prepare('SELECT * FROM devices WHERE id = ?').bind(m[1]).first();
  if (!d || d.revoked || d.hash !== (await sha(m[2]))) throw fail(401, 'Gerät nicht freigeschaltet');
  return d;
}
async function admin(req, env) {
  const d = await device(req, env);
  if (!d.admin) throw fail(403, 'Nur für Moritz');
  return d;
}

// ---------------------------------------------------------------- Endpunkte
// Einmalige Einrichtung: Moritz meldet sich mit Google an (Code-Verfahren),
// der dauerhafte Zugang bleibt hier. Sein Gerät wird zum Verwaltungsgerät.
async function setup(req, env) {
  const b = await req.json();
  const c = await cfg(env);
  const secret = (b.secret || '').trim() || c.secret;
  if (!secret) throw fail(400, 'Client-Secret fehlt');
  const r = await fetch(GTOKEN, {
    method: 'POST',
    body: new URLSearchParams({ code: b.code, client_id: CLIENT_ID, client_secret: secret, redirect_uri: 'postmessage', grant_type: 'authorization_code' }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw fail(400, d.error === 'invalid_client' ? 'Client-Secret stimmt nicht' : `Google: ${d.error_description || d.error || r.status}`);
  const who = await fetch(`${DRIVE}/about?fields=user(emailAddress)`, { headers: { Authorization: `Bearer ${d.access_token}` } }).then((x) => x.json()).catch(() => ({}));
  const email = who.user?.emailAddress || '';
  if (!email) throw fail(400, 'Google-Konto nicht erkannt');
  if (c.email && c.email !== email) throw fail(403, `Nur ${c.email} darf das verwalten`);

  let refresh = d.refresh_token;
  if (!refresh) {
    if (c.refresh && c.email === email && !c.broken) refresh = c.refresh;
    else {
      // Google gibt den Dauerzugang nur bei neuer Zustimmung heraus: alte Freigabe zurückziehen
      await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(d.access_token)}`, { method: 'POST' });
      return { again: true };
    }
  }
  const next = { secret, refresh, email, at: d.access_token, at_exp: Date.now() + (d.expires_in || 3600) * 1000, broken: '', media: c.media || rand(24) };
  if (b.rootId) Object.assign(next, { rootId: b.rootId, rootName: b.rootName || '' });
  await setCfg(env, next);
  memTok = null;
  memo.clear();
  // Neu verbinden von einem schon freigeschalteten Verwaltungsgerät: kein zweites Gerät anlegen
  const known = await device(req, env).catch(() => null);
  if (known?.admin) return { keep: true };
  const dev = await newDevice(env, b.name || 'Moritz', true);
  return { deviceKey: dev.key };
}

async function token(req, env) {
  const d = await device(req, env);
  const c = await cfg(env);
  if (Date.now() - d.seen > 3600_000) await env.DB.prepare('UPDATE devices SET seen = ? WHERE id = ?').bind(Date.now(), d.id).run();
  const out = {
    rootId: c.rootId || '',
    rootName: c.rootName || '',
    name: d.name,
    admin: !!d.admin,
    media: `${d.id}.${await hmac(c.media, d.id)}`,
    idxAt: +c.idx_at || 0,
    hideAt: d.admin ? 0 : (await hiddenOf(env, d.id)).at,
  };
  // nur Moritz' eigene Geräte bekommen einen Google-Schlüssel
  if (d.admin) {
    // das Gerät meldet einen Schlüssel, den Google abgelehnt hat: nicht noch einmal herausgeben
    const bad = String((await req.json().catch(() => ({}))).bad || '');
    const t = await googleToken(env, c, 10 * 60_000, bad);
    Object.assign(out, { access_token: t.t, expires_in: Math.floor((t.exp - Date.now()) / 1000) });
  }
  return out;
}

async function pairStart(env) {
  const now = Date.now();
  await env.DB.prepare('DELETE FROM pairs WHERE created < ?').bind(now - PAIR_MS).run();
  for (let i = 0; i < 20; i++) {
    // 6 Zeichen ohne Verwechslungsgefahr (kein 0/O, 1/I/L)
    const code = [...crypto.getRandomValues(new Uint32Array(6))].map((x) => ABC[x % ABC.length]).join('');
    const used = await env.DB.prepare('SELECT 1 FROM pairs WHERE code = ?').bind(code).first();
    if (used) continue;
    const id = rand(18);
    await env.DB.prepare('INSERT INTO pairs (id, code, created) VALUES (?, ?, ?)').bind(id, code, now).run();
    return { id, code, ttl: PAIR_MS };
  }
  throw fail(503, 'Bitte gleich nochmal versuchen');
}

async function pairPoll(req, env) {
  const { id } = await req.json();
  const p = await env.DB.prepare('SELECT * FROM pairs WHERE id = ?').bind(String(id || '')).first();
  if (!p || p.created < Date.now() - PAIR_MS) throw fail(410, 'Code abgelaufen');
  if (!p.dkey) return { wait: true };
  await env.DB.prepare('DELETE FROM pairs WHERE id = ?').bind(p.id).run();
  return { deviceKey: p.dkey, name: p.name };
}

async function pairApprove(req, env) {
  await admin(req, env);
  const { code, name } = await req.json();
  const p = await env.DB.prepare('SELECT * FROM pairs WHERE code = ? AND created > ? AND dkey IS NULL')
    .bind(String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), Date.now() - PAIR_MS).first();
  if (!p) throw fail(404, 'Code nicht gefunden');
  const nm = String(name || '').trim() || 'Familie';
  const dev = await newDevice(env, nm, false);
  // erst die Einstellung übernehmen, dann den Schlüssel herausgeben
  try { await inheritHide(env, dev.id, nm); }
  catch (e) { await env.DB.prepare('DELETE FROM devices WHERE id = ?').bind(dev.id).run(); throw e; }
  await env.DB.prepare('UPDATE pairs SET dkey = ?, name = ? WHERE id = ?').bind(dev.key, nm, p.id).run();
  return { ok: true };
}

async function devices(req, env) {
  const me = await admin(req, env);
  const r = await env.DB.prepare('SELECT id, name, admin, created, seen FROM devices WHERE revoked = 0 ORDER BY created').all();
  return { me: me.id, devices: r.results };
}

async function revoke(req, env) {
  await admin(req, env);
  const { id } = await req.json();
  await env.DB.prepare('UPDATE devices SET revoked = 1 WHERE id = ?').bind(String(id || '')).run();
  return { ok: true };
}

async function remove(req, env) {
  const me = await admin(req, env);
  const { id } = await req.json();
  if (id === me.id) throw fail(400, 'Das eigene Gerät kann nicht entfernt werden');
  await env.DB.prepare('DELETE FROM devices WHERE id = ?').bind(String(id || '')).run();
  await favDb(env);
  await hideDb(env);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM favs WHERE device = ?').bind(String(id || '')),
    env.DB.prepare('DELETE FROM hides WHERE device = ?').bind(String(id || '')),
  ]);
  await env.IDX.delete('index:' + String(id || ''));
  memo.delete('h:' + id);
  memo.delete('dev:' + id);
  return { ok: true };
}

async function rename(req, env) {
  await admin(req, env);
  const { id, name } = await req.json();
  await env.DB.prepare('UPDATE devices SET name = ? WHERE id = ?').bind(String(name || '').slice(0, 40), String(id || '')).run();
  return { ok: true };
}

async function setRoot(req, env) {
  await admin(req, env);
  const { rootId, rootName } = await req.json();
  if (!rootId) throw fail(400, 'Ordner fehlt');
  await setCfg(env, { rootId, rootName: rootName || '' });
  return { ok: true };
}

// ---------------------------------------------------------------- Ausgeblendete Ordner je Gerät
// Moritz legt pro Person fest, welche Ordner sie nicht sieht. ids = gewählte Ordner,
// all = dieselben samt aller Unterordner (das prüft der Dienst bei jedem Bild).
let hideTable = false;
async function hideDb(env) {
  if (hideTable) return;
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS hides (device TEXT PRIMARY KEY, ids TEXT, allids TEXT, at INTEGER)').run();
  hideTable = true;
}
async function hiddenOf(env, dev) {
  return cached('h:' + dev, 60_000, async () => {
    await hideDb(env);
    const r = await env.DB.prepare('SELECT allids, at FROM hides WHERE device = ?').bind(dev).first();
    const all = r ? JSON.parse(r.allids || '[]') : [];
    return { set: new Set(all), at: r?.at || 0 };
  });
}
// Neues Gerät einer Person, für die schon Ordner ausgeblendet sind: gleiche Einstellung.
// Quelle ist ein anderes Gerät mit demselben Namen oder die vorab angelegte Person.
// Das gekürzte Verzeichnis wird kopiert, damit das Gerät nie das ganze bekommt.
async function inheritHide(env, devId, name) {
  await hideDb(env);
  await peopleDb(env);
  const o = await env.DB.prepare('SELECT h.ids, h.allids, h.device FROM hides h JOIN devices d ON d.id = h.device WHERE lower(d.name) = lower(?) AND d.revoked = 0 AND h.device != ? AND h.ids != \'[]\' LIMIT 1').bind(name, devId).first()
    || await env.DB.prepare('SELECT h.ids, h.allids, h.device FROM hides h JOIN people p ON p.id = h.device WHERE lower(p.name) = lower(?) AND h.ids != \'[]\' LIMIT 1').bind(name).first();
  if (!o) return;
  const idx = await env.IDX.get('index:' + o.device, 'arrayBuffer');
  if (!idx) throw fail(503, 'Verzeichnis für diese Person fehlt noch – bitte gleich nochmal');
  await env.IDX.put('index:' + devId, idx);
  await env.DB.prepare('INSERT OR REPLACE INTO hides (device, ids, allids, at) VALUES (?, ?, ?, ?)').bind(devId, o.ids, o.allids, Date.now()).run();
}

// ---------------------------------------------------------------- Personen vorab anlegen
// Moritz kann eine Person (z. B. „Oma“) schon vor ihrem ersten Gerät anlegen und Ordner ausblenden.
// Ihre Einstellung liegt unter der Personen-ID in hides; ein Gerät mit diesem Namen übernimmt sie beim Freischalten.
let peopleTable = false;
async function peopleDb(env) {
  if (peopleTable) return;
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS people (id TEXT PRIMARY KEY, name TEXT, created INTEGER)').run();
  peopleTable = true;
}
async function peopleList(req, env) {
  await admin(req, env);
  await peopleDb(env);
  const r = await env.DB.prepare('SELECT id, name, created FROM people ORDER BY created').all();
  return { people: r.results };
}
async function peopleAdd(req, env) {
  await admin(req, env);
  await peopleDb(env);
  const name = String((await req.json()).name || '').trim().slice(0, 40);
  if (!name) throw fail(400, 'Name fehlt');
  const old = await env.DB.prepare('SELECT id, name FROM people WHERE lower(name) = lower(?)').bind(name).first();
  if (old) return old;
  const id = 'p' + rand(9).replace(/[^\w-]/g, '');
  await env.DB.prepare('INSERT INTO people (id, name, created) VALUES (?, ?, ?)').bind(id, name, Date.now()).run();
  return { id, name };
}
async function peopleRemove(req, env) {
  await admin(req, env);
  await peopleDb(env);
  await hideDb(env);
  const id = String((await req.json()).id || '');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM people WHERE id = ?').bind(id),
    env.DB.prepare('DELETE FROM hides WHERE device = ?').bind(id),
  ]);
  await env.IDX.delete('index:' + id);
  return { ok: true };
}
async function hideList(req, env) {
  await admin(req, env);
  await hideDb(env);
  const r = await env.DB.prepare('SELECT device, ids FROM hides').all();
  return { hides: r.results.map((x) => ({ device: x.device, ids: JSON.parse(x.ids || '[]') })) };
}
// Moritz' Gerät hat vorher für jedes dieser Geräte das gekürzte Verzeichnis abgelegt (POST /index mit X-Device)
async function setHide(req, env) {
  await admin(req, env);
  await hideDb(env);
  const b = await req.json();
  const devs = (b.devices || []).map(String).slice(0, 20);
  const ids = (b.ids || []).map(String).slice(0, 5000);
  const all = (b.all || []).map(String).slice(0, 50_000);
  const now = Date.now();
  const st = [];
  for (const d of devs) {
    st.push(env.DB.prepare('INSERT INTO hides (device, ids, allids, at) VALUES (?, ?, ?, ?) ON CONFLICT(device) DO UPDATE SET ids = excluded.ids, allids = excluded.allids, at = excluded.at')
      .bind(d, JSON.stringify(ids), JSON.stringify(all), now));
    memo.delete('h:' + d);
  }
  if (st.length) await env.DB.batch(st);
  for (const d of devs) if (!ids.length) await env.IDX.delete('index:' + d);
  return { ok: true };
}

// ---------------------------------------------------------------- Ordner des Bildarchivs
// Welche der Ordner-IDs gehören zum Bildarchiv?
async function inArchive(env, ids) {
  const out = new Set();
  const u = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < u.length; i += 90) {
    const part = u.slice(i, i + 90);
    const r = await env.DB.prepare(`SELECT id FROM folders WHERE id IN (${part.map(() => '?').join(',')})`).bind(...part).all();
    for (const x of r.results) out.add(x.id);
  }
  return out;
}
const insertFolders = (env, ids) => {
  const st = [];
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    st.push(env.DB.prepare(`INSERT OR IGNORE INTO folders (id) VALUES ${part.map(() => '(?)').join(',')}`).bind(...part));
  }
  return st;
};

// Moritz' Gerät meldet die Ordner des Bildarchivs (nur Änderungen, bei neuem Ordner alles neu)
async function setFolders(req, env) {
  await admin(req, env);
  const { reset, add = [], remove: del = [] } = await req.json();
  if (add.length + del.length > 2000) throw fail(400, 'Zu viele auf einmal');
  const st = [];
  if (reset) st.push(env.DB.prepare('DELETE FROM folders'));
  st.push(...insertFolders(env, add.map(String)));
  for (let i = 0; i < del.length; i += 90) {
    const part = del.slice(i, i + 90).map(String);
    st.push(env.DB.prepare(`DELETE FROM folders WHERE id IN (${part.map(() => '?').join(',')})`).bind(...part));
  }
  if (st.length) await env.DB.batch(st);
  memo.clear();
  return { ok: true };
}

// Verzeichnis-Abbild: Moritz' Gerät lädt es gepackt hoch, Familiengeräte holen es in einem Stück
async function putIndex(req, env) {
  await admin(req, env);
  const buf = await req.arrayBuffer();
  if (buf.byteLength > 24 * 1024 * 1024) throw fail(413, 'Verzeichnis zu groß');
  // mit X-Device: gekürztes Verzeichnis für Geräte mit ausgeblendeten Ordnern –
  // einmal hochgeladen, für alle Geräte (kommagetrennt) einer Person abgelegt
  const devs = (req.headers.get('X-Device') || '').split(',').map((d) => d.replace(/[^\w-]/g, '')).filter(Boolean).slice(0, 20);
  if (devs.length) { await Promise.all(devs.map((d) => env.IDX.put('index:' + d, buf))); return { ok: true }; }
  await env.IDX.put('index', buf);
  await setCfg(env, { idx_at: +req.headers.get('X-At') || Date.now() });
  return { ok: true };
}
async function getIndex(req, env) {
  const d = await device(req, env);
  const h = d.admin ? null : await hiddenOf(env, d.id);
  // Gerät mit ausgeblendeten Ordnern bekommt nur sein gekürztes Verzeichnis – nie das ganze
  if (h?.set.size) {
    const v = await env.IDX.get('index:' + d.id, 'stream');
    if (!v) throw fail(404, 'Noch kein Verzeichnis');
    return new Response(v, {
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Encoding': 'gzip', 'Cache-Control': 'no-store' },
      encodeBody: 'manual',
    });
  }
  const v = await env.IDX.get('index', 'stream');
  if (!v) throw fail(404, 'Noch kein Verzeichnis');
  return new Response(v, {
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Encoding': 'gzip', 'Cache-Control': 'no-store' },
    encodeBody: 'manual',
  });
}

// Änderungen seit dem letzten Stand – nur aus dem Bildarchiv, alles andere nur als „weg“
async function changes(req, env) {
  const dev = await device(req, env);
  const { token: pageToken } = await req.json();
  const c = await cfg(env);
  const q = new URLSearchParams({
    pageToken: String(pageToken || ''), pageSize: '300', includeRemoved: 'true', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
    fields: `nextPageToken,newStartPageToken,changes(removed,fileId,file(${FILE_FIELDS},trashed))`,
  });
  const r = await gfetch(env, c, `${DRIVE}/changes?${q}`);
  if (r.status === 404 || r.status === 410) return { gone: true };
  if (!r.ok) throw fail(502, `Drive ${r.status}`);
  const d = await r.json();
  // Ordnerliste fehlt noch (Moritz' Gerät hat sie nicht gemeldet): lieber nichts liefern als falsch filtern
  if (!(await cached('anyFolder', 60_000, () => env.DB.prepare('SELECT 1 AS x FROM folders LIMIT 1').first()))) throw fail(503, 'Noch nicht vorbereitet');
  const ok = await inArchive(env, d.changes.map((x) => x.file?.parents?.[0]));
  // neue Unterordner (auch verschachtelte) gehören dazu
  const fresh = [];
  for (let again = true; again;) {
    again = false;
    for (const x of d.changes) {
      const f = x.file;
      if (f && !f.trashed && f.mimeType === FOLDER && !ok.has(f.id) && ok.has(f.parents?.[0])) { ok.add(f.id); fresh.push(f.id); again = true; }
    }
  }
  if (fresh.length) await env.DB.batch(insertFolders(env, fresh));
  // ausgeblendete Ordner dieses Geräts: neue Unterordner darin bleiben auch ausgeblendet
  const hid = dev.admin ? new Set() : (await hiddenOf(env, dev.id)).set;
  if (hid.size) {
    let grew = false;
    for (let again = true; again;) {
      again = false;
      for (const x of d.changes) {
        const f = x.file;
        if (f && f.mimeType === FOLDER && !hid.has(f.id) && hid.has(f.parents?.[0])) { hid.add(f.id); grew = again = true; }
      }
    }
    if (grew) await env.DB.prepare('UPDATE hides SET allids = ? WHERE device = ?').bind(JSON.stringify([...hid]), dev.id).run();
  }
  const out = d.changes.map((x) => (!x.removed && x.file && ok.has(x.file.parents?.[0]) && !hid.has(x.file.parents?.[0]) && !hid.has(x.file.id)
    ? x : { removed: true, fileId: x.fileId }));
  return { changes: out, next: d.nextPageToken || '', newStart: d.newStartPageToken || '' };
}

// Favoriten: jedes Familiengerät hat seine eigene Liste (Tabelle favs).
// Moritz' eigene Liste bleibt als Datei im versteckten App-Ordner seines Drive.
let favTable = false;
async function favDb(env) {
  if (favTable) return;
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS favs (device TEXT PRIMARY KEY, at INTEGER, ids TEXT)').run();
  favTable = true;
}
async function favs(req, env) {
  const d = await device(req, env);
  const b = await req.json();
  if (d.admin) return driveFavs(env, b);
  await favDb(env);
  if (!b.data) {
    const r = await env.DB.prepare('SELECT at, ids FROM favs WHERE device = ?').bind(d.id).first();
    return { data: r ? { at: r.at, ids: JSON.parse(r.ids || '[]') } : null };
  }
  const ids = Array.isArray(b.data.ids) ? b.data.ids.map(String).slice(0, 20_000) : [];
  await env.DB.prepare('INSERT INTO favs (device, at, ids) VALUES (?, ?, ?) ON CONFLICT(device) DO UPDATE SET at = excluded.at, ids = excluded.ids')
    .bind(d.id, +b.data.at || Date.now(), JSON.stringify(ids)).run();
  return { ok: true };
}
// Nur für Moritz: die Favoriten aller Familiengeräte (zum Umschalten im Reiter Favoriten)
async function allFavs(req, env) {
  await admin(req, env);
  await favDb(env);
  const r = await env.DB.prepare('SELECT d.id, d.name, f.ids FROM favs f JOIN devices d ON d.id = f.device WHERE d.revoked = 0 AND d.admin = 0 ORDER BY d.created').all();
  return { lists: r.results.map((x) => ({ id: x.id, name: x.name, ids: JSON.parse(x.ids || '[]') })).filter((x) => x.ids.length) };
}

async function driveFavs(env, b) {
  const t = await googleToken(env, await cfg(env));
  const H = { Authorization: `Bearer ${t.t}` };
  const l = await fetch(`${DRIVE}/files?spaces=appDataFolder&fields=files(id)&q=${encodeURIComponent("name = 'favoriten.json'")}`, { headers: H }).then((x) => x.json());
  const id = l.files?.[0]?.id;
  if (!b.data) {
    if (!id) return { data: null };
    const r = await fetch(`${DRIVE}/files/${id}?alt=media`, { headers: H });
    return { data: r.ok ? await r.json().catch(() => null) : null };
  }
  const ids = Array.isArray(b.data.ids) ? b.data.ids.map(String).slice(0, 100_000) : [];
  const body = JSON.stringify({ at: +b.data.at || Date.now(), ids });
  if (id) {
    const r = await fetch(`${UPLOAD}/files/${id}?uploadType=media`, { method: 'PATCH', headers: { ...H, 'Content-Type': 'application/json' }, body });
    if (!r.ok) throw fail(502, 'Favoriten nicht gespeichert');
    return { ok: true };
  }
  const bd = 'ba' + rand(9);
  const meta = JSON.stringify({ name: 'favoriten.json', parents: ['appDataFolder'] });
  const r = await fetch(`${UPLOAD}/files?uploadType=multipart&fields=id`, {
    method: 'POST',
    headers: { ...H, 'Content-Type': `multipart/related; boundary=${bd}` },
    body: `--${bd}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${bd}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${bd}--`,
  });
  if (!r.ok) throw fail(502, 'Favoriten nicht gespeichert');
  return { ok: true };
}

// ---------------------------------------------------------------- Bilder und Videos
// Adresse: /t/<Geräte-ID>.<Signatur>/<Datei-ID>/<Größe>  bzw.  /v/<Geräte-ID>.<Signatur>/<Datei-ID>
async function mediaAuth(env, s) {
  const [id, sig] = String(s || '').split('.');
  const c = await cached('cfg', 60_000, () => cfg(env));
  if (!c.media || !id || sig !== (await hmac(c.media, id))) throw fail(401, '');
  const d = await cached('dev:' + id, 60_000, () => env.DB.prepare('SELECT revoked, admin FROM devices WHERE id = ?').bind(id).first());
  if (!d || d.revoked) throw fail(401, '');
  return { c, admin: !!d.admin, id };
}
// Familiengeräte: nur Dateien, deren Ordner zum Bildarchiv gehört
async function checkParent(env, parent, dev) {
  const ok = await cached('f:' + parent, 300_000, async () => (await inArchive(env, [parent])).has(parent));
  if (!ok) throw fail(403, '');
  if (dev && (await hiddenOf(env, dev)).set.has(parent)) throw fail(403, '');
}

async function thumb(p, env) {
  const [, , a, fid, sz] = p.split('/');
  const { c, admin: adm, id: dev } = await mediaAuth(env, a);
  if (!/^[\w-]+$/.test(fid || '')) throw fail(400, '');
  const size = Math.min(2560, Math.max(50, +sz || 400));
  const m = await gfetch(env, c, `${DRIVE}/files/${fid}?fields=thumbnailLink,parents&supportsAllDrives=true`);
  if (!m.ok) return new Response(null, { status: m.status === 404 ? 404 : 502 });
  const meta = await m.json();
  if (!adm) await checkParent(env, meta.parents?.[0], dev);
  const link = meta.thumbnailLink;
  if (!link) return new Response(null, { status: 404 });
  const u = link.replace(/=s\d+(-[\w-]*)?$/, '') + '=s' + size;
  const t = await googleToken(env, c);
  let r = await fetch(u, { headers: { Authorization: `Bearer ${t.t}` } });
  if (!r.ok) r = await fetch(u);
  if (!r.ok) return new Response(null, { status: 502 });
  return new Response(r.body, {
    headers: { 'Content-Type': r.headers.get('Content-Type') || 'image/jpeg', 'Cache-Control': 'private, max-age=2592000, immutable' },
  });
}

async function video(req, p, env) {
  const [, , a, fid] = p.split('/');
  const { c, admin: adm, id: dev } = await mediaAuth(env, a);
  if (!/^[\w-]+$/.test(fid || '')) throw fail(400, '');
  if (!adm) {
    const parent = await cached('p:' + fid, 600_000, async () => {
      const m = await gfetch(env, c, `${DRIVE}/files/${fid}?fields=parents&supportsAllDrives=true`);
      return m.ok ? (await m.json()).parents?.[0] || '' : '';
    });
    await checkParent(env, parent, dev);
  }
  const range = req.headers.get('Range');
  const r = await gfetch(env, c, `${DRIVE}/files/${fid}?alt=media&supportsAllDrives=true`, range ? { Range: range } : {});
  const out = new Headers({ 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600' });
  for (const k of ['Content-Type', 'Content-Length', 'Content-Range', 'ETag', 'Last-Modified']) {
    const v = r.headers.get(k);
    if (v) out.set(k, v);
  }
  return new Response(r.body, { status: r.status, headers: out });
}

// ---------------------------------------------------------------- Verteiler
// ---------------------------------------------------------------- Geschenk
// Freischalt-Bildschirm: Beim Auspacken kommen zufällige Weihnachtsbilder aus diesen Ordnern heraus
// (2000-Weihnachten, Fotos 2003/12Weihnachten, Fotos 2006/12-Weihnachten). Es gelten dieselben
// Regeln wie überall: nur Ordner des Bildarchivs, nichts, was für das Gerät ausgeblendet ist.
const GIFT_FOLDERS = ['1bwZrDs-2O0mmp_K5QMHW2NHVjpMBk2gg', '1t6CdvipRlzaRO5LiT2ayFtw87IeKBodC', '1XsDwERj0AAsfmtarAXiZsrFtsNvGMepf'];
async function gift(req, env) {
  const d = await device(req, env);
  const c = await cfg(env);
  const hidden = d.admin ? new Set() : (await hiddenOf(env, d.id)).set;
  const ok = await inArchive(env, GIFT_FOLDERS);
  const lists = [];
  for (const f of GIFT_FOLDERS) {
    if (!ok.has(f) || hidden.has(f)) continue;
    const ids = await cached('gift:' + f, 3600_000, async () => {
      const q = encodeURIComponent(`'${f}' in parents and mimeType contains 'image/' and trashed = false`);
      const r = await gfetch(env, c, `${DRIVE}/files?q=${q}&fields=files(id)&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true`);
      if (!r.ok) throw fail(502, 'Drive');
      return ((await r.json()).files || []).map((x) => x.id);
    }).catch(() => []);
    if (ids.length) lists.push([...ids]);
  }
  // reihum aus jedem Ordner ein zufälliges Bild, bis sieben zusammen sind
  const out = [];
  while (out.length < 7 && lists.some((l) => l.length)) {
    for (const l of lists) if (out.length < 7 && l.length) out.push(l.splice(Math.floor(Math.random() * l.length), 1)[0]);
  }
  return { ids: out };
}

const ROUTES = {
  'POST /setup': setup,
  'POST /token': token,
  'POST /pair/start': (req, env) => pairStart(env),
  'POST /pair/poll': pairPoll,
  'POST /pair/approve': pairApprove,
  'POST /devices': devices,
  'POST /devices/revoke': revoke,
  'POST /devices/rename': rename,
  'POST /devices/remove': remove,
  'POST /folders': setFolders,
  'POST /index': putIndex,
  'POST /f/changes': changes,
  'POST /f/favs': favs,
  'POST /f/allfavs': allFavs,
  'POST /hides': hideList,
  'POST /hides/set': setHide,
  'POST /people': peopleList,
  'POST /people/add': peopleAdd,
  'POST /people/remove': peopleRemove,
  'POST /config': setRoot,
  'POST /gift': gift,
  'GET /': async (req, env) => {
    const c = await cfg(env);
    return { ok: true, ready: !!c.refresh && !c.broken, broken: !!c.broken };
  },
};

export default {
  async fetch(req, env) {
    const h = cors(req.headers.get('Origin') || '');
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
    const p = new URL(req.url).pathname;
    try {
      let res;
      if (req.method === 'GET' && p.startsWith('/t/')) res = await thumb(p, env);
      else if (req.method === 'GET' && p.startsWith('/v/')) res = await video(req, p, env);
      else if (req.method === 'GET' && p === '/index') res = await getIndex(req, env);
      else {
        const fn = ROUTES[`${req.method} ${p}`];
        if (!fn) throw fail(404, 'Unbekannt');
        res = Response.json(await fn(req, env), { headers: { 'Cache-Control': 'no-store' } });
      }
      for (const [k, v] of Object.entries(h)) res.headers.set(k, v);
      return res;
    } catch (e) {
      return Response.json({ error: e.message || 'Fehler' }, { status: e.status || 500, headers: { ...h, 'Cache-Control': 'no-store' } });
    }
  },
};
