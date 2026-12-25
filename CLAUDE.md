# Bildarchiv

- Alte Geräte (z. B. iPad mit iOS 12) laden statt `js/app.js` die umgebaute Fassung `js/alt.js` und zusätzlich `css/alt.css`.
  Beide werden erzeugt, nie von Hand ändern. **Nach jeder Änderung an `js/` oder `css/app.css` neu bauen und mit einchecken:**
  `cd alt && npm install && npm run build`
- Bei jeder Veröffentlichung `V` in `sw.js` hochzählen.
