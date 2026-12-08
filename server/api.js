// Market data API, written as a web-standard handler so the same code runs in
// the local Node server (server/index.js) and as a Vercel Function (api/index.js).
//   GET /api/status                 which data sources are set up, plus a live connection check
//   GET /api/quotes?symbols=A,B     latest quotes (Finnhub)
//   GET /api/details?symbol=A       company name and 52-week range (Finnhub)
//   GET /api/history?symbol=A&range=1D|1W|1M|1Y   price history (Twelve Data)
//   GET /api/advice?symbol=A       rule-based buy/hold/sell read (trend, RSI, 52-week range)
//   GET|PUT /api/watchlist          synced watchlist for the X-Sync-Code header (Upstash Redis)
//   POST /api/telegram              Telegram bot webhook (only answers TELEGRAM_CHAT_ID)
//   GET /api/brief                  weekday watchlist brief to Telegram (Vercel cron, needs CRON_SECRET)
//   GET /api/telegram-setup?key=    registers the bot webhook and its command menu (key = CRON_SECRET)
// API keys come from FINNHUB_API_KEY and TWELVE_DATA_API_KEY and never reach the browser.

import {
  ADVICE_SERIES, RANGES, computeSignals, normalizeSyncCode, parseSavedWatchlist, syncKey, createCache, createRateLimiter, normalizeSymbol, parseFinnhubQuote, parseSymbolList,
  parseTwelveSeries, sampleDaily, sampleDetails, sampleHistory, sampleQuote,
} from './lib.js';
import {
  BOT_COMMANDS, BRIEF_ADVICE_LIMIT, DEFAULT_BRIEF_SYMBOLS, DISCLAIMER, HELP_TEXT, buildBrief, esc, formatSymbolReply, parseCommand, parseTickers, splitMessage, tradedToday,
} from './bot.js';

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
    const [op, key, value, ...opts] = command;
    if (op === 'GET') return memoryStore.get(key) ?? null;
    if (op === 'DEL') return memoryStore.delete(key) ? 1 : 0;
    if (opts.includes('NX') && memoryStore.has(key)) return null;
    memoryStore.set(key, value);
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

// Daily closes for the adviser: 1 Twelve Data call per symbol per 6 hours.
// limitOpts.maxWaitMs lets the daily brief wait longer for a rate-limit slot.
async function dailyHistory(symbol, limitOpts) {
  if (!keys().twelve) return sampleDaily(symbol);
  return twelveSeries(symbol, 'daily', ADVICE_SERIES, limitOpts);
}

async function twelveSeries(symbol, name, cfg, limitOpts) {
  const key = keys().twelve;
  return cache.get(`history:${symbol}:${name}`, cfg.ttlMs, async () => {
    const qs = new URLSearchParams({ symbol, interval: cfg.interval, outputsize: String(cfg.outputsize), apikey: key });
    const body = await twelveLimit.run(() => getJson(`https://api.twelvedata.com/time_series?${qs}`, 'Twelve Data'), limitOpts);
    const series = parseTwelveSeries(body);
    twelveLastOk = Date.now();
    return series;
  });
}

/** The adviser's read for one symbol (shared by /api/advice, the bot and the brief). */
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

    default:
      throw new HttpError(404, 'Not found');
  }
}

// ---------- Telegram bot and daily brief ----------
// Free: Telegram's Bot API costs nothing, and the brief runs from a once-a-day
// Vercel cron (Hobby plan). Budget for a 20-stock watchlist: ~20 Finnhub quotes
// plus up to 20 Twelve Data credits a day for the brief (adviser data is cached
// 6 h, so a brief right after using the app costs less), and 1 credit per stock
// asked about in chat. Well inside 800 credits a day.

const telegramConfig = () => ({
  token: process.env.TELEGRAM_BOT_TOKEN?.trim() || '',
  chatId: process.env.TELEGRAM_CHAT_ID?.trim() || '',
});

const sha256Hex = async (text) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, '0')).join('');

/** Constant-time-ish comparison of two secrets (compares their hashes). */
const sameSecret = async (a, b) => Boolean(a && b) && (await sha256Hex(String(a))) === (await sha256Hex(String(b)));

// Telegram sends this value in X-Telegram-Bot-Api-Secret-Token on every webhook
// call, so nobody else can post fake messages. Derived from the bot token, so
// there is no extra environment variable to set.
const webhookSecret = async (token) => (await sha256Hex(`stock-viewer-webhook:${token}`)).slice(0, 48);

async function telegram(method, params) {
  const res = await fetch(`https://api.telegram.org/bot${telegramConfig().token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const body = await res.json().catch(() => ({}));
  // The error text comes from Telegram and never contains the token.
  if (!body.ok) throw new HttpError(502, `Telegram ${method} failed: ${body.description || `HTTP ${res.status}`}`);
  return body.result;
}

async function sendText(chatId, text) {
  for (const part of splitMessage(text)) {
    await telegram('sendMessage', { chat_id: chatId, text: part, parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
  }
}

// Bot state in Redis (or the in-memory store when Redis isn't set up):
//   bot:watchlist-key  the hashed sync key of the linked app watchlist (never the code itself)
//   bot:verdicts       adviser verdicts from the last brief, to spot changes
//   bot:update:<id>    Telegram updates already handled (Telegram re-sends slow ones)
const BOT_KEYS = { watchlist: 'bot:watchlist-key', verdicts: 'bot:verdicts' };

/** Stocks the brief covers: the linked app watchlist, else BRIEF_SYMBOLS, else the app's defaults. */
async function briefSymbols() {
  const listKey = await redis(['GET', BOT_KEYS.watchlist]).catch(() => null);
  if (listKey) {
    const raw = await redis(['GET', listKey]).catch(() => null);
    const symbols = raw ? JSON.parse(raw).symbols : null;
    if (symbols?.length) return { symbols, source: 'app' };
  }
  const fromEnv = parseSymbolList(process.env.BRIEF_SYMBOLS);
  if (fromEnv.length) return { symbols: fromEnv, source: 'env' };
  return { symbols: DEFAULT_BRIEF_SYMBOLS, source: 'default' };
}

const LINK_TIP = 'Tip: send /link with the sync code from the app to use your own watchlist.';

/**
 * Build and send the brief. With skipClosed, nothing is sent on days the market
 * didn't trade (weekends are already skipped by the cron schedule; this catches holidays).
 */
async function runBrief({ chatId, skipClosed }) {
  const { symbols, source } = await briefSymbols();
  const quotes = await Promise.allSettled(symbols.map(quote));
  const items = symbols.map((symbol, i) => ({ symbol, quote: quotes[i].status === 'fulfilled' ? quotes[i].value : null, advice: null }));
  if (skipClosed && !tradedToday(items.map((i) => i.quote))) return { sent: false, reason: 'Market closed today' };
  // One stock at a time: Twelve Data allows 8 calls a minute, so a 20-stock list
  // with a cold cache takes about 2.5 minutes (the function may run up to 300 s).
  for (const item of items.slice(0, BRIEF_ADVICE_LIMIT)) {
    if (!item.quote && keys().finnhub) continue;
    item.advice = await advice(item.symbol, { maxWaitMs: 70_000 }).catch(() => null);
  }
  const previous = JSON.parse((await redis(['GET', BOT_KEYS.verdicts]).catch(() => null)) || '{}');
  const { text, verdicts } = buildBrief(items, previous);
  await redis(['SET', BOT_KEYS.verdicts, JSON.stringify(verdicts)]).catch(() => {});
  await sendText(chatId, source === 'default' ? `${text}\n${LINK_TIP}` : text);
  return { sent: true, symbols: symbols.length };
}

async function replyWithTickers(chatId, symbols) {
  telegram('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});
  const results = await Promise.all(symbols.map(async (symbol) => {
    let q = null;
    let error = null;
    try { q = await quote(symbol); } catch (err) { error = err.message; }
    // Don't spend a Twelve Data credit on a word that isn't a real ticker.
    const a = q || !keys().finnhub ? await advice(symbol).catch(() => null) : null;
    return formatSymbolReply({ symbol, quote: q, advice: a, error }, { full: symbols.length === 1 });
  }));
  await sendText(chatId, `${results.join('\n\n')}\n\n${DISCLAIMER}`);
}

async function linkWatchlist(chatId, message, arg) {
  if (!syncAvailable()) return sendText(chatId, 'Watchlist sync is not set up on the server yet (no Upstash Redis), so there is no list to link.');
  const code = normalizeSyncCode(arg);
  if (!code) return sendText(chatId, 'Send <code>/link</code> followed by the sync code from the app\'s Sync panel, for example <code>/link ABCD-EFGH-JKLM-NPQR</code>.');
  const key = await syncKey(code);
  const raw = await redis(['GET', key]);
  const symbols = raw ? JSON.parse(raw).symbols : null;
  if (!symbols?.length) return sendText(chatId, 'No watchlist found for that code. Check it in the app\'s Sync panel.');
  await redis(['SET', BOT_KEYS.watchlist, key]);
  // The code protects the list, so don't leave it in the chat history.
  const deleted = await telegram('deleteMessage', { chat_id: chatId, message_id: message.message_id }).then(() => true, () => false);
  return sendText(chatId, [
    `Linked. The brief now follows your app watchlist: ${esc(symbols.join(', '))}.`,
    deleted ? 'I deleted your message so the sync code doesn\'t stay in this chat.' : 'Please delete your message with the code from this chat.',
  ].join('\n'));
}

async function handleBotMessage(chatId, message) {
  const cmd = parseCommand(message.text);
  switch (cmd?.command) {
    case 'start':
    case 'help':
      return sendText(chatId, HELP_TEXT);
    case 'brief':
      await sendText(chatId, 'Putting your brief together. With a cold cache this can take up to 3 minutes.');
      return runBrief({ chatId, skipClosed: false });
    case 'list': {
      const { symbols, source } = await briefSymbols();
      const from = { app: 'your app watchlist', env: 'BRIEF_SYMBOLS in Vercel', default: 'the app\'s default list' }[source];
      return sendText(chatId, `The brief covers ${esc(symbols.join(', '))} (from ${from}).${source === 'app' ? '' : `\n${LINK_TIP}`}`);
    }
    case 'link':
      return linkWatchlist(chatId, message, cmd.arg);
    case 'unlink':
      await redis(['DEL', BOT_KEYS.watchlist]);
      return sendText(chatId, 'Unlinked. The brief uses the default list again.');
    default: {
      // Plain text, /price AAPL, or /aapl.
      const text = cmd ? (cmd.command === 'price' || cmd.command === 'p' ? cmd.arg : `${cmd.command} ${cmd.arg}`) : message.text;
      const symbols = parseTickers(text);
      if (!symbols.length) return sendText(chatId, 'Send a ticker like <code>AAPL</code>, or /help to see what I can do.');
      return replyWithTickers(chatId, symbols);
    }
  }
}

async function telegramRoute(request) {
  const { token, chatId } = telegramConfig();
  if (!token) throw new HttpError(501, 'Telegram bot is not set up: add TELEGRAM_BOT_TOKEN');
  if (request.method !== 'POST') throw new HttpError(405, 'Method not allowed');
  if (!(await sameSecret(request.headers.get('x-telegram-bot-api-secret-token'), await webhookSecret(token)))) {
    throw new HttpError(401, 'Unknown caller');
  }
  const update = await request.json().catch(() => null);
  const message = update?.message;
  const ok = json(200, { ok: true });
  if (!message?.text || message.chat?.id == null) return ok;
  // Telegram re-sends an update when the answer is slow (a cold brief); handle each once.
  if (update.update_id != null) {
    const fresh = await redis(['SET', `bot:update:${update.update_id}`, '1', 'NX', 'EX', '86400']).catch(() => 'OK');
    if (fresh === null) return ok;
  }
  const from = String(message.chat.id);
  try {
    if (!chatId) {
      // First-time setup: tell the sender their chat id, and nothing else.
      await sendText(from, `Hi! Your chat id is <code>${esc(from)}</code>.\nAdd it in Vercel as <b>TELEGRAM_CHAT_ID</b> and redeploy. After that this bot answers only you.`);
    } else if (from === chatId) {
      await handleBotMessage(chatId, message);
    }
    // Anyone else: ignored. This bot is private.
  } catch (err) {
    await sendText(from === chatId ? chatId : from, `Sorry, something went wrong: ${esc(err.message)}`).catch(() => {});
  }
  // Always 200, so Telegram doesn't keep re-sending a message that failed.
  return ok;
}

/** Vercel cron calls this every weekday with "Authorization: Bearer <CRON_SECRET>". */
async function briefRoute(request, url) {
  const { token, chatId } = telegramConfig();
  const secret = process.env.CRON_SECRET?.trim();
  if (!token || !chatId || !secret) throw new HttpError(501, 'Brief is not set up: add TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID and CRON_SECRET');
  const auth = request.headers.get('authorization') || '';
  if (!(await sameSecret(auth.replace(/^Bearer\s+/i, ''), secret))) throw new HttpError(401, 'Unauthorized');
  const result = await runBrief({ chatId, skipClosed: url.searchParams.get('force') !== '1' });
  return json(200, result);
}

/**
 * One-time setup, opened in a browser on the app's main domain:
 * https://<your-app>/api/telegram-setup?key=<CRON_SECRET>
 * Points the bot's webhook at this site and fills in its command menu.
 */
async function telegramSetupRoute(url) {
  const { token } = telegramConfig();
  const secret = process.env.CRON_SECRET?.trim();
  if (!token || !secret) throw new HttpError(501, 'Add TELEGRAM_BOT_TOKEN and CRON_SECRET in Vercel, redeploy, then open this page again');
  if (!(await sameSecret(url.searchParams.get('key'), secret))) throw new HttpError(401, 'Wrong key: use ?key= with your CRON_SECRET');
  const webhook = `${url.origin}/api/telegram`;
  await telegram('setWebhook', { url: webhook, secret_token: await webhookSecret(token), allowed_updates: ['message'], drop_pending_updates: true });
  await telegram('setMyCommands', { commands: BOT_COMMANDS });
  return json(200, { ok: true, webhook, next: 'Open your bot in Telegram and send /start' });
}

/** Web-standard request handler for every /api/* route. */
export async function handleApiRequest(request) {
  const url = new URL(request.url);
  try {
    if (routeOf(url) === 'watchlist') return await watchlistRoute(request);
    if (routeOf(url) === 'telegram') return await telegramRoute(request);
    if (routeOf(url) === 'brief') return await briefRoute(request, url);
    if (routeOf(url) === 'telegram-setup') return await telegramSetupRoute(url);
    if (request.method !== 'GET') return json(405, { error: 'Method not allowed' });
    return await route(url);
  } catch (err) {
    return json(err.status || 500, { error: err.message || 'Server error' });
  }
}
