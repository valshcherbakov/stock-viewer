// Pure helpers shared by the API server. Kept free of network and process
// state so they are easy to unit test.

export const MAX_SYMBOLS = 30;
const SYMBOL_RE = /^[A-Z][A-Z0-9.-]{0,9}$/;

export function normalizeSymbol(raw) {
  const s = String(raw ?? '').trim().toUpperCase();
  return SYMBOL_RE.test(s) ? s : null;
}

/** Parse "aapl, msft" into unique valid symbols. Invalid entries are dropped. */
export function parseSymbolList(raw) {
  const out = [];
  for (const part of String(raw ?? '').split(',')) {
    const s = normalizeSymbol(part);
    if (s && !out.includes(s)) out.push(s);
  }
  return out.slice(0, MAX_SYMBOLS);
}

// ---------- Watchlist sync codes ----------
// A sync code is a private random code (16 characters from a 32-letter alphabet,
// about 80 bits) shared between a user's devices. Only its SHA-256 hash is stored.
export const SYNC_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** "abcd-efgh-…" -> "ABCDEFGH…", or null when it isn't a valid code. */
export function normalizeSyncCode(raw) {
  const s = String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (s.length < 16 || s.length > 64) return null;
  for (const ch of s) if (!SYNC_ALPHABET.includes(ch)) return null;
  return s;
}

export async function syncKey(code) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`stock-viewer:${code}`)));
  return `watchlist:${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** Validate a saved watchlist body: { symbols: [...], updatedAt: ms }. */
export function parseSavedWatchlist(body) {
  if (!body || !Array.isArray(body.symbols)) return null;
  const symbols = parseSymbolList(body.symbols.join(','));
  const updatedAt = Number(body.updatedAt);
  return { symbols, updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : Date.now() };
}

// Chart ranges -> Twelve Data time_series parameters and how long to cache.
export const RANGES = {
  '1D': { interval: '5min', outputsize: 78, ttlMs: 5 * 60_000 },
  '1W': { interval: '1h', outputsize: 40, ttlMs: 60 * 60_000 },
  '1M': { interval: '1day', outputsize: 22, ttlMs: 6 * 60 * 60_000 },
  '1Y': { interval: '1week', outputsize: 52, ttlMs: 12 * 60 * 60_000 },
};

/** Finnhub /quote -> our quote shape. Returns null for unknown symbols. */
export function parseFinnhubQuote(symbol, q) {
  if (!q || typeof q.c !== 'number' || (q.c === 0 && !q.t)) return null;
  return {
    symbol,
    price: q.c,
    change: q.d ?? q.c - q.pc,
    changePercent: q.dp ?? (q.pc ? ((q.c - q.pc) / q.pc) * 100 : 0),
    open: q.o,
    high: q.h,
    low: q.l,
    prevClose: q.pc,
    time: q.t ? q.t * 1000 : Date.now(),
  };
}

/**
 * Twelve Data /time_series -> points oldest-first. For intraday series it also
 * sums the volume of the latest trading day.
 */
export function parseTwelveSeries(body) {
  if (!body || body.status === 'error') {
    const err = new Error(body?.message || 'Twelve Data returned an error');
    err.status = body?.code === 429 ? 429 : body?.code === 404 || body?.code === 400 ? 404 : 502;
    throw err;
  }
  const values = Array.isArray(body.values) ? [...body.values].reverse() : [];
  const points = values
    .map((v) => ({ t: v.datetime, c: Number(v.close), v: Number(v.volume) || 0 }))
    .filter((p) => Number.isFinite(p.c));
  const lastDay = points.length ? points[points.length - 1].t.slice(0, 10) : null;
  const dayVolume = points.filter((p) => p.t.slice(0, 10) === lastDay).reduce((sum, p) => sum + p.v, 0);
  return { points: points.map(({ t, c }) => ({ t, c })), dayVolume };
}

/** Small TTL cache that also shares in-flight lookups for the same key. */
export function createCache(now = () => Date.now()) {
  const store = new Map();
  return {
    async get(key, ttlMs, load) {
      const hit = store.get(key);
      if (hit && (hit.pending || hit.expires > now())) return hit.pending ?? hit.value;
      const pending = Promise.resolve().then(load);
      store.set(key, { pending });
      try {
        const value = await pending;
        store.set(key, { value, expires: now() + ttlMs });
        return value;
      } catch (err) {
        store.delete(key);
        throw err;
      }
    },
  };
}

/**
 * Keeps calls under a per-minute limit (and an optional daily cap) by waiting
 * for a free slot. Fails with status 429 instead if the wait would exceed maxWaitMs.
 */
export function createRateLimiter({ perMinute, perDay = Infinity, maxWaitMs = Infinity, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const recent = [];
  let day = new Date(now()).toISOString().slice(0, 10);
  let usedToday = 0;
  let chain = Promise.resolve();

  async function slot(waitLimit = maxWaitMs) {
    const today = new Date(now()).toISOString().slice(0, 10);
    if (today !== day) { day = today; usedToday = 0; }
    if (usedToday >= perDay) {
      const err = new Error('Daily API limit reached. Charts will be back tomorrow.');
      err.status = 429;
      throw err;
    }
    for (;;) {
      while (recent.length && now() - recent[0] >= 60_000) recent.shift();
      if (recent.length < perMinute) break;
      const wait = 60_000 - (now() - recent[0]) + 50;
      if (wait > waitLimit) {
        const err = new Error('Rate limit reached, try again in a minute');
        err.status = 429;
        throw err;
      }
      await sleep(wait);
    }
    recent.push(now());
    usedToday += 1;
  }

  return {
    /** Run fn in the next free slot. opts.maxWaitMs overrides the wait limit (the daily brief may wait longer). */
    run(fn, opts = {}) {
      const turn = chain.then(() => slot(opts.maxWaitMs ?? maxWaitMs));
      chain = turn.catch(() => {});
      return turn.then(fn);
    },
    get usedToday() { return usedToday; },
  };
}

// ---------- Sample data, used when an API key is missing ----------

export const SAMPLE_NAMES = {
  AAPL: 'Apple Inc', MSFT: 'Microsoft Corp', NVDA: 'NVIDIA Corp', TSLA: 'Tesla Inc', AMZN: 'Amazon.com Inc',
  GOOGL: 'Alphabet Inc', META: 'Meta Platforms Inc', SPY: 'SPDR S&P 500 ETF Trust', QQQ: 'Invesco QQQ Trust',
};

function seed(s) {
  let h = 7;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) % 100003;
  return h;
}

function walk(key, n) {
  let x = seed(key);
  let v = 100;
  const out = [];
  for (let i = 0; i < n; i++) {
    x = (x * 9301 + 49297) % 233280;
    v += (x / 233280 - 0.48) * 1.5;
    out.push(v);
  }
  return out;
}

function basePrice(symbol) {
  const s = seed(symbol);
  return 40 + (s % 460) + (s % 97) / 100;
}

const round2 = (n) => Math.round(n * 100) / 100;

export function sampleQuote(symbol, nowMs = Date.now()) {
  const prevClose = round2(basePrice(symbol));
  const day = walk(symbol + ':1D', 78);
  const minute = Math.floor(nowMs / 60_000);
  const jitter = ((seed(symbol + minute) % 100) - 50) / 10000;
  const price = round2(prevClose * (day[day.length - 1] / 100 + jitter));
  return {
    symbol,
    name: SAMPLE_NAMES[symbol] ?? `${symbol} (sample)`,
    price,
    change: round2(price - prevClose),
    changePercent: round2(((price - prevClose) / prevClose) * 100),
    open: round2(prevClose * (day[0] / 100)),
    high: round2(prevClose * (Math.max(...day, price / prevClose * 100) / 100)),
    low: round2(prevClose * (Math.min(...day, price / prevClose * 100) / 100)),
    prevClose,
    time: nowMs,
  };
}

export function sampleHistory(symbol, range, nowMs = Date.now()) {
  const cfg = RANGES[range];
  const prevClose = basePrice(symbol);
  const values = walk(`${symbol}:${range}`, cfg.outputsize);
  const stepMs = { '1D': 5 * 60_000, '1W': 3_600_000, '1M': 86_400_000, '1Y': 7 * 86_400_000 }[range];
  const points = values.map((v, i) => ({
    t: new Date(nowMs - (values.length - 1 - i) * stepMs).toISOString().slice(0, 19).replace('T', ' '),
    c: round2(prevClose * (v / 100)),
  }));
  return { points, dayVolume: range === '1D' ? (seed(symbol) % 80 + 5) * 1_130_000 : 0 };
}

export function sampleDetails(symbol) {
  const p = basePrice(symbol);
  return { symbol, name: SAMPLE_NAMES[symbol] ?? `${symbol} (sample)`, week52High: round2(p * 1.31), week52Low: round2(p * 0.72) };
}

// ---------- Adviser signals ----------
// About 10 months of daily closes: enough for a 200-day average. One Twelve Data
// call per symbol, cached for 6 hours (at most 4 calls a day per symbol).
export const ADVICE_SERIES = { interval: '1day', outputsize: 220, ttlMs: 6 * 60 * 60_000 };

export function sampleDaily(symbol, nowMs = Date.now()) {
  const prevClose = basePrice(symbol);
  const values = walk(`${symbol}:daily`, ADVICE_SERIES.outputsize);
  const last = values[values.length - 1];
  return {
    points: values.map((v, i) => ({
      t: new Date(nowMs - (values.length - 1 - i) * 86_400_000).toISOString().slice(0, 10),
      c: round2(prevClose * (v / last)),
    })),
    dayVolume: 0,
  };
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Simple moving average of the last n closes, or null with too little data. */
export function sma(closes, n) {
  return closes.length >= n ? mean(closes.slice(-n)) : null;
}

/** 14-day RSI with Wilder smoothing, or null with too little data. */
export function rsi(closes, n = 14) {
  if (closes.length <= n) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= n; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gain += d; else loss -= d;
  }
  gain /= n;
  loss /= n;
  for (let i = n + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gain = (gain * (n - 1) + Math.max(d, 0)) / n;
    loss = (loss * (n - 1) + Math.max(-d, 0)) / n;
  }
  if (loss === 0) return 100;
  return 100 - 100 / (1 + gain / loss);
}

const pctChange = (closes, back) =>
  closes.length > back ? ((closes[closes.length - 1] - closes[closes.length - 1 - back]) / closes[closes.length - 1 - back]) * 100 : null;
const money = (n) => `$${n.toFixed(2)}`;

/**
 * Rule-based read of trend, momentum and range for one stock.
 * closes: daily closes, oldest first. price: latest price.
 * Returns a verdict ('buy' | 'hold' | 'sell'), plain-English reasons and an entry note.
 */
export function computeSignals({ closes, price, week52High = null, week52Low = null }) {
  const p = price ?? closes[closes.length - 1];
  const m = {
    price: p,
    sma50: sma(closes, 50),
    sma200: sma(closes, 200),
    rsi: rsi(closes),
    support: closes.length >= 20 ? Math.min(...closes.slice(-20)) : null,
    resistance: closes.length >= 20 ? Math.max(...closes.slice(-20)) : null,
    change1M: pctChange(closes, 21),
    change6M: pctChange(closes, 126),
    week52High,
    week52Low,
    range52: week52High != null && week52Low != null && week52High > week52Low ? (p - week52Low) / (week52High - week52Low) : null,
  };
  if (m.sma50 == null || m.rsi == null) {
    return { verdict: 'hold', label: 'Not enough data', score: 0, reasons: ['Less than 50 days of price history, so there is no trend to read yet.'], entry: null, metrics: m };
  }

  let score = 0;
  const reasons = [];
  if (p > m.sma50) {
    score += 1;
    reasons.push(`Price is above its 50-day average (${money(m.sma50)}): the short-term trend is up.`);
  } else {
    score -= 1;
    reasons.push(`Price is below its 50-day average (${money(m.sma50)}): the short-term trend is down.`);
  }
  if (m.sma200 != null) {
    if (m.sma50 > m.sma200) {
      score += 1;
      reasons.push(`The 50-day average is above the 200-day (${money(m.sma200)}): the long-term trend is up.`);
    } else {
      score -= 1;
      reasons.push(`The 50-day average is below the 200-day (${money(m.sma200)}): the long-term trend is down.`);
    }
  }
  const r = Math.round(m.rsi);
  if (m.rsi >= 70) {
    score -= 1;
    reasons.push(`RSI is ${r} (above 70): overbought, so a pullback is common from here.`);
  } else if (m.rsi <= 30) {
    score += 1;
    reasons.push(`RSI is ${r} (below 30): oversold, so a bounce is common from here.`);
  } else {
    reasons.push(`RSI is ${r}: momentum is neither stretched nor washed out.`);
  }
  if (m.range52 != null) {
    const at = Math.round(m.range52 * 100);
    if (m.range52 >= 0.9) reasons.push(`It trades near its 52-week high (${at}% of the range).`);
    else if (m.range52 <= 0.1) reasons.push(`It trades near its 52-week low (${at}% of the range).`);
    else reasons.push(`It sits at ${at}% of its 52-week range.`);
  }

  const verdict = score >= 2 ? 'buy' : score <= -2 ? 'sell' : 'hold';
  const label = { buy: 'Leaning buy', hold: 'Hold / wait', sell: 'Leaning sell' }[verdict];
  let entry;
  if (verdict === 'buy') {
    entry = m.rsi > 60
      ? `The trend is up but stretched. A pullback toward the 50-day average (${money(m.sma50)}) would be a better entry than buying all at once now.`
      : `The trend is up and not stretched. Buying in parts is reasonable here; recent support is near ${money(m.support)}.`;
  } else if (verdict === 'sell') {
    entry = `The trend is down. Before buying, wait for a close back above the 50-day average (${money(m.sma50)}). If you hold it, a stop below recent support (${money(m.support)}) limits the loss.`;
  } else {
    entry = p > m.sma50
      ? `Signals are mixed. A dip toward recent support (${money(m.support)}) would be a lower-risk entry.`
      : `Signals are mixed. A close back above the 50-day average (${money(m.sma50)}) would confirm the trend is turning up.`;
  }
  return { verdict, label, score, reasons, entry, metrics: m };
}
