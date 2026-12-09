// Einfacher Schlüssel-Wert-Speicher in IndexedDB (nur auf diesem Gerät).
const DB = 'bildarchiv';
let dbp = null;

function db() {
  if (!dbp) {
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  return dbp;
}

export async function get(key) {
  const d = await db();
  return new Promise((res, rej) => {
    const r = d.transaction('kv').objectStore('kv').get(key);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

export async function set(key, val) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction('kv', 'readwrite');
    t.objectStore('kv').put(val, key);
    t.oncomplete = () => res();
    t.onerror = () => rej(t.error);
  });
}

export async function clearAll() {
  const d = await db();
  return new Promise((res) => {
    const t = d.transaction('kv', 'readwrite');
    t.objectStore('kv').clear();
    t.oncomplete = () => res();
    t.onerror = () => res();
  });
}
