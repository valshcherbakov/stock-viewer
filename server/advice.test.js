import { describe, expect, it } from 'vitest';
import { computeSignals, rsi, sma } from './lib.js';
import { handleApiRequest } from './api.js';

const line = (n, from, to) => Array.from({ length: n }, (_, i) => from + ((to - from) * i) / (n - 1));

describe('adviser math', () => {
  it('computes simple moving averages', () => {
    expect(sma([1, 2, 3, 4], 2)).toBe(3.5);
    expect(sma([1, 2], 5)).toBeNull();
  });

  it('RSI is 100 in a straight rise and low in a straight fall', () => {
    expect(rsi(line(30, 10, 40))).toBe(100);
    expect(rsi(line(30, 40, 10))).toBeLessThan(1);
    expect(rsi([1, 2, 3])).toBeNull();
  });
});

describe('computeSignals', () => {
  it('leans buy in a steady uptrend that is not overbought', () => {
    // Uptrend with alternating pullbacks so RSI stays moderate.
    const closes = Array.from({ length: 220 }, (_, i) => 100 + i * 0.2 + (i % 2 ? -1.5 : 1.5));
    const s = computeSignals({ closes, price: closes.at(-1) });
    expect(s.verdict).toBe('buy');
    expect(s.label).toBe('Leaning buy');
    expect(s.reasons.join(' ')).toMatch(/short-term trend is up/);
    expect(s.entry).toBeTruthy();
  });

  it('leans sell in a steady downtrend', () => {
    const closes = Array.from({ length: 220 }, (_, i) => 200 - i * 0.3 + (i % 2 ? -1.5 : 1.5));
    const s = computeSignals({ closes, price: closes.at(-1) });
    expect(s.verdict).toBe('sell');
    expect(s.entry).toMatch(/50-day average/);
  });

  it('flags overbought RSI and position in the 52-week range', () => {
    const closes = line(220, 50, 150);
    const s = computeSignals({ closes, price: 150, week52High: 151, week52Low: 50 });
    expect(s.metrics.rsi).toBeGreaterThan(70);
    expect(s.reasons.join(' ')).toMatch(/overbought/);
    expect(s.reasons.join(' ')).toMatch(/near its 52-week high/);
  });

  it('says so when history is too short', () => {
    const s = computeSignals({ closes: line(20, 10, 12), price: 12 });
    expect(s.label).toBe('Not enough data');
    expect(s.entry).toBeNull();
  });
});

describe('advice route (sample data)', () => {
  it('returns a verdict with reasons and caches at the CDN', async () => {
    delete process.env.FINNHUB_API_KEY;
    delete process.env.TWELVE_DATA_API_KEY;
    const res = await handleApiRequest(new Request('http://localhost/api?route=advice&symbol=aapl'));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.symbol).toBe('AAPL');
    expect(['buy', 'hold', 'sell']).toContain(body.overall.verdict);
    expect(body.trend.reasons.length).toBeGreaterThan(1);
    expect(body.trend.source).toBe('sample');
    expect(res.headers.get('cache-control')).toMatch(/s-maxage=1800/);
  });

  it('rejects a bad symbol', async () => {
    const res = await handleApiRequest(new Request('http://localhost/api/advice?symbol=!!'));
    expect(res.status).toBe(400);
  });
});
