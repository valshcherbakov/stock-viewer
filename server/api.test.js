import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleApiRequest } from './api.js';

const get = async (path) => {
  const res = await handleApiRequest(new Request(`http://localhost${path}`));
  return { status: res.status, body: await res.json() };
};

describe('API handler (sample data, no keys)', () => {
  beforeEach(() => {
    delete process.env.FINNHUB_API_KEY;
    delete process.env.TWELVE_DATA_API_KEY;
  });

  it('reports sample sources and not-connected providers', async () => {
    const { status, body } = await get('/api/status');
    expect(status).toBe(200);
    expect(body.quotes).toBe('sample');
    expect(body.history).toBe('sample');
    for (const p of ['finnhub', 'twelvedata']) {
      expect(body.providers[p]).toMatchObject({ configured: false, ok: false });
      expect(body.providers[p].message).toMatch(/No API key/);
    }
  });

  it('routes by path (local server) and by ?route= (Vercel rewrite)', async () => {
    const byPath = await get('/api/quotes?symbols=AAPL,MSFT');
    const byRewrite = await get('/api?route=quotes&symbols=AAPL,MSFT');
    expect(byPath.status).toBe(200);
    expect(byPath.body.quotes.map((q) => q.symbol)).toEqual(['AAPL', 'MSFT']);
    expect(byRewrite.body.quotes.map((q) => q.symbol)).toEqual(['AAPL', 'MSFT']);
  });

  it('returns history for each range', async () => {
    for (const range of ['1D', '1W', '1M', '1Y']) {
      const { status, body } = await get(`/api/history?symbol=NVDA&range=${range}`);
      expect(status).toBe(200);
      expect(body.points.length).toBeGreaterThan(10);
    }
  });

  it('lets the CDN cache successful history but never errors', async () => {
    const ok = await handleApiRequest(new Request('http://localhost/api/history?symbol=AAPL&range=1M'));
    expect(ok.headers.get('Cache-Control')).toMatch(/s-maxage=21600/);
    const bad = await handleApiRequest(new Request('http://localhost/api/history?symbol=AAPL&range=9Y'));
    expect(bad.headers.get('Cache-Control')).toBe('no-store');
    const status = await handleApiRequest(new Request('http://localhost/api/status'));
    expect(status.headers.get('Cache-Control')).toBe('no-store');
  });

  it('rejects bad input', async () => {
    expect((await get('/api/quotes?symbols=$$$')).status).toBe(400);
    expect((await get('/api/history?symbol=AAPL&range=5Y')).status).toBe(400);
    expect((await get('/api/nope')).status).toBe(404);
    const post = await handleApiRequest(new Request('http://localhost/api/status', { method: 'POST' }));
    expect(post.status).toBe(405);
  });
});

describe('API handler connection checks (keys set, providers mocked)', () => {
  const realFetch = globalThis.fetch;
  let calls;

  beforeEach(() => {
    calls = [];
    process.env.FINNHUB_API_KEY = 'test-finnhub';
    process.env.TWELVE_DATA_API_KEY = 'test-twelve';
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    delete process.env.FINNHUB_API_KEY;
    delete process.env.TWELVE_DATA_API_KEY;
  });

  it('shows green for working keys and red for a rejected key', async () => {
    globalThis.fetch = vi.fn(async (url) => {
      calls.push(String(url));
      if (String(url).includes('finnhub.io')) {
        if (String(url).includes('/quote')) return Response.json({ c: 10, d: 1, dp: 10, h: 11, l: 9, o: 9, pc: 9, t: 1 });
        return Response.json({ name: 'Apple Inc' });
      }
      // Twelve Data reports a bad key in a 200 response.
      return Response.json({ code: 401, status: 'error', message: '**apikey** parameter is incorrect' });
    });
    const { body } = await get('/api/status');
    expect(body.providers.finnhub).toMatchObject({ configured: true, ok: true, message: 'Connected' });
    expect(body.providers.twelvedata).toMatchObject({ configured: true, ok: false });
    expect(body.providers.twelvedata.message).toMatch(/apikey/);
    expect(calls.some((u) => u.includes('api_usage'))).toBe(true);
  });
});

describe('watchlist sync', () => {
  const code = 'ABCD-EFGH-JKLM-NPQR';
  const call = async (method, body, headers = { 'x-sync-code': code }) => {
    const res = await handleApiRequest(new Request('http://localhost/api/watchlist', {
      method, headers: { ...headers, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
    }));
    return { status: res.status, body: await res.json() };
  };
  const realFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = realFetch;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    delete process.env.SYNC_MEMORY_STORE;
    delete process.env.SITE_SYNC_CODE;
  });

  it('uses SITE_SYNC_CODE when a browser sends no code, so every browser shares one list', async () => {
    process.env.SYNC_MEMORY_STORE = '1';
    expect((await get('/api/status')).body.siteList).toBe(false);
    process.env.SITE_SYNC_CODE = 'STVW-XYZA-BCDE-FGHJ';
    expect((await get('/api/status')).body.siteList).toBe(true);
    await call('PUT', { symbols: ['VOO', 'SCHD'] }, { 'x-sync-code': 'stvw xyza bcde fghj' });
    expect((await call('GET', null, {})).body.symbols).toEqual(['VOO', 'SCHD']);
    await call('PUT', { symbols: ['VOO', 'SCHD', 'BND'] }, {});
    expect((await call('GET', null, { 'x-sync-code': 'STVW-XYZA-BCDE-FGHJ' })).body.symbols).toEqual(['VOO', 'SCHD', 'BND']);
    // A browser's own code still reaches its own list.
    expect((await call('GET', null, { 'x-sync-code': 'ABCD-EFGH-JKLM-NPQR' })).body.symbols).not.toEqual(['VOO', 'SCHD', 'BND']);
  });

  it('says sync is not set up without a database', async () => {
    expect((await call('GET')).status).toBe(501);
    expect((await get('/api/status')).body.sync).toBe(false);
  });

  it('rejects a missing or short code', async () => {
    process.env.SYNC_MEMORY_STORE = '1';
    expect((await call('GET', null, {})).status).toBe(400);
    expect((await call('GET', null, { 'x-sync-code': 'abc' })).status).toBe(400);
  });

  it('stores and returns a list through Upstash REST, keyed by a hash of the code', async () => {
    process.env.KV_REST_API_URL = 'https://redis.example.com';
    process.env.KV_REST_API_TOKEN = 'secret-token';
    const store = new Map();
    const sent = [];
    globalThis.fetch = vi.fn(async (url, init) => {
      const cmd = JSON.parse(init.body);
      sent.push({ url, auth: init.headers.Authorization, cmd });
      if (cmd[0] === 'GET') return Response.json({ result: store.get(cmd[1]) ?? null });
      store.set(cmd[1], cmd[2]);
      return Response.json({ result: 'OK' });
    });

    expect((await call('GET')).body).toEqual({ symbols: null, updatedAt: 0 });
    const before = Date.now();
    // The device's time stamp is ignored: the server stamps saves with its own clock.
    const put = await call('PUT', { symbols: ['aapl', 'MSFT', 'bad symbol!', 'AAPL'], updatedAt: 9_999_999_999_999 });
    expect(put.body.symbols).toEqual(['AAPL', 'MSFT']);
    expect(put.body.updatedAt).toBeGreaterThanOrEqual(before);
    expect(put.body.updatedAt).toBeLessThanOrEqual(Date.now());
    // Same code typed differently on another device finds the same list.
    const other = await call('GET', null, { 'x-sync-code': 'abcd efgh jklm npqr' });
    expect(other.body.symbols).toEqual(['AAPL', 'MSFT']);
    expect(sent[0].auth).toBe('Bearer secret-token');
    expect(sent.every((s) => !JSON.stringify(s.cmd).includes('ABCDEFGH'))).toBe(true);
    expect((await get('/api/status')).body.sync).toBe(true);
  });
});
