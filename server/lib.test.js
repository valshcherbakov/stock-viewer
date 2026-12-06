import { describe, expect, it } from 'vitest';
import {
  createCache, createRateLimiter, normalizeSymbol, parseFinnhubQuote, parseSymbolList,
  parseTwelveSeries, sampleHistory, sampleQuote,
} from './lib.js';

describe('symbols', () => {
  it('normalizes and validates tickers', () => {
    expect(normalizeSymbol(' aapl ')).toBe('AAPL');
    expect(normalizeSymbol('BRK.B')).toBe('BRK.B');
    expect(normalizeSymbol('1ABC')).toBeNull();
    expect(normalizeSymbol('AAPL;DROP')).toBeNull();
  });

  it('dedupes and drops invalid entries', () => {
    expect(parseSymbolList('aapl,MSFT,,aapl,$$$')).toEqual(['AAPL', 'MSFT']);
  });
});

describe('parseFinnhubQuote', () => {
  it('maps a quote', () => {
    const q = parseFinnhubQuote('AAPL', { c: 110, d: 10, dp: 10, h: 111, l: 99, o: 100, pc: 100, t: 1_700_000_000 });
    expect(q).toMatchObject({ symbol: 'AAPL', price: 110, change: 10, changePercent: 10, prevClose: 100, time: 1_700_000_000_000 });
  });

  it('returns null for unknown symbols', () => {
    expect(parseFinnhubQuote('ZZZZ', { c: 0, d: null, dp: null, h: 0, l: 0, o: 0, pc: 0, t: 0 })).toBeNull();
  });
});

describe('parseTwelveSeries', () => {
  it('returns points oldest first and sums the last day volume', () => {
    const out = parseTwelveSeries({
      status: 'ok',
      values: [
        { datetime: '2026-12-04 15:55:00', close: '12', volume: '300' },
        { datetime: '2026-12-04 15:50:00', close: '11', volume: '200' },
        { datetime: '2026-12-03 15:55:00', close: '10', volume: '999' },
      ],
    });
    expect(out.points.map((p) => p.c)).toEqual([10, 11, 12]);
    expect(out.dayVolume).toBe(500);
  });

  it('turns API errors into exceptions with a status', () => {
    expect(() => parseTwelveSeries({ status: 'error', code: 429, message: 'limit' })).toThrow('limit');
  });
});

describe('createCache', () => {
  it('reuses values until they expire', async () => {
    let t = 0;
    let calls = 0;
    const cache = createCache(() => t);
    const load = async () => ++calls;
    expect(await cache.get('k', 1000, load)).toBe(1);
    expect(await cache.get('k', 1000, load)).toBe(1);
    t = 1001;
    expect(await cache.get('k', 1000, load)).toBe(2);
  });
});

describe('createRateLimiter', () => {
  it('waits once the per-minute limit is used up', async () => {
    let t = 0;
    const waits = [];
    const limiter = createRateLimiter({ perMinute: 2, now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; } });
    await Promise.all([1, 2, 3].map((n) => limiter.run(() => n)));
    expect(waits.length).toBe(1);
    expect(t).toBeGreaterThanOrEqual(60_000);
  });

  it('fails fast when the wait would exceed maxWaitMs', async () => {
    const limiter = createRateLimiter({ perMinute: 1, maxWaitMs: 1000, now: () => 0, sleep: async () => {} });
    await limiter.run(() => 1);
    await expect(limiter.run(() => 2)).rejects.toThrow('Rate limit');
  });

  it('stops at the daily cap', async () => {
    const limiter = createRateLimiter({ perMinute: 100, perDay: 1, now: () => 0 });
    await limiter.run(() => 1);
    await expect(limiter.run(() => 2)).rejects.toThrow('Daily API limit');
  });
});

describe('sample data', () => {
  it('is deterministic and consistent between quote and 1D history', () => {
    const q = sampleQuote('AAPL', 0);
    const h = sampleHistory('AAPL', '1D', 0);
    expect(h.points).toHaveLength(78);
    expect(Math.abs(h.points.at(-1).c - q.price)).toBeLessThan(q.price * 0.01);
  });
});
