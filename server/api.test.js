import { beforeEach, describe, expect, it } from 'vitest';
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

  it('reports sample sources', async () => {
    expect(await get('/api/status')).toEqual({ status: 200, body: { quotes: 'sample', history: 'sample' } });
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

  it('rejects bad input', async () => {
    expect((await get('/api/quotes?symbols=$$$')).status).toBe(400);
    expect((await get('/api/history?symbol=AAPL&range=5Y')).status).toBe(400);
    expect((await get('/api/nope')).status).toBe(404);
    const post = await handleApiRequest(new Request('http://localhost/api/status', { method: 'POST' }));
    expect(post.status).toBe(405);
  });
});
