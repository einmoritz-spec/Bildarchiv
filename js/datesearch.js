// Datumsausdrücke in der Suche: „2015“, „Juli 2015“, „Weihnachten 2019“, „Sommer 2018“,
// „14.7.2019“, „Ostern“ … Liefert eine Prüffunktion für (Jahr, Monat 0–11, Tag)
// und die übrigen Suchwörter.

const MONTHS = {
  januar: 0, jan: 0, jaenner: 0, janner: 0,
  februar: 1, feb: 1,
  marz: 2, maerz: 2, mar: 2,
  april: 3, apr: 3,
  mai: 4,
  juni: 5, jun: 5,
  juli: 6, jul: 6,
  august: 7, aug: 7,
  september: 8, sep: 8, sept: 8,
  oktober: 9, okt: 9,
  november: 10, nov: 10,
  dezember: 11, dez: 11,
};

const SEASONS = {
  fruhling: [2, 3, 4], fruehling: [2, 3, 4], fruhjahr: [2, 3, 4], fruehjahr: [2, 3, 4],
  sommer: [5, 6, 7],
  herbst: [8, 9, 10],
  winter: [11, 0, 1],
};

// Ostersonntag (Gaußsche Osterformel, gregorianisch)
const easterCache = new Map();
function easter(y) {
  if (easterCache.has(y)) return easterCache.get(y);
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31) - 1, day = ((h + l - 7 * m + 114) % 31) + 1;
  const t = Date.UTC(y, month, day);
  easterCache.set(y, t);
  return t;
}
const dayDiff = (y, m, d, t) => Math.round((Date.UTC(y, m, d) - t) / 86400000);

const HOLIDAYS = {
  weihnachten: (y, m, d) => m === 11 && d >= 24 && d <= 26,
  heiligabend: (y, m, d) => m === 11 && d === 24,
  silvester: (y, m, d) => (m === 11 && d === 31) || (m === 0 && d === 1),
  neujahr: (y, m, d) => m === 0 && d === 1,
  ostern: (y, m, d) => { const x = dayDiff(y, m, d, easter(y)); return x >= -2 && x <= 1; },
  pfingsten: (y, m, d) => { const x = dayDiff(y, m, d, easter(y)); return x >= 49 && x <= 50; },
  nikolaus: (y, m, d) => m === 11 && d === 6,
  halloween: (y, m, d) => m === 9 && d === 31,
};
// Silvester eines Jahres reicht bis in den 1. Januar des Folgejahres
const SHIFT_NEXT_JAN = new Set(['silvester']);

export function parseDate(tokens) {
  const rest = [];
  let years = null, month = null, day = null, season = null, holiday = null, hname = '';
  for (const t of tokens) {
    let m;
    if (/^(19|20)\d\d$/.test(t)) { (years ??= new Set()).add(+t); continue; }
    if ((m = /^(19|20)\d\d-(19|20)\d\d$/.exec(t))) {
      const [a, b] = t.split('-').map(Number);
      years ??= new Set();
      for (let y = Math.min(a, b); y <= Math.max(a, b); y++) years.add(y);
      continue;
    }
    if (t in MONTHS) { month = MONTHS[t]; continue; }
    if (t in SEASONS) { season = SEASONS[t]; continue; }
    if (t in HOLIDAYS) { holiday = HOLIDAYS[t]; hname = t; continue; }
    if ((m = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})?$/.exec(t))) {
      day = +m[1]; month = +m[2] - 1;
      if (m[3]) { let y = +m[3]; if (y < 100) y += y > 50 ? 1900 : 2000; (years ??= new Set()).add(y); }
      continue;
    }
    rest.push(t);
  }
  if (!years && month == null && !season && !holiday) return { test: null, rest: tokens };

  const test = (y, mo, d) => {
    if (holiday) {
      // „Silvester 2019“ umfasst auch den 1.1.2020
      const yy = SHIFT_NEXT_JAN.has(hname) && mo === 0 ? y - 1 : y;
      if (years && !years.has(yy)) return false;
      if (!holiday(y, mo, d)) return false;
    } else if (season) {
      // „Winter 2019“ = Dezember 2019 bis Februar 2020
      const yy = season[0] === 11 && mo < 2 ? y - 1 : y;
      if (years && !years.has(yy)) return false;
      if (!season.includes(mo)) return false;
    } else if (years && !years.has(y)) return false;
    if (month != null && mo !== month) return false;
    if (day != null && d !== day) return false;
    return true;
  };
  return { test, rest };
}
