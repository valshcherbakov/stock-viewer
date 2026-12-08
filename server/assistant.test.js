import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildBrief, formatAskAnswer, nyDate, parseSpokenQuery, pickSearchResult, shortName, shortReason, tradedToday,
} from './assistant.js';
import { createRateLimiter } from './lib.js';
import { handleApiRequest } from './api.js';

describe('parseSpokenQuery', () => {
  it('treats capitals, $ and spelled-out letters as a ticker', () => {
    expect(parseSpokenQuery('AAPL')).toEqual({ ticker: 'AAPL' });
    expect(parseSpokenQuery('$tsla')).toEqual({ ticker: 'TSLA' });
    expect(parseSpokenQuery('A A P L')).toEqual({ ticker: 'AAPL' });
    expect(parseSpokenQuery('N. V. D. A.')).toEqual({ ticker: 'NVDA' });
    expect(parseSpokenQuery('BRK.B')).toEqual({ ticker: 'BRK.B' });
  });

  it('treats words as a name to look up, without the filler', () => {
    expect(parseSpokenQuery('Apple.')).toEqual({ query: 'Apple' });
    expect(parseSpokenQuery('check the Tesla stock please')).toEqual({ query: 'Tesla' });
    expect(parseSpokenQuery("how's Microsoft doing today?")).toEqual({ query: 'Microsoft' });
    expect(parseSpokenQuery('Ford')).toEqual({ query: 'Ford' });
    expect(parseSpokenQuery('   ')).toEqual({ query: '' });
  });
});

describe('pickSearchResult', () => {
  const results = [
    { symbol: 'FORD', description: 'FORWARD INDUSTRIES INC', type: 'Common Stock' },
    { symbol: 'F', description: 'FORD MOTOR CO', type: 'Common Stock' },
    { symbol: 'F.MX', description: 'FORD MOTOR CO', type: 'Common Stock' },
  ];

  it('prefers the company whose name starts with what was said', () => {
    expect(pickSearchResult(results, 'Ford')).toBe('F');
  });

  it('falls back to the top US listing and skips foreign or odd types', () => {
    expect(pickSearchResult([{ symbol: 'GOOGL.MX', description: 'ALPHABET', type: 'Common Stock' }, { symbol: 'GOOGL', description: 'ALPHABET INC-CL A', type: 'Common Stock' }], 'Google')).toBe('GOOGL');
    expect(pickSearchResult([{ symbol: 'XYZW', description: 'X', type: 'Warrant' }], 'x')).toBeNull();
    expect(pickSearchResult(undefined, 'x')).toBeNull();
  });
});

describe('spoken answers', () => {
  const q = (symbol, name, price, changePercent, time = Date.now()) => ({ symbol, name, price, change: (price * changePercent) / 100, changePercent, time });
  const METRICS = {
    buy: { price: 110, sma50: 100, sma200: 90, rsi: 55 },
    sell: { price: 80, sma50: 90, sma200: 100, rsi: 25 },
    hold: { price: 110, sma50: 100, sma200: 120, rsi: 50 },
  };
  const adv = (verdict, name) => ({ verdict, name, label: verdict, reasons: ['Price is above its 50-day average.'], entry: 'Buying in parts is reasonable here.', metrics: METRICS[verdict] });

  it('shortens company names', () => {
    expect(shortName('Apple Inc', 'AAPL')).toBe('Apple');
    expect(shortName('NVIDIA Corp', 'NVDA')).toBe('NVIDIA');
    expect(shortName('Meta Platforms Inc', 'META')).toBe('Meta');
    expect(shortName('ZZZ (sample)', 'ZZZ')).toBe('ZZZ');
    expect(shortName('', 'ZZZ')).toBe('ZZZ');
  });

  it('answers one stock in words, with reasons on request', () => {
    const one = { symbol: 'AAPL', quote: q('AAPL', 'Apple Inc', 187.234, 0.76), advice: adv('buy', 'Apple Inc') };
    const short = formatAskAnswer(one);
    expect(short).toMatch(/^Apple, A A P L, is at \$187\.23, up 0\.8% today\. The adviser says leaning buy\. Buying in parts/);
    expect(short).not.toMatch(/50-day/);
    expect(short).toMatch(/not financial advice/);
    expect(formatAskAnswer(one, { detail: true })).toMatch(/50-day average/);
    expect(formatAskAnswer({ symbol: 'TSLA', quote: q('TSLA', 'Tesla Inc', 300, -3.14), advice: null })).toMatch(/down 3\.1% today\. The adviser read is not available/);
  });

  const items = () => [
    { symbol: 'AAPL', quote: q('AAPL', 'Apple Inc', 200, 0.5), advice: adv('buy', 'Apple Inc') },
    { symbol: 'NVDA', quote: q('NVDA', 'NVIDIA Corp', 120, 4.2), advice: adv('hold', 'NVIDIA Corp') },
    { symbol: 'TSLA', quote: q('TSLA', 'Tesla Inc', 300, -3.1), advice: adv('sell', 'Tesla Inc') },
    { symbol: 'MSFT', quote: q('MSFT', 'Microsoft Corp', 400, 0.1), advice: null, adviceError: 'Rate limit reached, try again in a minute' },
    { symbol: 'XYZ', quote: null, advice: null },
  ];

  it('speaks a short brief: movers, adviser changes, buy and sell lists', () => {
    const { text, verdicts } = buildBrief(items(), { AAPL: 'hold', NVDA: 'hold' });
    expect(text).toMatch(/^Here is your stock brief for \w+day, \w+ \d+\./);
    expect(text).toMatch(/Big movers: NVIDIA is up 4\.2% at \$120\.00; Tesla is down 3\.1% at \$300\.00\./);
    expect(text).toMatch(/Apple went from hold to buy/);
    expect(text).not.toMatch(/NVIDIA went from/);
    expect(text).toMatch(/Here is the adviser's advice\. Apple: leaning buy, uptrend\. Tesla: leaning sell, downtrend, oversold\. NVIDIA: hold and wait, bouncing within a longer downtrend\./);
    expect(text).toMatch(/For Apple: Buying in parts/);
    expect(text).toMatch(/couldn't get advice for one more stock yet \(the free chart data allows 8 lookups a minute\)/);
    expect(text).toMatch(/couldn't get a price for X Y Z/);
    expect(text).not.toMatch(/market is closed/);
    expect(verdicts).toEqual({ AAPL: 'buy', NVDA: 'hold', TSLA: 'sell' });
  });

  it('says plainly when no advice could load', () => {
    const none = [{ symbol: 'AAPL', quote: q('AAPL', 'Apple Inc', 200, 0.5), advice: null, adviceError: 'Daily API limit reached. Charts will be back tomorrow.' }];
    expect(buildBrief(none).text).toMatch(/couldn't get the adviser's advice this time \(the free chart data limit for today is used up\)/);
    expect(buildBrief(none, {}, { style: 'text' }).text).toMatch(/No adviser read yet for 1 \(the free chart data limit/);
  });

  it('writes a full text brief with arrows and signs', () => {
    const { text } = buildBrief(items(), {}, { style: 'text' });
    expect(text).toMatch(/▲ NVDA \+4\.20% at \$120\.00/);
    expect(text).toMatch(/▼ TSLA −3\.10% at \$300\.00/);
    expect(text).toMatch(/All stocks:\nNVDA .*\nAAPL .*· buy\nMSFT .*\nTSLA .*· sell/);
    expect(text).toMatch(/No price for XYZ/);
  });

  it('says when the market did not trade today', () => {
    const now = Date.parse('2026-12-07T16:00:00Z');
    const stale = [{ symbol: 'AAPL', quote: q('AAPL', 'Apple Inc', 200, 0.5, Date.parse('2026-12-04T21:00:00Z')), advice: null }];
    expect(buildBrief(stale, {}, { nowMs: now }).text).toMatch(/market is closed today/);
    expect(buildBrief(stale, {}, { nowMs: now }).text).toMatch(/No big moves: all 1 of your stocks/);
  });
});

describe('shortReason', () => {
  it('names the trend and stretched momentum in a few words', () => {
    expect(shortReason({ metrics: { price: 110, sma50: 100, sma200: 90, rsi: 75 } })).toBe('uptrend, overbought');
    expect(shortReason({ metrics: { price: 90, sma50: 100, sma200: 110, rsi: 50 } })).toBe('downtrend');
    expect(shortReason({ metrics: { price: 90, sma50: 100, sma200: 90, rsi: 50 } })).toBe('dipping within a longer uptrend');
    expect(shortReason({ metrics: { price: 90, sma50: 100, sma200: null, rsi: 20 } })).toBe('downtrend, oversold');
    expect(shortReason({ metrics: {} })).toBe('not enough history yet');
  });
});

describe('market day and rate limiter helpers', () => {
  it('knows whether the market traded today in New York', () => {
    const now = Date.parse('2026-12-08T16:00:00Z');
    expect(nyDate(now)).toBe('2026-12-08');
    expect(tradedToday([{ time: Date.parse('2026-12-08T15:00:00Z') }], now)).toBe(true);
    expect(tradedToday([{ time: Date.parse('2026-12-05T20:59:00Z') }, null], now)).toBe(false);
  });

  it('lets one call cap its own wait', async () => {
    let t = 0;
    const limit = createRateLimiter({ perMinute: 1, maxWaitMs: 70_000, now: () => t, sleep: async (ms) => { t += ms; } });
    await limit.run(() => 'first');
    await expect(limit.run(() => 'second', { maxWaitMs: 0 })).rejects.toMatchObject({ status: 429 });
    await expect(limit.run(() => 'third')).resolves.toBe('third');
  });
});

// ---------- Routes, with sample market data ----------

describe('ask and brief routes (sample data)', () => {
  const realFetch = globalThis.fetch;
  const call = async (path, headers = {}) => {
    const res = await handleApiRequest(new Request(`http://localhost${path}`, { headers }));
    return { status: res.status, type: res.headers.get('content-type'), body: await res.text() };
  };

  beforeEach(() => {
    delete process.env.FINNHUB_API_KEY;
    delete process.env.TWELVE_DATA_API_KEY;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    delete process.env.SYNC_MEMORY_STORE;
    delete process.env.FINNHUB_API_KEY;
  });

  it('answers a spoken name or ticker in plain text', async () => {
    const byName = await call('/api/ask?q=Apple');
    expect(byName.status).toBe(200);
    expect(byName.type).toMatch(/text\/plain/);
    expect(byName.body).toMatch(/^Apple, A A P L, is at \$\d+\.\d\d, (up|down) /);
    expect(byName.body).toMatch(/The adviser says (leaning buy|hold and wait|leaning sell)/);
    const spelled = await call('/api?route=ask&q=N%20V%20D%20A');
    expect(spelled.body).toMatch(/^NVIDIA, N V D A/);
    expect((await call('/api/ask?q=')).status).toBe(400);
  });

  it('looks a name up with Finnhub search and caches it', async () => {
    process.env.FINNHUB_API_KEY = 'test';
    const urls = [];
    globalThis.fetch = vi.fn(async (url) => {
      const u = String(url);
      urls.push(u);
      if (u.includes('/search')) return Response.json({ count: 2, result: [{ symbol: 'FORD', description: 'FORWARD INDUSTRIES', type: 'Common Stock' }, { symbol: 'F', description: 'FORD MOTOR CO', type: 'Common Stock' }] });
      if (u.includes('/quote')) return Response.json({ c: 11.5, d: 0.1, dp: 0.88, h: 12, l: 11, o: 11.2, pc: 11.4, t: Math.floor(Date.now() / 1000) });
      if (u.includes('profile2')) return Response.json({ name: 'Ford Motor Co' });
      return Response.json({ metric: {} });
    });
    const res = await call('/api/ask?q=Ford');
    expect(res.body).toMatch(/^Ford Motor, F, is at \$11\.50, up 0\.9% today/);
    await call('/api/ask?q=ford');
    expect(urls.filter((u) => u.includes('/search')).length).toBe(1);
    expect(urls.find((u) => u.includes('/search'))).toMatch(/q=Ford&exchange=US/);
  });

  it('says so when a stock is not found', async () => {
    process.env.FINNHUB_API_KEY = 'test';
    globalThis.fetch = vi.fn(async (url) => (String(url).includes('/search') ? Response.json({ count: 0, result: [] }) : Response.json({ c: 0, d: null, dp: null, t: 0 })));
    const res = await call('/api/ask?q=Banana%20Republic%20Things');
    expect(res.body).toMatch(/couldn't find a stock called Banana Republic Things/);
  });

  it('briefs the default list without a sync code', async () => {
    const res = await call('/api/brief');
    expect(res.status).toBe(200);
    expect(res.type).toMatch(/text\/plain/);
    expect(res.body).toMatch(/^Here is your stock brief/);
    expect(res.body).toMatch(/not financial advice/);
    const full = await call('/api/brief?style=text');
    for (const s of ['AAPL', 'MSFT', 'NVDA', 'TSLA', 'AMZN']) expect(full.body).toContain(s);
  });

  it('briefs the synced watchlist and remembers verdicts per list', async () => {
    process.env.SYNC_MEMORY_STORE = '1';
    const code = 'QRST-QRST-QRST-QRST';
    await handleApiRequest(new Request('http://localhost/api/watchlist', {
      method: 'PUT', headers: { 'x-sync-code': code, 'content-type': 'application/json' }, body: JSON.stringify({ symbols: ['META', 'QQQ'], updatedAt: 5 }),
    }));
    const res = await call('/api/brief?style=text', { 'x-sync-code': code.toLowerCase() });
    expect(res.body).toMatch(/META/);
    expect(res.body).toMatch(/QQQ/);
    expect(res.body).not.toMatch(/AAPL/);
    // Same verdicts the second time: no adviser changes to report.
    const again = await call('/api/brief?style=text', { 'x-sync-code': code });
    expect(again.body).toMatch(/Adviser changes:\nNo changes\./);
  });

  it('explains a bad or unknown sync code', async () => {
    process.env.SYNC_MEMORY_STORE = '1';
    expect((await call('/api/brief', { 'x-sync-code': 'nope' })).status).toBe(400);
    expect((await call('/api/brief', { 'x-sync-code': 'ZZZZ-ZZZZ-ZZZZ-ZZZZ' })).body).toMatch(/couldn't find a watchlist/);
  });

  it('warms adviser data for brief lists once a day, then answers from the cache', async () => {
    process.env.SYNC_MEMORY_STORE = '1';
    process.env.TWELVE_DATA_API_KEY = 'test-twelve';
    const twelve = [];
    globalThis.fetch = vi.fn(async (url) => {
      const u = new URL(String(url));
      if (u.hostname !== 'api.twelvedata.com') throw new Error(`unexpected ${u}`);
      twelve.push(u.searchParams.get('symbol'));
      const values = Array.from({ length: 220 }, (_, i) => ({ datetime: `2026-01-01 00:00:${String(i).padStart(3, '0')}`, close: String(100 + i * 0.1), volume: '1' }));
      return Response.json({ status: 'ok', values });
    });
    const code = 'WARM-WARM-WARM-WARM';
    await handleApiRequest(new Request('http://localhost/api/watchlist', {
      method: 'PUT', headers: { 'x-sync-code': code, 'content-type': 'application/json' }, body: JSON.stringify({ symbols: ['WRMA', 'WRMB'], updatedAt: 5 }),
    }));
    // Without the brief having been used, nothing is warmed.
    let res = await handleApiRequest(new Request('http://localhost/api/warm'));
    expect(await res.json()).toMatchObject({ lists: expect.any(Number), warmed: expect.any(Number) });
    expect(twelve).not.toContain('WRMA');

    // The brief registers the list (by its hash) and loads both stocks once.
    const brief = await call('/api/brief', { 'x-sync-code': code });
    expect(brief.body).toMatch(/adviser's advice/);
    expect(twelve.filter((s) => s.startsWith('WRM')).sort()).toEqual(['WRMA', 'WRMB']);

    // Warming now covers the list but costs no new calls: the data is already loaded today.
    res = await handleApiRequest(new Request('http://localhost/api/warm'));
    const warm = await res.json();
    expect(warm.warmed).toBeGreaterThanOrEqual(2);
    expect(warm.failed).toEqual([]);
    expect(twelve.filter((s) => s.startsWith('WRM'))).toHaveLength(2);
    delete process.env.TWELVE_DATA_API_KEY;
  });

  it('warm-up does nothing without a Twelve Data key', async () => {
    const res = await handleApiRequest(new Request('http://localhost/api/warm'));
    expect(await res.json()).toMatchObject({ warmed: 0 });
  });
});
