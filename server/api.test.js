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
