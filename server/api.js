// Market data API, written as a web-standard handler so the same code runs in
// the local Node server (server/index.js) and as a Vercel Function (api/index.js).
//   GET /api/status                 which data sources are set up, plus a live connection check
//   GET /api/quotes?symbols=A,B     latest quotes (Finnhub)
//   GET /api/details?symbol=A       company name and 52-week range (Finnhub)
//   GET /api/history?symbol=A&range=1D|1W|1M|1Y   price history (Twelve Data)
//   GET /api/advice?symbol=A       rule-based buy/hold/sell read: price trend + earnings, valuation, analysts, news
//   GET|PUT /api/watchlist          synced watchlist for the X-Sync-Code header (Upstash Redis)
//   GET /api/ask?q=apple            spoken-style answer for one stock: price + adviser (for Siri / Shortcuts)
//   GET /api/brief?style=speech|text   watchlist brief for the X-Sync-Code list (for Siri / Shortcuts)
//   GET /api/warm                   weekday-morning cron: pre-loads adviser data for lists that use the brief
//   POST /api/mcp                   MCP server for Claude (tools: watchlist, quotes, advice, history, brief, add/remove)
//   /api/oauth-*, /.well-known/oauth-*   OAuth sign-in for the MCP server (the person types their sync code)
// API keys come from FINNHUB_API_KEY and TWELVE_DATA_API_KEY and never reach the browser.

import {
  ADVICE_SERIES, MAX_SYMBOLS, RANGES, computeSignals, normalizeSyncCode, parseSavedWatchlist, syncKey, createCache, createRateLimiter, normalizeSymbol, parseFinnhubQuote, parseSymbolList,
  parseTwelveSeries, SAMPLE_NAMES, sampleDaily, sampleDetails, sampleHistory, sampleQuote,
} from './lib.js';
import {
  BRIEF_ADVICE_LIMIT, DEFAULT_BRIEF_SYMBOLS, buildBrief, nyDate, formatAskAnswer, parseSpokenQuery, pickSearchResult,
} from './assistant.js';
import {
  combineAdvice, computeFundamentals, parseEarnings, parseNews, parseNextEarnings, parseRecommendation, sampleFundamentalInputs,
} from './fundamentals.js';
import { ToolInputError, handleMcpMessage, summarizeHistory } from './mcp.js';
import {
  ACCESS_TOKEN_TTL_SECONDS, AUTH_CODE_TTL_SECONDS, REFRESH_TOKEN_TTL_SECONDS, SCOPE, allowedRedirect, authorizationServerMetadata,
  errorPage, mcpUrl, parseAuthorizeParams, pkceMatches, protectedResourceMetadata, publicOrigin, randomToken, redirectBack,
  signInPage, tokenKey, validClientId,
} from './oauth.js';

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
// SITE_SYNC_CODE (optional, Vercel env var): the sync code of the owner's list. When set,
// /api/watchlist without an X-Sync-Code header uses it, so every browser shows that one
// list with no code to enter. Anyone who can open the site can then see and change it.
const siteSyncCode = () => (syncAvailable() ? normalizeSyncCode(process.env.SITE_SYNC_CODE) : null);

async function redis(command) {
  const cfg = redisConfig();
  if (!cfg) {
    const [op, key, ...rest] = command;
    if (op === 'GET') return memoryStore.get(key) ?? null;
    if (op === 'GETDEL') {
      const value = memoryStore.get(key) ?? null;
      memoryStore.delete(key);
      return value;
    }
    if (op === 'DEL') return memoryStore.delete(key) ? 1 : 0;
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
  const header = request.headers.get('x-sync-code');
  const code = header ? normalizeSyncCode(header) : siteSyncCode();
  if (!code) throw new HttpError(400, 'Missing or invalid sync code');
  const key = await syncKey(code);
  if (request.method === 'GET') {
    const raw = await redis(['GET', key]);
    return json(200, raw ? JSON.parse(raw) : { symbols: null, updatedAt: 0 });
  }
  if (request.method === 'PUT') {
    const body = parseSavedWatchlist(await request.json().catch(() => null));
    if (!body) throw new HttpError(400, 'Body must be {"symbols":[...]}');
    // Stamp with the server's clock, never the device's: a phone or PC with a wrong clock
    // must not make an old list look newer than one saved later (MCP saves stamp the same way).
    const saved = { symbols: body.symbols, updatedAt: Date.now() };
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

/** Finnhub's basic financials (52-week range, P/E, growth, margins), cached 12 h. */
function metrics(symbol) {
  return cache.get(`metric:${symbol}`, 12 * 3_600_000, async () => (await finnhub('stock/metric', { symbol, metric: 'all' }))?.metric ?? null);
}

async function details(symbol) {
  if (!keys().finnhub) return sampleDetails(symbol);
  return cache.get(`details:${symbol}`, 12 * 3_600_000, async () => {
    const [name, m] = await Promise.all([
      companyName(symbol).catch(() => symbol),
      metrics(symbol).catch(() => null),
    ]);
    return { symbol, name, week52High: m?.['52WeekHigh'] ?? null, week52Low: m?.['52WeekLow'] ?? null };
  });
}

// ---------- Fundamentals for the adviser: earnings, valuation, analysts, news ----------
// All free Finnhub endpoints. Cost per stock when the adviser opens: the metric
// call (shared with details), plus earnings, earnings calendar and analyst ratings
// (each cached 12 h) and company news (cached 30 min). So at most 5 Finnhub calls
// per stock, usually 1, out of ~60 a minute. Only on demand (adviser button,
// Siri ask, Claude's get_advice); the brief and the cron don't call these.
const FUNDAMENTALS_TTL_MS = 12 * 3_600_000;
const NEWS_TTL_MS = 30 * 60_000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

async function fundamentals(symbol) {
  const now = Date.now();
  if (!keys().finnhub) return { ...computeFundamentals({ ...sampleFundamentalInputs(symbol, now), nowMs: now }), source: 'sample' };
  const soft = (p) => p.catch(() => null);
  const [metric, earnings, nextEarnings, recommendation, news] = await Promise.all([
    soft(metrics(symbol)),
    soft(cache.get(`earnings:${symbol}`, FUNDAMENTALS_TTL_MS, async () => parseEarnings(await finnhub('stock/earnings', { symbol })))),
    soft(cache.get(`nextEarnings:${symbol}`, FUNDAMENTALS_TTL_MS, async () => {
      const today = nyDate(now);
      return parseNextEarnings(await finnhub('calendar/earnings', { symbol, from: today, to: isoDay(now + 90 * 86_400_000) }), today);
    })),
    soft(cache.get(`recommendation:${symbol}`, FUNDAMENTALS_TTL_MS, async () => parseRecommendation(await finnhub('stock/recommendation', { symbol })))),
    soft(cache.get(`news:${symbol}`, NEWS_TTL_MS, async () => parseNews(await finnhub('company-news', { symbol, from: isoDay(now - 7 * 86_400_000), to: isoDay(now) })))),
  ]);
  const f = computeFundamentals({ metric, earnings: earnings ?? [], nextEarnings, recommendation, news: news ?? [], nowMs: now });
  // News failing alone still leaves the "no news" part, so only call it missing data when nothing came back.
  const nothing = !metric && !earnings?.length && !recommendation && !news;
  return { ...f, source: nothing ? 'unavailable' : 'finnhub' };
}

/**
 * The full adviser read: price trend (Twelve Data) plus earnings, valuation,
 * analysts and news (Finnhub), and an overall lean from both. When the chart data
 * is out of credits, the fundamentals still come back, with trendError set.
 */
async function fullAdvice(symbol, limitOpts) {
  const [t, f] = await Promise.allSettled([advice(symbol, limitOpts), fundamentals(symbol)]);
  const trend = t.status === 'fulfilled' ? t.value : null;
  const funda = f.status === 'fulfilled' ? f.value : null;
  if (!trend && !funda?.parts.length) throw t.reason;
  const overall = combineAdvice(trend, funda);
  const name = trend?.name ?? (await quote(symbol).catch(() => null))?.name ?? symbol;
  return {
    symbol, name,
    overall,
    trend: trend ? { verdict: trend.verdict, label: trend.label, score: trend.score, reasons: trend.reasons, entry: trend.entry, metrics: trend.metrics, source: trend.source } : null,
    trendError: trend ? null : (t.reason?.message || 'Chart data unavailable'),
    fundamentals: funda,
    asOf: Date.now(),
  };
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
  // OAuth discovery documents live under /.well-known/ (RFC 8414 / RFC 9728).
  const wellKnown = url.pathname.match(/^\/\.well-known\/(oauth-protected-resource|oauth-authorization-server)(\/|$)/);
  if (wellKnown) return wellKnown[1];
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
        siteList: Boolean(siteSyncCode()),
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
      const a = await fullAdvice(symbol);
      return json(200, a, a.trend ? 1800 : 0);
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
    // Sample mode: only a name match counts ("ford" must not fall back to the first sample).
    const samples = Object.entries(SAMPLE_NAMES)
      .map(([symbol, description]) => ({ symbol, description }))
      .filter((r) => r.description.toLowerCase().startsWith(query.toLowerCase()));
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
  const a = await fullAdvice(symbol).catch(() => null);
  const answer = formatAskAnswer({ symbol, quote: q, advice: a }, { detail: url.searchParams.get('detail') === '1' });
  return text(200, answer, q && a?.trend ? 60 : 0);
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

  return text(200, await briefText(symbols, stateKey, style));
}

/**
 * The brief for a list of symbols (shared by Siri's /api/brief and the MCP
 * get_brief tool). stateKey, when set, remembers the verdicts to report changes.
 */
async function briefText(symbols, stateKey, style) {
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
  return body;
}

// ---------- MCP server for Claude (an AI agent for the watchlist) ----------
// Claude connects to POST /api/mcp as a custom connector. Each request carries a
// token from the OAuth sign-in below, and the token stands for one synced list,
// so the tools read and change exactly the list the website and Siri use.
// Budget: the tools reuse the cached quote / advice / history / brief functions
// above. A chat turn costs a few Finnhub calls; get_advice and get_price_history
// cost at most 1 Twelve Data credit per stock (cached 6 h / per chart range).

/** Read the synced list for a hashed list key. */
async function readList(listKey) {
  const raw = await redis(['GET', listKey]);
  return raw ? JSON.parse(raw) : { symbols: [], updatedAt: 0 };
}

/** Save the list with a fresh updatedAt, so the website's sync picks it up (newest wins). */
async function saveList(listKey, symbols) {
  const saved = { symbols, updatedAt: Date.now() };
  await redis(['SET', listKey, JSON.stringify(saved), 'EX', String(LIST_TTL_SECONDS)]);
  return saved;
}

/** A ticker or company name -> a symbol with a live quote, or a ToolInputError. */
async function resolveStock(input) {
  const symbol = await findSymbol(String(input).slice(0, 80));
  if (!symbol) throw new ToolInputError(`I couldn't find a stock called "${String(input).slice(0, 60)}".`);
  try {
    return { symbol, quote: await quote(symbol) };
  } catch (err) {
    if (err?.status === 404) throw new ToolInputError(`I couldn't find a stock called "${String(input).slice(0, 60)}".`);
    return { symbol, quote: null, quoteError: err?.message || 'Price lookup failed' };
  }
}

const sign = (n) => (n >= 0 ? `▲ +${n.toFixed(2)}%` : `▼ −${Math.abs(n).toFixed(2)}%`);
const quoteLine = (q) => `${q.symbol} (${q.name || q.symbol}): $${q.price.toFixed(2)}, ${sign(q.changePercent)} today`;
const quoteData = (q) => ({
  symbol: q.symbol, name: q.name, price: q.price, change: q.change, changePercent: q.changePercent,
  open: q.open, high: q.high, low: q.low, prevClose: q.prevClose, time: new Date(q.time).toISOString(),
});
const dataSource = () => (keys().finnhub ? 'live' : 'sample data (no API key set)');

/** The tool implementations for one signed-in list. */
function mcpTools(listKey) {
  return {
    async get_watchlist() {
      const list = await readList(listKey);
      if (!list.symbols.length) return { text: 'Your watchlist is empty.', data: { symbols: [], stocks: [] } };
      const results = await Promise.allSettled(list.symbols.map(quote));
      const stocks = list.symbols.map((symbol, i) => (results[i].status === 'fulfilled' ? quoteData(results[i].value) : { symbol, error: results[i].reason?.message || 'No price' }));
      const lines = stocks.map((s) => (s.price != null ? quoteLine(s) : `${s.symbol}: no price right now`));
      return {
        text: `Your watchlist has ${stocks.length} stocks (prices: ${dataSource()}):\n${lines.join('\n')}`,
        data: { symbols: list.symbols, stocks, updatedAt: list.updatedAt ? new Date(list.updatedAt).toISOString() : null },
      };
    },

    async get_quote({ stocks }) {
      const results = await Promise.allSettled(stocks.map(resolveStock));
      const quotes = [];
      const problems = [];
      results.forEach((r, i) => {
        if (r.status === 'fulfilled' && r.value.quote) quotes.push(quoteData(r.value.quote));
        else problems.push(r.status === 'rejected' ? r.reason.message : `${r.value.symbol}: ${r.value.quoteError}`);
      });
      if (!quotes.length) throw new ToolInputError(problems.join(' ') || 'No prices found.');
      const lines = quotes.map(quoteLine);
      return { text: [...lines, ...problems].join('\n'), data: { quotes, problems, source: dataSource() } };
    },

    async get_advice({ stock }) {
      const { symbol } = await resolveStock(stock);
      const a = await fullAdvice(symbol, { maxWaitMs: 20_000 });
      const f = a.fundamentals;
      const text = [
        `${a.name} (${symbol}): ${a.overall.label} overall. ${a.overall.summary}`,
        a.trend ? `Price trend: ${a.trend.label}.` : `Price trend: not available (${a.trendError}).`,
        ...(a.trend?.reasons ?? []).map((r) => `- ${r}`),
        ...(f?.parts ?? []).flatMap((p) => [`${p.title}: ${p.summary}`, ...p.details.map((d) => `- ${d}`)]),
        ...(f?.headlines ?? []).map((h) => `- News: ${h.headline}${h.source ? ` (${h.source})` : ''}`),
        f?.earningsSoon?.note,
        a.trend?.entry,
        'This is a rule-based signal, not financial advice.',
      ].filter(Boolean).join('\n');
      return {
        text,
        data: {
          symbol, name: a.name, overall: a.overall, trend: a.trend, trendError: a.trendError,
          fundamentals: f && { parts: f.parts, nextEarnings: f.nextEarnings, earningsSoon: f.earningsSoon, headlines: f.headlines, source: f.source },
        },
      };
    },

    async get_price_history({ stock, range = '1M' }) {
      const { symbol } = await resolveStock(stock);
      const h = await history(symbol, range);
      const summary = summarizeHistory(symbol, range, h.points);
      if (!summary) throw new ToolInputError(`No ${range} price history for ${symbol} right now.`);
      const text = `${symbol} over ${range} (${summary.from} to ${summary.to}, New York time): $${summary.start} → $${summary.end} (${sign(summary.changePercent)}), high $${summary.high}, low $${summary.low}.`;
      return { text, data: { ...summary, source: keys().twelve ? 'twelvedata' : 'sample' } };
    },

    async get_brief() {
      const list = await readList(listKey);
      if (!list.symbols.length) return { text: 'Your watchlist is empty, so there is nothing to brief.', data: { symbols: [] } };
      await redis(['SADD', BRIEF_LISTS_KEY, listKey]).catch(() => {});
      const body = await briefText(list.symbols, `${listKey}:brief`, 'text');
      return { text: body, data: { symbols: list.symbols } };
    },

    async add_to_watchlist({ stocks }) {
      const list = await readList(listKey);
      const symbols = [...list.symbols];
      const added = [];
      const already = [];
      const problems = [];
      const results = await Promise.allSettled(stocks.map(resolveStock));
      for (const r of results) {
        if (r.status === 'rejected') { problems.push(r.reason.message); continue; }
        const { symbol } = r.value;
        if (symbols.includes(symbol)) { if (!already.includes(symbol)) already.push(symbol); continue; }
        if (symbols.length >= MAX_SYMBOLS) { problems.push(`${symbol} not added: the watchlist is full (${MAX_SYMBOLS} stocks).`); continue; }
        symbols.push(symbol);
        added.push(symbol);
      }
      if (added.length) await saveList(listKey, symbols);
      const parts = [];
      if (added.length) parts.push(`Added ${added.join(', ')}.`);
      if (already.length) parts.push(`Already on the list: ${already.join(', ')}.`);
      parts.push(...problems);
      parts.push(`Your watchlist now has ${symbols.length} stocks: ${symbols.join(', ') || 'none'}.`);
      if (added.length) parts.push('The website shows the change within about two minutes (or on reload).');
      return { text: parts.join(' '), data: { added, alreadyOnList: already, problems, symbols } };
    },

    async remove_from_watchlist({ stocks }) {
      const list = await readList(listKey);
      let symbols = [...list.symbols];
      const removed = [];
      const notOnList = [];
      for (const input of stocks) {
        let symbol = normalizeSymbol(String(input).trim().replace(/^\$/, ''));
        if (!symbol || !symbols.includes(symbol)) symbol = await findSymbol(input).catch(() => null);
        if (symbol && symbols.includes(symbol)) {
          symbols = symbols.filter((s) => s !== symbol);
          removed.push(symbol);
        } else {
          notOnList.push(String(input).slice(0, 60));
        }
      }
      if (removed.length) await saveList(listKey, symbols);
      const parts = [];
      if (removed.length) parts.push(`Removed ${removed.join(', ')}.`);
      if (notOnList.length) parts.push(`Not on the list: ${notOnList.join(', ')}.`);
      parts.push(`Your watchlist now has ${symbols.length} stocks: ${symbols.join(', ') || 'none'}.`);
      return { text: parts.join(' '), data: { removed, notOnList, symbols } };
    },
  };
}

/** Browsers send Origin; only our own pages, Claude and localhost may call the MCP endpoint. */
function originAllowed(request, origin) {
  const o = request.headers.get('origin');
  if (!o) return true;
  if (o === origin) return true;
  try {
    const { hostname, protocol } = new URL(o);
    if (protocol === 'https:' && /(^|\.)(claude\.(ai|com)|anthropic\.com)$/.test(hostname)) return true;
    return ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
  } catch {
    return false;
  }
}

/** The list key for a valid bearer token, or null. */
async function listForToken(request) {
  const m = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') || '');
  if (!m || !syncAvailable()) return null;
  const raw = await redis(['GET', await tokenKey('at', m[1])]).catch(() => null);
  return raw ? JSON.parse(raw).listKey : null;
}

async function mcpRoute(request) {
  const origin = publicOrigin(request);
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Use POST for MCP requests' }), { status: 405, headers: { Allow: 'POST', 'Content-Type': 'application/json' } });
  }
  if (!originAllowed(request, origin)) return json(403, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Origin not allowed' } });
  const listKey = await listForToken(request);
  if (!listKey) {
    const hasToken = /^Bearer\s/i.test(request.headers.get('authorization') || '');
    return new Response(JSON.stringify({ error: hasToken ? 'invalid_token' : 'unauthorized', error_description: 'Sign in with your sync code' }), {
      status: 401,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'WWW-Authenticate': `Bearer resource_metadata="${origin}/api/oauth-protected-resource", scope="${SCOPE}"${hasToken ? ', error="invalid_token"' : ''}`,
      },
    });
  }
  let message;
  try {
    message = await request.json();
  } catch {
    return json(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: body must be JSON' } });
  }
  return handleMcpMessage(message, { tools: mcpTools(listKey), headers: request.headers });
}

// ---------- OAuth sign-in for the MCP server ----------
const html = (status, body) =>
  new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://claude.ai http://localhost:* http://127.0.0.1:*; frame-ancestors 'none'; base-uri 'none'",
      'Referrer-Policy': 'no-referrer',
    },
  });
const redirect = (location) => new Response(null, { status: 302, headers: { Location: location, 'Cache-Control': 'no-store' } });
const oauthError = (error, description, status = 400) => json(status, { error, error_description: description });

/** Wrong sync codes allowed per minute in one instance: slows down guessing. */
const SIGN_IN_FAILS_PER_MINUTE = 10;
let signInFails = { minute: 0, count: 0 };
function tooManyFails() {
  const minute = Math.floor(Date.now() / 60_000);
  if (signInFails.minute !== minute) signInFails = { minute, count: 0 };
  return signInFails.count >= SIGN_IN_FAILS_PER_MINUTE;
}

/** Form or JSON body -> URLSearchParams. */
async function formParams(request) {
  const body = await request.text();
  if ((request.headers.get('content-type') || '').includes('application/json')) {
    try { return new URLSearchParams(Object.entries(JSON.parse(body)).map(([k, v]) => [k, String(v)])); } catch { return new URLSearchParams(); }
  }
  return new URLSearchParams(body);
}

async function issueTokens(rec) {
  const accessToken = randomToken('mcp_at_');
  const refreshToken = randomToken('mcp_rt_');
  const value = JSON.stringify({ listKey: rec.listKey, clientId: rec.clientId });
  await redis(['SET', await tokenKey('at', accessToken), value, 'EX', String(ACCESS_TOKEN_TTL_SECONDS)]);
  await redis(['SET', await tokenKey('rt', refreshToken), value, 'EX', String(REFRESH_TOKEN_TTL_SECONDS)]);
  // Lists used from Claude get the same morning pre-load as the Siri brief.
  await redis(['SADD', BRIEF_LISTS_KEY, rec.listKey]).catch(() => {});
  return json(200, { access_token: accessToken, token_type: 'Bearer', expires_in: ACCESS_TOKEN_TTL_SECONDS, refresh_token: refreshToken, scope: SCOPE });
}

const OAUTH_ROUTES = {
  'oauth-protected-resource': async (request) => json(200, protectedResourceMetadata(publicOrigin(request))),
  'oauth-authorization-server': async (request) => json(200, authorizationServerMetadata(publicOrigin(request))),

  // Dynamic Client Registration (RFC 7591). Nothing is stored: the only thing a
  // client could register is where to send the person back, and only Claude's
  // callback and loopback addresses are ever accepted (checked at sign-in too).
  'oauth-register': async (request) => {
    if (request.method !== 'POST') return oauthError('invalid_request', 'Use POST', 405);
    const body = await request.json().catch(() => null);
    const uris = body?.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || !uris.every(allowedRedirect)) {
      return oauthError('invalid_redirect_uri', 'Only Claude redirect addresses are allowed');
    }
    return json(201, {
      client_id: randomToken('mcp_client_', 18),
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: typeof body.client_name === 'string' ? body.client_name.slice(0, 100) : undefined,
      redirect_uris: uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    });
  },

  // The sign-in page (GET) and its form (POST).
  'oauth-authorize': async (request, url) => {
    const origin = publicOrigin(request);
    const params = request.method === 'POST' ? await formParams(request) : url.searchParams;
    const { p, error, redirect: canRedirect } = parseAuthorizeParams(params);
    if (error && !canRedirect) return html(400, errorPage(error));
    if (error) return redirect(redirectBack(p.redirectUri, { error: 'invalid_request', error_description: error, state: p.state, iss: origin }));
    if (!syncAvailable()) return html(501, errorPage('Sync is not set up on this server, so there is no watchlist to connect. Set up Upstash Redis first (see the Vercel guide).'));
    if (request.method === 'GET') return html(200, signInPage({ p, origin }));
    if (request.method !== 'POST') return html(405, errorPage('Method not allowed'));

    if (tooManyFails()) return html(429, signInPage({ p, origin, error: 'Too many tries. Wait a minute and try again.' }));
    const code = normalizeSyncCode(params.get('sync_code'));
    const listKey = code ? await syncKey(code) : null;
    const saved = listKey ? await redis(['GET', listKey]) : null;
    if (!saved) {
      signInFails.count += 1;
      return html(401, signInPage({ p, origin, error: "That sync code doesn't match a watchlist. Copy it again from the website's Sync panel." }));
    }
    const authCode = randomToken('mcp_code_');
    const rec = { listKey, clientId: p.clientId, redirectUri: p.redirectUri, challenge: p.challenge, resource: p.resource };
    await redis(['SET', await tokenKey('code', authCode), JSON.stringify(rec), 'EX', String(AUTH_CODE_TTL_SECONDS)]);
    return redirect(redirectBack(p.redirectUri, { code: authCode, state: p.state, iss: origin }));
  },

  'oauth-token': async (request) => {
    if (request.method !== 'POST') return oauthError('invalid_request', 'Use POST', 405);
    if (!syncAvailable()) return oauthError('temporarily_unavailable', 'Sync is not set up on this server', 503);
    const params = await formParams(request);
    const grant = params.get('grant_type');
    const clientId = params.get('client_id');
    if (grant === 'authorization_code') {
      const code = params.get('code') || '';
      const raw = code ? await redis(['GETDEL', await tokenKey('code', code)]) : null;
      const rec = raw ? JSON.parse(raw) : null;
      if (!rec) return oauthError('invalid_grant', 'The sign-in code is unknown, used or expired');
      if (clientId && clientId !== rec.clientId) return oauthError('invalid_grant', 'The sign-in code belongs to another client');
      if (params.get('redirect_uri') && params.get('redirect_uri') !== rec.redirectUri) return oauthError('invalid_grant', 'redirect_uri does not match');
      if (!(await pkceMatches(params.get('code_verifier'), rec.challenge))) return oauthError('invalid_grant', 'PKCE check failed');
      const resource = params.get('resource');
      if (resource && resource.replace(/\/$/, '') !== mcpUrl(publicOrigin(request))) return oauthError('invalid_target', 'Unknown resource');
      return issueTokens(rec);
    }
    if (grant === 'refresh_token') {
      const token = params.get('refresh_token') || '';
      // Refresh tokens are single use: each refresh hands out a new one.
      const raw = token ? await redis(['GETDEL', await tokenKey('rt', token)]) : null;
      const rec = raw ? JSON.parse(raw) : null;
      if (!rec) return oauthError('invalid_grant', 'The refresh token is unknown, used or expired');
      if (clientId && validClientId(clientId) && clientId !== rec.clientId) return oauthError('invalid_grant', 'The refresh token belongs to another client');
      return issueTokens(rec);
    }
    return oauthError('unsupported_grant_type', 'Use authorization_code or refresh_token');
  },
};

/** Web-standard request handler for every /api/* route. */
export async function handleApiRequest(request) {
  const url = new URL(request.url);
  try {
    const name = routeOf(url);
    if (name === 'mcp') return await mcpRoute(request);
    if (OAUTH_ROUTES[name]) return await OAUTH_ROUTES[name](request, url);
    if (name === 'watchlist') return await watchlistRoute(request);
    if (name === 'brief') return await briefRoute(request, url);
    if (name === 'warm') return await warmRoute();
    if (request.method !== 'GET') return json(405, { error: 'Method not allowed' });
    return await route(url);
  } catch (err) {
    return json(err.status || 500, { error: err.message || 'Server error' });
  }
}
