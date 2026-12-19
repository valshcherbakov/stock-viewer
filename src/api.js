async function get(path) {
  const res = await fetch(path);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

export const fetchStatus = () => get('/api/status');
export const fetchQuotes = (symbols) => get(`/api/quotes?symbols=${encodeURIComponent(symbols.join(','))}`);
export const fetchDetails = (symbol) => get(`/api/details?symbol=${encodeURIComponent(symbol)}`);
export const fetchHistory = (symbol, range) =>
  get(`/api/history?symbol=${encodeURIComponent(symbol)}&range=${range}`);

async function send(path, init) {
  const res = await fetch(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

/** Stands for the site's own list (SITE_SYNC_CODE on the server): requests carry no code. */
export const SITE_LIST = 'site';
const syncHeaders = (code) => (code === SITE_LIST ? {} : { 'X-Sync-Code': code });

export const fetchSyncedList = (code) => send('/api/watchlist', { headers: syncHeaders(code) });
/** Saves the list; the answer carries the server's time stamp for it. */
export const saveSyncedList = (code, symbols) =>
  send('/api/watchlist', {
    method: 'PUT',
    headers: { ...syncHeaders(code), 'Content-Type': 'application/json' },
    body: JSON.stringify({ symbols }),
  });
export const fetchAdvice = (symbol) => get(`/api/advice?symbol=${encodeURIComponent(symbol)}`);
