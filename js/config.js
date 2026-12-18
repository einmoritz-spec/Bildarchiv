export const CLIENT_ID = '26982013124-hfsurr47q7lcvaijvnn1abjhcoij2q2o.apps.googleusercontent.com';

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
