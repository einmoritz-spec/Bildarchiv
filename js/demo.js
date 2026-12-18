// Testdaten (Aufruf mit ?demo): 80.000 erfundene Bilder in verschachtelten Ordnern.
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pick = (a) => a[Math.floor(rnd() * a.length)];

const EVENTS = ['Urlaub Italien', 'Geburtstag', 'Weihnachten', 'Ostern', 'Wandern Harz', 'Ostsee', 'Hochzeit Lea & Tom',
  'Schulgarten', 'Konzert', 'Herbstspaziergang', 'Silvester', 'Städtetrip Prag', 'Zelten', 'Umzug', 'Garten',
  'Fahrradtour', 'Weimar', 'Erfurt Krämerbrücke', 'Familienfeier', 'Skiurlaub', 'Flohmarkt', 'Kirmes', 'Spieleabend'];
const SUB = ['Handy', 'Kamera', 'Ausgewählt', 'Panorama'];
const RATIOS = [[4, 3], [3, 4], [3, 2], [2, 3], [16, 9], [1, 1], [9, 16]];

export function demoIndex() {
  const folders = [];
  const files = [];
  let fid = 0, iid = 0;
  const rootId = 'root-demo';
  const add = (n, p) => { const id = 'f' + fid++; folders.push({ id, n, p }); return id; };
  const years = [];
  for (let y = 2009; y <= 2026; y++) years.push([y, add(String(y), rootId)]);
  const TARGET = 80000;
  const perYear = TARGET / years.length;
  for (const [y, yid] of years) {
    let left = Math.round(perYear * (0.6 + rnd() * 0.8));
    const nEv = 6 + Math.floor(rnd() * 10);
    for (let e = 0; e < nEv && left > 0; e++) {
      const m = 1 + Math.floor(rnd() * 12);
      const ev = add(`${y}-${String(m).padStart(2, '0')} ${pick(EVENTS)}`, yid);
      const targets = [ev];
      if (rnd() < 0.35) targets.push(add(pick(SUB), ev));
      const cnt = e === nEv - 1 ? left : Math.min(left, Math.floor(perYear / nEv * (0.3 + rnd() * 1.4)));
      left -= cnt;
      const t0 = new Date(y, m - 1, 1 + Math.floor(rnd() * 25), 9).getTime();
      for (let k = 0; k < cnt; k++) {
        const [w, h] = pick(RATIOS);
        files.push({
          id: 'i' + iid,
          n: `IMG_${String(1000 + (iid % 9000)).padStart(4, '0')}.JPG`,
          p: pick(targets),
          t: t0 + k * 47_000 + Math.floor(rnd() * 3_600_000 * 24 * 3),
          w: w * 1000, h: h * 1000,
          th: 'demo',
          hue: Math.floor(rnd() * 360),
          ...(iid % 37 === 0 ? { v: 1, d: 4 + Math.floor(rnd() * 150) } : {}),
        });
        iid++;
      }
    }
  }
  // auch einzelne Bilder direkt im Jahresordner
  return { rootId, rootName: 'Fotos', folders, files };
}

const JPG = new URLSearchParams(location.search).get('demo') === 'jpg';
export function demoThumb(it, size) {
  if (JPG) return `_demoimg/${it.hue % 24}_${it.w / 1000}x${it.h / 1000}.jpg?s=${size}&id=${it.id}`;
  const w = it.w >= it.h ? size : Math.round(size * it.w / it.h);
  const h = it.h >= it.w ? size : Math.round(size * it.h / it.w);
  const a = it.hue, b = (a + 40) % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><linearGradient id="g" x2="1" y2="1"><stop offset="0" stop-color="hsl(${a},45%,52%)"/><stop offset="1" stop-color="hsl(${b},50%,28%)"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><circle cx="${w * 0.7}" cy="${h * 0.3}" r="${Math.min(w, h) * 0.12}" fill="hsla(${(a + 180) % 360},70%,85%,.55)"/><path d="M0 ${h * 0.78} Q${w * 0.3} ${h * 0.55} ${w * 0.55} ${h * 0.72} T${w} ${h * 0.62} V${h} H0Z" fill="hsla(${b},40%,15%,.6)"/></svg>`;
  return 'data:image/svg+xml,' + encodeURIComponent(svg);
}
