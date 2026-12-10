// Aufnahmedatum festlegen. Die Uhr mancher Kameras war falsch gestellt (z. B. 2094 statt 2004),
// deshalb ist der Ordner maßgeblich: Steht im Ordnerpfad ein Jahr, muss das Datum dazu passen.

const MONTHS = ['januar', 'februar', 'marz', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'dezember'];
const SHORT = ['jan', 'feb', 'mar', 'apr', 'mai', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dez'];
const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

const MIN_YEAR = 1950;
const maxYear = () => new Date().getFullYear() + 1;

// Jahr und ggf. Monat aus einem Ordnernamen („2004“, „2004-07 Urlaub“, „Juli 2004“, „07.2004“)
export function folderDate(name) {
  const n = norm(name);
  let y = null, m = null, x;
  const ym = /(?:^|\D)((?:19|20)\d\d)[-_. ](0?[1-9]|1[0-2])(?!\d)/.exec(n);
  const my = /(?:^|\D)(0?[1-9]|1[0-2])[-_.]((?:19|20)\d\d)(?!\d)/.exec(n);
  if (ym) { y = +ym[1]; m = +ym[2] - 1; }
  else if (my) { y = +my[2]; m = +my[1] - 1; }
  else if ((x = /(?:^|\D)((?:19|20)\d\d)(?!\d)/.exec(n))) y = +x[1];
  if (y != null && (y < MIN_YEAR || y > maxYear())) { y = null; m = null; }
  if (m == null) {
    for (let i = 0; i < 12; i++) {
      if (new RegExp(`(^|[^a-z])(${MONTHS[i]}|${SHORT[i]})([^a-z]|$)`).test(n)) { m = i; break; }
    }
  }
  return { y, m };
}

const plausible = (t) => {
  if (!t) return false;
  const y = new Date(t).getFullYear();
  return y >= MIN_YEAR && t <= Date.now() + 86400000;
};

// te = Datum aus der Datei, tc = Hochladedatum, fy/fm = Jahr/Monat laut Ordner.
// Ein echtes Kameradatum gewinnt (Ordner wie „Fotos 2013“ enthalten oft ältere Bilder).
// Der Ordner greift nur, wenn das Datum unmöglich ist (Zukunft, vor 1950) oder nach
// zurückgesetzter Kamera-Uhr aussieht (1./2. Januar eines ganz anderen Jahres).
export function pickTime(te, tc, fy, fm) {
  const okE = plausible(te), okC = plausible(tc);
  if (fy == null) return okE ? te : okC ? tc : te || tc || 0;
  const e = te ? new Date(te) : null;
  const reset = e && e.getMonth() === 0 && e.getDate() <= 2 && Math.abs(e.getFullYear() - fy) > 1;
  if (okE && !reset) return te;
  // ohne Kameradatum: Hochladedatum nur, wenn es zum Ordnerjahr passt
  if (!te && okC && Math.abs(new Date(tc).getFullYear() - fy) <= 1) return tc;
  // Jahr (und ggf. Monat) vom Ordner, Tag und Uhrzeit aus der Datei
  const month = fm ?? (e && !reset ? e.getMonth() : 0);
  const days = new Date(fy, month + 1, 0).getDate();
  const day = e && !reset && (fm == null || e.getMonth() === fm) ? Math.min(e.getDate(), days) : 1;
  return new Date(fy, month, day, e ? e.getHours() : 12, e ? e.getMinutes() : 0).getTime();
}
