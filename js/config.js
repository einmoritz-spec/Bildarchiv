export const CLIENT_ID = '434103815158-4erpukhe9vehr6sq4rm34ignkea4srgj.apps.googleusercontent.com';

export const SCOPES = [
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.appdata',
].join(' ');

// Nach so vielen Stunden wird das Verzeichnis im Hintergrund neu eingelesen
// (Google-Vorschaulinks laufen nach einigen Stunden ab).
export const REINDEX_AFTER_H = 3;

// Schlüssel-Dienst (Cloudflare Worker, Quelltext in worker/worker.js)
export const WORKER = 'https://bildarchiv.einmoritz.workers.dev';

export const DEMO = new URLSearchParams(location.search).has('demo');
