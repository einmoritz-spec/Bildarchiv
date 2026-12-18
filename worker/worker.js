// Schlüssel-Dienst fürs Bildarchiv (Cloudflare Worker + D1).
// Hält den dauerhaften Google-Zugang von Moritz und gibt freigeschalteten Geräten
// kurzlebige Zugangsschlüssel. Geräte werden per 6-stelligem Code gekoppelt und
// können einzeln gesperrt werden. Außerdem: Vorschaubilder und Videos ohne Google-Konto.

const CLIENT_ID = '434103815158-4erpukhe9vehr6sq4rm34ignkea4srgj.apps.googleusercontent.com';
const ORIGINS = ['https://einmoritz-spec.github.io', 'http://localhost:8000', 'http://127.0.0.1:8000'];
const DRIVE = 'https://www.googleapis.com/drive/v3';
const GTOKEN = 'https://oauth2.googleapis.com/token';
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
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Range',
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
async function googleToken(env, c, minLeft = 120_000) {
  if (memTok && memTok.exp > Date.now() + minLeft) return memTok;
  if (c.at && +c.at_exp > Date.now() + minLeft) return (memTok = { t: c.at, exp: +c.at_exp });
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
  return memTok;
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
  const dev = await newDevice(env, b.name || 'Moritz', true);
  return { deviceKey: dev.key };
}

async function token(req, env) {
  const d = await device(req, env);
  const c = await cfg(env);
  const t = await googleToken(env, c, 10 * 60_000);
  if (Date.now() - d.seen > 3600_000) await env.DB.prepare('UPDATE devices SET seen = ? WHERE id = ?').bind(Date.now(), d.id).run();
  return {
    access_token: t.t,
    expires_at: t.exp,
    expires_in: Math.floor((t.exp - Date.now()) / 1000),
    rootId: c.rootId || '',
    rootName: c.rootName || '',
    name: d.name,
    admin: !!d.admin,
    media: `${d.id}.${await hmac(c.media, d.id)}`,
  };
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

// ---------------------------------------------------------------- Bilder und Videos
// Adresse: /t/<Geräte-ID>.<Signatur>/<Datei-ID>/<Größe>  bzw.  /v/<Geräte-ID>.<Signatur>/<Datei-ID>
async function mediaAuth(env, s) {
  const [id, sig] = String(s || '').split('.');
  const c = await cached('cfg', 60_000, () => cfg(env));
  if (!c.media || !id || sig !== (await hmac(c.media, id))) throw fail(401, '');
  const d = await cached('dev:' + id, 60_000, () => env.DB.prepare('SELECT revoked FROM devices WHERE id = ?').bind(id).first());
  if (!d || d.revoked) throw fail(401, '');
  return c;
}

async function thumb(p, env) {
  const [, , a, fid, sz] = p.split('/');
  const c = await mediaAuth(env, a);
  if (!/^[\w-]+$/.test(fid || '')) throw fail(400, '');
  const size = Math.min(2560, Math.max(50, +sz || 400));
  const t = await googleToken(env, c);
  const auth = { Authorization: `Bearer ${t.t}` };
  const m = await fetch(`${DRIVE}/files/${fid}?fields=thumbnailLink&supportsAllDrives=true`, { headers: auth });
  if (!m.ok) return new Response(null, { status: m.status === 404 ? 404 : 502 });
  const link = (await m.json()).thumbnailLink;
  if (!link) return new Response(null, { status: 404 });
  const u = link.replace(/=s\d+(-[\w-]*)?$/, '') + '=s' + size;
  let r = await fetch(u, { headers: auth });
  if (!r.ok) r = await fetch(u);
  if (!r.ok) return new Response(null, { status: 502 });
  return new Response(r.body, {
    headers: { 'Content-Type': r.headers.get('Content-Type') || 'image/jpeg', 'Cache-Control': 'private, max-age=2592000, immutable' },
  });
}

async function video(req, p, env) {
  const [, , a, fid] = p.split('/');
  const c = await mediaAuth(env, a);
  if (!/^[\w-]+$/.test(fid || '')) throw fail(400, '');
  const t = await googleToken(env, c);
  const h = { Authorization: `Bearer ${t.t}` };
  const range = req.headers.get('Range');
  if (range) h.Range = range;
  const r = await fetch(`${DRIVE}/files/${fid}?alt=media&supportsAllDrives=true`, { headers: h });
  const out = new Headers({ 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600' });
  for (const k of ['Content-Type', 'Content-Length', 'Content-Range', 'ETag', 'Last-Modified']) {
    const v = r.headers.get(k);
    if (v) out.set(k, v);
  }
  return new Response(r.body, { status: r.status, headers: out });
}

// ---------------------------------------------------------------- Verteiler
const ROUTES = {
  'POST /setup': setup,
  'POST /token': token,
  'POST /pair/start': (req, env) => pairStart(env),
  'POST /pair/poll': pairPoll,
  'POST /pair/approve': pairApprove,
  'POST /devices': devices,
  'POST /devices/revoke': revoke,
  'POST /devices/rename': rename,
  'POST /config': setRoot,
  'GET /': async (req, env) => {
    const c = await cfg(env);
    return { ok: true, ready: !!c.refresh && !c.broken };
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
