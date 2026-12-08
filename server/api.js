// Market data API, written as a web-standard handler so the same code runs in
// the local Node server (server/index.js) and as a Vercel Function (api/index.js).
//   GET /api/status                 which data sources are set up, plus a live connection check
//   GET /api/quotes?symbols=A,B     latest quotes (Finnhub)
//   GET /api/details?symbol=A       company name and 52-week range (Finnhub)
//   GET /api/history?symbol=A&range=1D|1W|1M|1Y   price history (Twelve Data)
//   GET /api/advice?symbol=A       rule-based buy/hold/sell read (trend, RSI, 52-week range)
//   GET|PUT /api/watchlist          synced watchlist for the X-Sync-Code header (Upstash Redis)
//   GET /api/ask?q=apple            spoken-style answer for one stock: price + adviser (for Siri / Shortcuts)
//   GET /api/brief?style=speech|text   watchlist brief for the X-Sync-Code list (for Siri / Shortcuts)
//   GET /api/warm                   weekday-morning cron: pre-loads adviser data for lists that use the brief
// API keys come from FINNHUB_API_KEY and TWELVE_DATA_API_KEY and never reach the browser.

import {
  ADVICE_SERIES, RANGES, computeSignals, normalizeSyncCode, parseSavedWatchlist, syncKey, createCache, createRateLimiter, normalizeSymbol, parseFinnhubQuote, parseSymbolList,
  parseTwelveSeries, SAMPLE_NAMES, sampleDaily, sampleDetails, sampleHistory, sampleQuote,
} from './lib.js';
import {
  BRIEF_ADVICE_LIMIT, DEFAULT_BRIEF_SYMBOLS, buildBrief, nyDate, formatAskAnswer, parseSpokenQuery, pickSearchResult,
} from './assistant.js';

const keys = () => ({
  finnhub: process.env.FINNHUB_API_KEY?.trim() || '',
  twelve: process.env.TWELVE_DATA_API_KEY?.trim() || '',
});

// Upstash Redis (Vercel Marketplace) for syncing the watchlist between devices.
// The Vercel integration sets KV_REST_API_*; a manual setup uses UPSTASH_REDIS_REST_*.
// SYNC_MEMORY_STORE=1 keeps lists in memory instead: local testing only.
const redisConfig = () => {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
  return url && token ? { url: url.replace(/\/$/, ''), token } : null;
};
const memoryStore = new Map();
const syncAvailable = () => Boolean(redisConfig()) || process.env.SYNC_MEMORY_STORE === '1';

async function redis(command) {
  const cfg = redisConfig();
  if (!cfg) {
    const [op, key, ...rest] = command;
    if (op === 'GET') return memoryStore.get(key) ?? null;
    if (op === 'SADD') {
      const set = memoryStore.get(key) instanceof Set ? memoryStore.get(key) : new Set();
      rest.forEach((m) => set.add(m));
      memoryStore.set(key, set);
      return rest.length;
    }
    if (op === 'SMEMBERS') return [...(memoryStore.get(key) ?? [])];
    if (op === 'EXPIRE') return 1;
    memoryStore.set(key, rest[0]);
    return 'OK';
  }
  const res = await fetch(cfg.url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) throw new HttpError(502, `Sync database error: ${body.error || `HTTP ${res.status}`}`);
  return body.result;
}

const LIST_TTL_SECONDS = 400 * 24 * 3600; // a list unused for ~13 months is dropped

async function watchlistRoute(request) {
  if (!syncAvailable()) throw new HttpError(501, 'Sync is not set up: connect an Upstash Redis database in Vercel');
  const code = normalizeSyncCode(request.headers.get('x-sync-code'));
  if (!code) throw new HttpError(400, 'Missing or invalid sync code');
  const key = await syncKey(code);
  if (request.method === 'GET') {
    const raw = await redis(['GET', key]);
    return json(200, raw ? JSON.parse(raw) : { symbols: null, updatedAt: 0 });
  }
  if (request.method === 'PUT') {
    const saved = parseSavedWatchlist(await request.json().catch(() => null));
    if (!saved) throw new HttpError(400, 'Body must be {"symbols":[...],"updatedAt":<ms>}');
    await redis(['SET', key, JSON.stringify(saved), 'EX', String(LIST_TTL_SECONDS)]);
    return json(200, saved);
  }
  throw new HttpError(405, 'Method not allowed');
}

// Caches and limiters live per process (per warm instance on Vercel).
const cache = createCache();
// Free tiers: Finnhub ~60 calls/min; Twelve Data 8 calls/min and 800/day.
// maxWaitMs keeps a request from queueing longer than a serverless function should run.
const finnhubLimit = createRateLimiter({ perMinute: 55, maxWaitMs: 20_000 });
const twelveLimit = createRateLimiter({ perMinute: 8, perDay: 790, maxWaitMs: 20_000 });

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
  const qs = new URLSearchParams({ ...params, token: keys().finnhub });
  return finnhubLimit.run(() => getJson(`https://finnhub.io/api/v1/${path}?${qs}`, 'Finnhub'));
}

async function companyName(symbol) {
  return cache.get(`name:${symbol}`, 24 * 3_600_000, async () => {
    const p = await finnhub('stock/profile2', { symbol });
    return p?.name || symbol;
  });
}

async function quote(symbol) {
  if (!keys().finnhub) return sampleQuote(symbol);
  return cache.get(`quote:${symbol}`, 30_000, async () => {
    const q = parseFinnhubQuote(symbol, await finnhub('quote', { symbol }));
    if (!q) throw new HttpError(404, `No quote found for ${symbol}`);
    const name = await companyName(symbol).catch(() => symbol);
    return { ...q, name };
  });
}

async function details(symbol) {
  if (!keys().finnhub) return sampleDetails(symbol);
  return cache.get(`details:${symbol}`, 12 * 3_600_000, async () => {
    const [name, m] = await Promise.all([
      companyName(symbol).catch(() => symbol),
      finnhub('stock/metric', { symbol, metric: 'all' }).catch(() => null),
    ]);
    return { symbol, name, week52High: m?.metric?.['52WeekHigh'] ?? null, week52Low: m?.metric?.['52WeekLow'] ?? null };
  });
}

// Last time a Twelve Data call succeeded in this instance; lets the status check
// skip its own paid /api_usage call when charts are already loading fine.
let twelveLastOk = 0;

async function history(symbol, range) {
  if (!keys().twelve) return sampleHistory(symbol, range);
  return twelveSeries(symbol, range, RANGES[range]);
}

// Daily closes for the adviser. They only change once a day, so besides the
// in-memory cache they are kept in Redis (when set up) for the New York trading
// date: every function instance shares them, and the weekday-morning warm-up
// (/api/warm) means the brief rarely needs a live Twelve Data call at all.
// Cost: at most 1 Twelve Data call per symbol per day.
// limitOpts.maxWaitMs lets the brief cap how long it waits for a rate-limit slot.
const DAILY_SERIES_TTL_SECONDS = 36 * 3600;
const dailySeriesKey = (symbol) => `daily:${symbol}:${nyDate(Date.now())}`;

async function dailyHistory(symbol, limitOpts) {
  if (!keys().twelve) return sampleDaily(symbol);
  return cache.get(`history:${symbol}:daily`, ADVICE_SERIES.ttlMs, async () => {
    if (syncAvailable()) {
      const saved = await redis(['GET', dailySeriesKey(symbol)]).catch(() => null);
      if (saved) return JSON.parse(saved);
    }
    const series = await fetchTwelveSeries(symbol, ADVICE_SERIES, limitOpts);
    if (syncAvailable()) {
      await redis(['SET', dailySeriesKey(symbol), JSON.stringify(series), 'EX', String(DAILY_SERIES_TTL_SECONDS)]).catch(() => {});
    }
    return series;
  });
}

async function twelveSeries(symbol, name, cfg) {
  return cache.get(`history:${symbol}:${name}`, cfg.ttlMs, () => fetchTwelveSeries(symbol, cfg));
}

async function fetchTwelveSeries(symbol, cfg, limitOpts) {
  const qs = new URLSearchParams({ symbol, interval: cfg.interval, outputsize: String(cfg.outputsize), apikey: keys().twelve });
  const body = await twelveLimit.run(() => getJson(`https://api.twelvedata.com/time_series?${qs}`, 'Twelve Data'), limitOpts);
  const series = parseTwelveSeries(body);
  twelveLastOk = Date.now();
  return series;
}

/** The adviser's read for one symbol (shared by /api/advice, /api/ask and /api/brief). */
async function advice(symbol, limitOpts) {
  const [q, d, series] = await Promise.all([
    quote(symbol).catch(() => null),
    details(symbol).catch(() => null),
    dailyHistory(symbol, limitOpts),
  ]);
  const closes = series.points.map((pt) => pt.c);
  if (!closes.length) throw new HttpError(404, `No daily history for ${symbol}`);
  const signals = computeSignals({ closes, price: q?.price, week52High: d?.week52High ?? null, week52Low: d?.week52Low ?? null });
  return { symbol, name: d?.name ?? q?.name ?? symbol, ...signals, asOf: Date.now(), source: keys().twelve ? 'twelvedata' : 'sample' };
}

// ---------- Connection checks for the status pills ----------
// Finnhub: one cached AAPL quote (counts against ~60/min only when the cache is cold).
// Twelve Data: /api_usage, which costs 1 credit, so the result is cached for 10 minutes
// (at most ~6 credits an hour per instance, out of 800 a day), and skipped entirely
// when a chart call succeeded in the last 10 minutes.
const HEALTH_TTL = { finnhub: 5 * 60_000, twelvedata: 10 * 60_000 };

function healthFromError(err) {
  // A rate-limit answer still proves the key works.
  if (err?.status === 429) return { ok: true, message: 'Connected (rate limit reached, retrying)' };
  return { ok: false, message: err?.message || 'Connection failed' };
}

async function finnhubHealth() {
  if (!keys().finnhub) return { configured: false, ok: false, message: 'No API key set, showing sample data' };
  return cache.get('health:finnhub', HEALTH_TTL.finnhub, async () => {
    const checkedAt = Date.now();
    try {
      await quote('AAPL');
      return { configured: true, ok: true, message: 'Connected', checkedAt };
    } catch (err) {
      return { configured: true, ...healthFromError(err), checkedAt };
    }
  });
}

async function twelveHealth() {
  const key = keys().twelve;
  if (!key) return { configured: false, ok: false, message: 'No API key set, showing sample data' };
  return cache.get('health:twelvedata', HEALTH_TTL.twelvedata, async () => {
    const checkedAt = Date.now();
    if (checkedAt - twelveLastOk < HEALTH_TTL.twelvedata) {
      return { configured: true, ok: true, message: 'Connected', checkedAt };
    }
    try {
      const qs = new URLSearchParams({ apikey: key });
      const body = await twelveLimit.run(() => getJson(`https://api.twelvedata.com/api_usage?${qs}`, 'Twelve Data'));
      if (body?.status === 'error') {
        return { configured: true, ...healthFromError({ status: body.code === 429 ? 429 : 502, message: body.message }), checkedAt };
      }
      return {
        configured: true,
        ok: true,
        message: 'Connected',
        checkedAt,
        dailyUsage: body?.daily_usage ?? null,
        dailyLimit: body?.plan_daily_limit ?? null,
      };
    } catch (err) {
      return { configured: true, ...healthFromError(err), checkedAt };
    }
  });
}

/**
 * JSON response. `cdnSeconds` lets Vercel's CDN share a successful answer across
 * function instances and visitors, so repeated chart requests cost no API calls.
 * Errors are never cached.
 */
const json = (status, body, cdnSeconds = 0) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control':
        status === 200 && cdnSeconds > 0
          ? `public, max-age=0, s-maxage=${cdnSeconds}, stale-while-revalidate=${cdnSeconds}`
          : 'no-store',
    },
  });

/** The route name: "quotes" from /api/quotes, or from ?route=quotes (Vercel rewrite). */
function routeOf(url) {
  const fromPath = url.pathname.replace(/^\/api\/?/, '').replace(/\/$/, '');
  return fromPath || url.searchParams.get('route') || '';
}

async function route(url) {
  const { finnhub: fk, twelve: tk } = keys();
  switch (routeOf(url)) {
    case 'status': {
      const [finnhubState, twelveState] = await Promise.all([finnhubHealth(), twelveHealth()]);
      return json(200, {
        quotes: fk ? 'finnhub' : 'sample',
        history: tk ? 'twelvedata' : 'sample',
        providers: { finnhub: finnhubState, twelvedata: twelveState },
        sync: syncAvailable(),
      });
    }
    case 'quotes': {
      const symbols = parseSymbolList(url.searchParams.get('symbols'));
      if (!symbols.length) throw new HttpError(400, 'Pass ?symbols=AAPL,MSFT');
      const results = await Promise.allSettled(symbols.map(quote));
      const quotes = [];
      const errors = {};
      results.forEach((r, i) => {
        if (r.status === 'fulfilled') quotes.push(r.value);
        else errors[symbols[i]] = r.reason?.message || 'Lookup failed';
      });
      // Only cache when every symbol worked, so a failed lookup is retried right away.
      return json(200, { quotes, errors, source: fk ? 'finnhub' : 'sample' }, Object.keys(errors).length ? 0 : 30);
    }
    case 'details': {
      const symbol = normalizeSymbol(url.searchParams.get('symbol'));
      if (!symbol) throw new HttpError(400, 'Pass a valid ?symbol=');
      return json(200, await details(symbol), 3600);
    }
    case 'history': {
      const symbol = normalizeSymbol(url.searchParams.get('symbol'));
      const range = url.searchParams.get('range') || '1D';
      if (!symbol || !RANGES[range]) throw new HttpError(400, 'Pass ?symbol= and range=1D|1W|1M|1Y');
      const h = await history(symbol, range);
      return json(200, { symbol, range, ...h, source: tk ? 'twelvedata' : 'sample' }, RANGES[range].ttlMs / 1000);
    }
    case 'advice': {
      const symbol = normalizeSymbol(url.searchParams.get('symbol'));
      if (!symbol) throw new HttpError(400, 'Pass a valid ?symbol=');
      return json(200, await advice(symbol), 1800);
    }
    case 'ask':
      return askRoute(url);
    default:
      throw new HttpError(404, 'Not found');
  }
}

// ---------- Voice assistant: Siri via Apple Shortcuts ----------
// Answers are plain text that Siri can read aloud. Budget for a 20-stock list:
// a brief costs ~20 Finnhub quotes (+ up to 40 cached name / 52-week lookups) and
// up to 20 Twelve Data credits, shared with the app's 6-hour adviser cache.
// Asking about one stock costs 1 Finnhub search (cached 7 days), 1 to 3 Finnhub
// calls and 1 Twelve Data credit (cached 6 h). Well inside both free plans.

/** Plain-text response for Shortcuts. */
const text = (status, body, cdnSeconds = 0) =>
  new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': status === 200 && cdnSeconds > 0 ? `public, max-age=0, s-maxage=${cdnSeconds}` : 'no-store',
    },
  });

/** A spoken or typed stock name or ticker -> a symbol, or null. */
async function findSymbol(input) {
  const { ticker, query } = parseSpokenQuery(input);
  if (ticker) return ticker;
  if (!query) return null;
  const compact = normalizeSymbol(query.replace(/\s+/g, ''));
  if (!keys().finnhub) {
    const samples = Object.entries(SAMPLE_NAMES).map(([symbol, description]) => ({ symbol, description }));
    return pickSearchResult(samples, query) ?? compact;
  }
  const found = await cache.get(`search:${query.toLowerCase()}`, 7 * 24 * 3_600_000, async () => {
    const body = await finnhub('search', { q: query, exchange: 'US' });
    return pickSearchResult(body?.result, query);
  }).catch(() => null);
  return found ?? compact;
}

async function askRoute(url) {
  const input = url.searchParams.get('q') || url.searchParams.get('symbol') || '';
  if (!input.trim()) return text(400, 'Tell me a stock, like Apple or A A P L.');
  const symbol = await findSymbol(input);
  if (!symbol) return text(200, `Sorry, I couldn't find a stock called ${input.slice(0, 60)}.`);
  let q = null;
  try { q = await quote(symbol); } catch (err) {
    if (err.status === 404) return text(200, `Sorry, I couldn't find a stock called ${input.slice(0, 60)}.`);
  }
  const a = await advice(symbol).catch(() => null);
  const answer = formatAskAnswer({ symbol, quote: q, advice: a }, { detail: url.searchParams.get('detail') === '1' });
  return text(200, answer, q && a ? 60 : 0);
}

// How long the brief may spend waiting for Twelve Data slots (8 a minute) before
// it answers with what it has, so Shortcuts doesn't time out. The reads it did
// get stay cached for 6 hours, so asking again a minute later fills in the rest.
const BRIEF_ADVICE_BUDGET_MS = 25_000;

const BRIEF_LISTS_KEY = 'brief:lists';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Adviser read within a time budget. Twelve Data counts credits per clock minute
 * across all of the app's instances, so the app's own charts can use up a minute
 * the brief then hits. When that happens and the budget allows, wait for the next
 * minute and try once more.
 */
async function adviceWithRetry(symbol, budgetMs) {
  const started = Date.now();
  try {
    return await advice(symbol, { maxWaitMs: Math.max(0, budgetMs) });
  } catch (err) {
    const toNextMinute = 60_000 - (Date.now() % 60_000) + 1_000;
    const left = budgetMs - (Date.now() - started);
    if (err?.status !== 429 || /daily/i.test(err.message) || toNextMinute > left) throw err;
    await sleep(toNextMinute);
    return advice(symbol, { maxWaitMs: Math.max(0, left - toNextMinute) });
  }
}

/**
 * Weekday-morning warm-up, called by the Vercel cron in vercel.json before the
 * market opens. Loads the daily history for every stock on the lists that use the
 * brief (at most 40 symbols, so at most 40 Twelve Data credits a day), so the
 * brief can answer straight from Redis. Symbols already loaded today cost nothing,
 * so calling it again is harmless; it needs no secret.
 */
const WARM_LIMIT = 40;
const WARM_BUDGET_MS = 240_000;

async function warmRoute() {
  if (!keys().twelve || !syncAvailable()) return json(200, { warmed: 0, skipped: 'Twelve Data key or Redis not set up' });
  const listKeys = (await redis(['SMEMBERS', BRIEF_LISTS_KEY]).catch(() => [])) || [];
  const symbols = [];
  for (const key of listKeys) {
    const raw = await redis(['GET', key]).catch(() => null);
    for (const s of raw ? JSON.parse(raw).symbols || [] : []) if (!symbols.includes(s)) symbols.push(s);
  }
  const started = Date.now();
  let warmed = 0;
  const failed = [];
  for (const symbol of symbols.slice(0, WARM_LIMIT)) {
    const left = WARM_BUDGET_MS - (Date.now() - started);
    if (left <= 0) { failed.push(symbol); continue; }
    try {
      await dailyHistory(symbol, { maxWaitMs: left });
      warmed += 1;
    } catch {
      failed.push(symbol);
    }
  }
  return json(200, { lists: listKeys.length, symbols: symbols.length, warmed, failed });
}

/** Watchlist brief for the X-Sync-Code list (or the default list without a code). */
async function briefRoute(request, url) {
  if (request.method !== 'GET') return text(405, 'Method not allowed');
  const style = url.searchParams.get('style') === 'text' ? 'text' : 'speech';
  const rawCode = request.headers.get('x-sync-code');
  let symbols = DEFAULT_BRIEF_SYMBOLS;
  let stateKey = null;
  if (rawCode) {
    const code = normalizeSyncCode(rawCode);
    if (!code) return text(400, 'That sync code doesn\'t look right. Copy it again from the app\'s Sync panel.');
    if (!syncAvailable()) return text(501, 'Sync is not set up on the server, so I can\'t read your watchlist.');
    const key = await syncKey(code);
    const raw = await redis(['GET', key]);
    const saved = raw ? JSON.parse(raw) : null;
    if (!saved?.symbols?.length) return text(200, 'I couldn\'t find a watchlist for that sync code. Check it in the app\'s Sync panel.');
    symbols = saved.symbols;
    stateKey = `${key}:brief`;
    // Remember (by hash only) that this list uses the brief, so /api/warm pre-loads it.
    await redis(['SADD', BRIEF_LISTS_KEY, key]).catch(() => {});
  }

  const quotes = await Promise.allSettled(symbols.map(quote));
  const items = symbols.map((symbol, i) => ({ symbol, quote: quotes[i].status === 'fulfilled' ? quotes[i].value : null, advice: null }));
  // One stock at a time so Twelve Data's 8-a-minute limit is respected; give up
  // waiting once the time budget is spent and report the rest as still loading.
  const started = Date.now();
  for (const item of items.slice(0, BRIEF_ADVICE_LIMIT)) {
    if (!item.quote) continue;
    const left = BRIEF_ADVICE_BUDGET_MS - (Date.now() - started);
    item.advice = await adviceWithRetry(item.symbol, left).catch((err) => {
      item.adviceError = err?.message || 'failed';
      return null;
    });
  }

  const previous = stateKey ? JSON.parse((await redis(['GET', stateKey]).catch(() => null)) || '{}') : {};
  const { text: body, verdicts } = buildBrief(items, previous, { style });
  if (stateKey) await redis(['SET', stateKey, JSON.stringify(verdicts), 'EX', String(LIST_TTL_SECONDS)]).catch(() => {});
  return text(200, body);
}

/** Web-standard request handler for every /api/* route. */
export async function handleApiRequest(request) {
  const url = new URL(request.url);
  try {
    if (routeOf(url) === 'watchlist') return await watchlistRoute(request);
    if (routeOf(url) === 'brief') return await briefRoute(request, url);
    if (routeOf(url) === 'warm') return await warmRoute();
    if (request.method !== 'GET') return json(405, { error: 'Method not allowed' });
    return await route(url);
  } catch (err) {
    return json(err.status || 500, { error: err.message || 'Server error' });
  }
}
