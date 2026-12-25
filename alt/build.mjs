// Baut die Fassung für alte Geräte (z. B. iPad mit iOS 12): js/alt.js und css/alt.css.
// Nach jeder Änderung an js/ oder css/app.css:  cd alt && npm install && npm run build
import { build, transform } from 'esbuild';
import postcss from 'postcss';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const at = (p) => fileURLToPath(new URL(p, import.meta.url));

await build({
  entryPoints: [at('app.js')], bundle: true, minify: true, charset: 'utf8',
  target: 'es2018', format: 'iife', outfile: at('../js/alt.js'), legalComments: 'none',
});

// Abstände (gap) in Flex-Reihen und feste Seitenverhältnisse kennt altes Safari nicht –
// dieselben Regeln noch einmal mit Außenabständen bzw. Innenabstand ausdrücken.
const css = postcss.parse(readFileSync(at('../css/app.css'), 'utf8'));
const media = (r) => (r.parent.type === 'atrule' ? r.parent.params : '');
const val = (r, prop) => { let v = null; r.each((d) => { if (d.prop === prop) v = d.value; }); return v; };
const seen = {}; // Selektor -> { display, dir, gap }
const jobs = [];
css.walkRules((r) => {
  if (r.parent.type === 'atrule' && /keyframes/.test(r.parent.name)) return;
  r.walkDecls('inset', (d) => {
    const [t, ri = t, b = t, l = ri] = d.value.split(/\s+/);
    for (const [prop, value] of [['top', t], ['right', ri], ['bottom', b], ['left', l]]) d.before({ prop, value });
    d.remove();
  });
  const ratio = val(r, 'aspect-ratio');
  if (ratio) {
    const [a, b = '1'] = ratio.split('/').map((x) => x.trim());
    r.append({ prop: 'height', value: '0' }, { prop: 'padding', value: `${+(100 * b / a).toFixed(3)}% 0 0` });
  }
  for (const sel of r.selectors) {
    const s = { ...seen[sel] };
    const old = { ...s };
    s.display = val(r, 'display') || s.display;
    s.dir = val(r, 'flex-direction') || s.dir || 'row';
    s.gap = val(r, 'gap') || s.gap;
    if (!s.gap || !/flex/.test(s.display || '')) { seen[sel] = { ...s, dir: s.dir }; continue; }
    if (s.gap === old.gap && s.dir === old.dir && s.display === old.display) continue;
    jobs.push([r, sel, s, !!old.gap && old.dir !== s.dir]);
    if (!media(r)) seen[sel] = s; // Regeln in @media gelten nicht überall
  }
});
for (const [r, sel, s, turned] of jobs.reverse()) {
  const col = s.dir.startsWith('column');
  let m = `${col ? 'margin-bottom' : 'margin-right'}: ${s.gap === '0' ? '0px' : s.gap}`;
  if (turned) m += `; ${col ? 'margin-right' : 'margin-bottom'}: 0px`;
  r.after(`${sel} > :not(:last-child) { ${m} }`);
}
const out = await transform(css.toString() + readFileSync(at('extra.css'), 'utf8'), {
  loader: 'css', target: ['safari12', 'ios12'], minify: true, charset: 'utf8', legalComments: 'none',
});
writeFileSync(at('../css/alt.css'), out.code);
