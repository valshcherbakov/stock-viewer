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
