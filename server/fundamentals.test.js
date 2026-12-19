import { describe, expect, it } from 'vitest';
import {
  combineAdvice, computeFundamentals, headlineTone, parseEarnings, parseNews, parseNextEarnings, parseRecommendation, sampleFundamentalInputs,
} from './fundamentals.js';
import { handleApiRequest } from './api.js';

const NOW = Date.parse('2026-12-19T15:00:00Z');
const part = (f, key) => f.parts.find((p) => p.key === key);

describe('Finnhub parsers', () => {
  it('keeps the last 4 reported quarters, newest first', () => {
    const rows = ['2025-09-30', '2026-09-30', '2026-03-31', '2026-06-30', '2025-12-31'].map((period, i) => ({ period, actual: 1 + i, estimate: 1, surprisePercent: 5 }));
    rows.push({ period: '2026-12-31', actual: null, estimate: 2 });
    expect(parseEarnings(rows).map((e) => e.period)).toEqual(['2026-09-30', '2026-06-30', '2026-03-31', '2025-12-31']);
    expect(parseEarnings({ error: 'x' })).toEqual([]);
  });

  it('finds the next earnings date on or after today', () => {
    const body = { earningsCalendar: [{ date: '2027-01-29', hour: 'amc' }, { date: '2026-12-10', hour: 'bmo' }, { date: '2027-01-20', hour: 'bmo', epsEstimate: 1.2 }] };
    expect(parseNextEarnings(body, '2026-12-19')).toEqual({ date: '2027-01-20', hour: 'bmo', epsEstimate: 1.2 });
    expect(parseNextEarnings({}, '2026-12-19')).toBeNull();
  });

  it('takes the newest month of analyst ratings', () => {
    const r = parseRecommendation([
      { period: '2026-11-01', strongBuy: 1, buy: 1, hold: 1, sell: 0, strongSell: 0 },
      { period: '2026-12-01', strongBuy: 10, buy: 20, hold: 5, sell: 1, strongSell: 0 },
    ]);
    expect(r).toMatchObject({ period: '2026-12-01', strongBuy: 10, buy: 20 });
    expect(parseRecommendation([])).toBeNull();
    expect(parseRecommendation([{ period: '2026-12-01' }])).toBeNull();
  });

  it('dedupes news, newest first, https links only', () => {
    const n = parseNews([
      { headline: 'Old', datetime: 100, url: 'https://a.example/1', source: 'A' },
      { headline: 'New', datetime: 200, url: 'javascript:alert(1)', source: 'B' },
      { headline: 'new', datetime: 150, url: 'https://a.example/2' },
    ]);
    expect(n.map((x) => x.headline)).toEqual(['New', 'Old']);
    expect(n[0].url).toBeNull();
    expect(n[1]).toMatchObject({ url: 'https://a.example/1', time: 100_000 });
  });
});

describe('headline tone', () => {
  it('scores by keyword', () => {
    expect(headlineTone('Apple beats estimates, raises dividend')).toBe(1);
    expect(headlineTone('Tesla shares plunge after recall')).toBe(-1);
    expect(headlineTone('What to watch this week')).toBe(0);
    expect(headlineTone('Stock falls despite record revenue')).toBe(0);
  });
});

describe('computeFundamentals', () => {
  const beats = [3, 2, 1, 0].map((i) => ({ period: `2026-0${i + 3}-30`, actual: 1.1, estimate: 1, surprisePercent: 10 }));
  const misses = beats.map((e) => ({ ...e, actual: 0.9, surprisePercent: -10 }));

  it('reads a strong, fairly priced, well-liked company', () => {
    const f = computeFundamentals({
      metric: { peTTM: 22, epsGrowthTTMYoy: 18, revenueGrowthTTMYoy: 9, netProfitMarginTTM: 25 },
      earnings: beats,
      recommendation: { period: '2026-12-01', strongBuy: 10, buy: 20, hold: 8, sell: 1, strongSell: 0 },
      news: [],
      nowMs: NOW,
    });
    expect(part(f, 'earnings')).toMatchObject({ lean: 1 });
    expect(part(f, 'earnings').details.join(' ')).toMatch(/Beat analyst estimates in 4 of the last 4 quarters/);
    expect(part(f, 'valuation')).toMatchObject({ lean: 0 });
    expect(part(f, 'analysts')).toMatchObject({ lean: 1 });
    expect(part(f, 'analysts').details[0]).toMatch(/30 of 39 analysts say buy, 8 hold, 1 sell \(Dec 2026\)/);
    expect(part(f, 'news')).toMatchObject({ lean: 0, summary: 'No company news in the past week.' });
    expect(f.score).toBe(2);
  });

  it('warns on misses, shrinking profit, a rich P/E and bad news', () => {
    const news = ['plunges', 'lawsuit filed', 'downgraded', 'misses', 'neutral day'].map((w, i) => ({ headline: `XYZ ${w}`, time: NOW - i * 3_600_000 }));
    const f = computeFundamentals({ metric: { peTTM: 55, epsGrowthTTMYoy: -20 }, earnings: misses, news, nowMs: NOW });
    expect(part(f, 'earnings').lean).toBe(-1);
    expect(part(f, 'valuation').lean).toBe(-1);
    expect(part(f, 'valuation').summary).toMatch(/Expensive: a P\/E of 55\.0/);
    expect(part(f, 'news').lean).toBe(-1);
    expect(f.headlines).toHaveLength(5);
    expect(f.score).toBe(-3);
  });

  it('lets fast growth excuse a high P/E, flags losses and cheap stocks', () => {
    const v = (metric) => part(computeFundamentals({ metric, nowMs: NOW }), 'valuation');
    expect(v({ peTTM: 45, epsGrowthTTMYoy: 60 }).lean).toBe(0);
    expect(v({ peTTM: -8 }).lean).toBe(-1);
    expect(v({ peTTM: 11 }).lean).toBe(1);
    expect(v({})).toBeUndefined();
  });

  it('ignores news older than a week and notes earnings within 14 days', () => {
    const old = [1, 2, 3].map((i) => ({ headline: 'Shares soar', time: NOW - (8 + i) * 86_400_000 }));
    const f = computeFundamentals({ news: old, nextEarnings: { date: '2026-12-29', hour: 'amc' }, nowMs: NOW });
    expect(part(f, 'news').summary).toBe('No company news in the past week.');
    expect(f.earningsSoon.note).toMatch(/Earnings report on Tue Dec 29 after the close/);
    const later = computeFundamentals({ nextEarnings: { date: '2027-02-20', hour: '' }, nowMs: NOW });
    expect(later.earningsSoon).toBeNull();
    expect(later.nextEarnings.date).toBe('2027-02-20');
  });
});

describe('combineAdvice', () => {
  const trend = (verdict, score) => ({ verdict, score, label: 'x' });
  it('needs the business to back a strong trend before leaning', () => {
    expect(combineAdvice(trend('buy', 2), { score: 0, parts: [] }).verdict).toBe('hold');
    expect(combineAdvice(trend('buy', 2), { score: 2, parts: [] }).verdict).toBe('buy');
    expect(combineAdvice(trend('sell', -2), { score: -1, parts: [] }).verdict).toBe('sell');
    expect(combineAdvice(trend('buy', 3), { score: -3, parts: [] }).verdict).toBe('hold');
  });

  it('works without the trend and writes a summary', () => {
    const c = combineAdvice(null, { score: 3, parts: [{ title: 'Earnings', lean: 1 }, { title: 'News', lean: 0 }] });
    expect(c).toMatchObject({ verdict: 'buy', summary: 'Earnings positive, news neutral.' });
    expect(combineAdvice(trend('buy', 2), { score: 0, parts: [{ title: 'Analysts', lean: -1 }] }).summary).toBe('Price trend up, analysts negative.');
  });
});

describe('/api/advice with sample data', () => {
  it('returns the overall read, the trend and the fundamentals', async () => {
    delete process.env.FINNHUB_API_KEY;
    delete process.env.TWELVE_DATA_API_KEY;
    const res = await handleApiRequest(new Request('http://localhost/api/advice?symbol=AAPL'));
    expect(res.status).toBe(200);
    const a = await res.json();
    expect(['buy', 'hold', 'sell']).toContain(a.overall.verdict);
    expect(a.trend.reasons.length).toBeGreaterThan(0);
    expect(a.fundamentals.source).toBe('sample');
    expect(a.fundamentals.parts.map((p) => p.key)).toEqual(['earnings', 'valuation', 'analysts', 'news']);
  });

  it('sample inputs are deterministic and well-formed', () => {
    expect(sampleFundamentalInputs('MSFT', NOW)).toEqual(sampleFundamentalInputs('MSFT', NOW));
    for (const s of ['AAPL', 'MSFT', 'NVDA', 'TSLA', 'AMZN', 'ZZZZ']) {
      const f = computeFundamentals({ ...sampleFundamentalInputs(s, NOW), nowMs: NOW });
      expect(f.parts.length).toBe(4);
    }
  });
});

describe('/api/ask uses the full read', () => {
  it('speaks the overall lean and what it rests on', async () => {
    const res = await handleApiRequest(new Request('http://localhost/api/ask?q=MSFT&detail=1'));
    const body = await res.text();
    expect(body).toMatch(/The adviser says (leaning buy|hold and wait|leaning sell) overall\. Price trend (up|down|mixed), earnings/);
    expect(body).toMatch(/not financial advice/);
  });
});
