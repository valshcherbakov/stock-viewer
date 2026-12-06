// Small API server that keeps the market data API keys out of the browser.
//   GET /api/status                 which data sources are live
//   GET /api/quotes?symbols=A,B     latest quotes (Finnhub)
//   GET /api/details?symbol=A       company name and 52-week range (Finnhub)
//   GET /api/history?symbol=A&range=1D|1W|1M|1Y   price history (Twelve Data)
// In production (`npm run build && npm start`) it also serves the built app.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RANGES, createCache, createRateLimiter, normalizeSymbol, parseFinnhubQuote, parseSymbolList,
  parseTwelveSeries, sampleDetails, sampleHistory, sampleQuote,
} from './lib.js';

const root = fileURLToPath(new URL('..', import.meta.url));
if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));

const FINNHUB_KEY = process.env.FINNHUB_API_KEY?.trim() || '';
const TWELVE_KEY = process.env.TWELVE_DATA_API_KEY?.trim() || '';
const PORT = Number(process.env.PORT) || 8787;

const cache = createCache();
// Free tiers: Finnhub ~60 calls/min; Twelve Data 8 calls/min and 800/day.
const finnhubLimit = createRateLimiter({ perMinute: 55 });
const twelveLimit = createRateLimiter({ perMinute: 8, perDay: 790 });

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function getJson(url, label) {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (res.status === 429) throw new HttpError(429, `${label} rate limit reached, try again in a minute`);
  if (res.status === 401 || res.status === 403) throw new HttpError(502, `${label} rejected the API key or this data needs a paid plan`);
  if (!res.ok) throw new HttpError(502, `${label} returned HTTP ${res.status}`);
  return res.json();
}

function finnhub(path, params) {
  const qs = new URLSearchParams({ ...params, token: FINNHUB_KEY });
  return finnhubLimit.run(() => getJson(`https://finnhub.io/api/v1/${path}?${qs}`, 'Finnhub'));
}

async function companyName(symbol) {
  return cache.get(`name:${symbol}`, 24 * 3_600_000, async () => {
    const p = await finnhub('stock/profile2', { symbol });
    return p?.name || symbol;
  });
}

async function quote(symbol) {
  if (!FINNHUB_KEY) return sampleQuote(symbol);
  return cache.get(`quote:${symbol}`, 30_000, async () => {
    const q = parseFinnhubQuote(symbol, await finnhub('quote', { symbol }));
    if (!q) throw new HttpError(404, `No quote found for ${symbol}`);
    const name = await companyName(symbol).catch(() => symbol);
    return { ...q, name };
  });
}

async function details(symbol) {
  if (!FINNHUB_KEY) return sampleDetails(symbol);
  return cache.get(`details:${symbol}`, 12 * 3_600_000, async () => {
    const [name, m] = await Promise.all([
      companyName(symbol).catch(() => symbol),
      finnhub('stock/metric', { symbol, metric: 'all' }).catch(() => null),
    ]);
    return { symbol, name, week52High: m?.metric?.['52WeekHigh'] ?? null, week52Low: m?.metric?.['52WeekLow'] ?? null };
  });
}

async function history(symbol, range) {
  if (!TWELVE_KEY) return sampleHistory(symbol, range);
  const cfg = RANGES[range];
  return cache.get(`history:${symbol}:${range}`, cfg.ttlMs, async () => {
    const qs = new URLSearchParams({ symbol, interval: cfg.interval, outputsize: String(cfg.outputsize), apikey: TWELVE_KEY });
    const body = await twelveLimit.run(() => getJson(`https://api.twelvedata.com/time_series?${qs}`, 'Twelve Data'));
    return parseTwelveSeries(body);
  });
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function handleApi(url, res) {
  switch (url.pathname) {
    case '/api/status':
      return send(res, 200, { quotes: FINNHUB_KEY ? 'finnhub' : 'sample', history: TWELVE_KEY ? 'twelvedata' : 'sample' });
    case '/api/quotes': {
      const symbols = parseSymbolList(url.searchParams.get('symbols'));
      if (!symbols.length) throw new HttpError(400, 'Pass ?symbols=AAPL,MSFT');
      const results = await Promise.allSettled(symbols.map(quote));
      const quotes = [];
      const errors = {};
      results.forEach((r, i) => {
        if (r.status === 'fulfilled') quotes.push(r.value);
        else errors[symbols[i]] = r.reason?.message || 'Lookup failed';
      });
      return send(res, 200, { quotes, errors, source: FINNHUB_KEY ? 'finnhub' : 'sample' });
    }
    case '/api/details': {
      const symbol = normalizeSymbol(url.searchParams.get('symbol'));
      if (!symbol) throw new HttpError(400, 'Pass a valid ?symbol=');
      return send(res, 200, await details(symbol));
    }
    case '/api/history': {
      const symbol = normalizeSymbol(url.searchParams.get('symbol'));
      const range = url.searchParams.get('range') || '1D';
      if (!symbol || !RANGES[range]) throw new HttpError(400, 'Pass ?symbol= and range=1D|1W|1M|1Y');
      const h = await history(symbol, range);
      return send(res, 200, { symbol, range, ...h, source: TWELVE_KEY ? 'twelvedata' : 'sample' });
    }
    default:
      throw new HttpError(404, 'Not found');
  }
}

const dist = join(root, 'dist');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

async function serveStatic(url, res) {
  const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
  let file = join(dist, rel);
  if (!file.startsWith(dist) || !existsSync(file) || rel === '') file = join(dist, 'index.html');
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found. Run `npm run dev` for development, or `npm run build` before `npm start`.');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (!url.pathname.startsWith('/api/')) return serveStatic(url, res);
  if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
  try {
    await handleApi(url, res);
  } catch (err) {
    send(res, err.status || 500, { error: err.message || 'Server error' });
  }
});

server.listen(PORT, () => {
  console.log(`API server on http://localhost:${PORT}`);
  console.log(`  quotes:  ${FINNHUB_KEY ? 'Finnhub' : 'sample data (set FINNHUB_API_KEY in .env)'}`);
  console.log(`  history: ${TWELVE_KEY ? 'Twelve Data' : 'sample data (set TWELVE_DATA_API_KEY in .env)'}`);
});
