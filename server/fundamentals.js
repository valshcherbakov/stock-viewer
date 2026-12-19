// Pure helpers for the adviser's "beyond the chart" read: earnings, valuation,
// analyst ratings and news, all from Finnhub's free endpoints. No network or
// process state here; server/api.js fetches and caches, these parse and score.
//
// Each part gets a lean of +1 (good sign), 0 (neutral) or -1 (warning), or is
// left out when the data is missing. combineAdvice adds the leans to the price
// trend score for the overall read.

const DAY_MS = 86_400_000;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const pct0 = (n) => `${Math.abs(Math.round(n))}%`;
const LEAN_WORD = { 1: 'positive', 0: 'neutral', [-1]: 'negative' };

/** Finnhub /stock/earnings -> the last 4 reported quarters, newest first. */
export function parseEarnings(body) {
  if (!Array.isArray(body)) return [];
  return body
    .filter((e) => e && num(e.actual) != null && e.period)
    .sort((a, b) => String(b.period).localeCompare(String(a.period)))
    .slice(0, 4)
    .map((e) => ({
      period: String(e.period),
      quarter: e.quarter ?? null,
      year: e.year ?? null,
      actual: e.actual,
      estimate: num(e.estimate),
      surprisePercent: num(e.surprisePercent),
    }));
}

/** Finnhub /calendar/earnings -> the next report date on or after today, or null. */
export function parseNextEarnings(body, today) {
  const rows = Array.isArray(body?.earningsCalendar) ? body.earningsCalendar : [];
  const next = rows
    .filter((r) => r?.date && r.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date))[0];
  if (!next) return null;
  return { date: next.date, hour: next.hour || '', epsEstimate: num(next.epsEstimate) };
}

/** Finnhub /stock/recommendation -> the newest month of analyst ratings, or null. */
export function parseRecommendation(body) {
  if (!Array.isArray(body) || !body.length) return null;
  const r = [...body].sort((a, b) => String(b.period).localeCompare(String(a.period)))[0];
  const counts = ['strongBuy', 'buy', 'hold', 'sell', 'strongSell'].map((k) => Math.max(0, num(r[k]) ?? 0));
  if (!counts.some(Boolean)) return null;
  const [strongBuy, buy, hold, sell, strongSell] = counts;
  return { period: String(r.period || ''), strongBuy, buy, hold, sell, strongSell };
}

/** Finnhub /company-news -> newest unique headlines (at most 20). */
export function parseNews(body) {
  if (!Array.isArray(body)) return [];
  const seen = new Set();
  const out = [];
  for (const n of [...body].sort((a, b) => (b?.datetime ?? 0) - (a?.datetime ?? 0))) {
    const headline = String(n?.headline || '').trim();
    const key = headline.toLowerCase();
    if (!headline || seen.has(key)) continue;
    seen.add(key);
    const url = /^https:\/\//.test(n.url || '') ? n.url : null;
    out.push({ headline, source: String(n.source || ''), url, time: (num(n.datetime) ?? 0) * 1000 });
    if (out.length >= 20) break;
  }
  return out;
}

// A simple word list, not a language model: enough to tell a week of "beats,
// raises, upgrade" headlines from a week of "misses, lawsuit, downgrade" ones.
const POSITIVE = /\b(beats?|beat|tops?|surges?|soars?|jumps?|rall(y|ies)|record|upgraded?|upgrades|raises?|raised|outperforms?|strong|growth|bullish|wins?|approval|approved|partnership|buyback|dividend hike|gains?|climbs?|rises?|higher)\b/i;
const NEGATIVE = /\b(miss(es|ed)?|falls?|fell|drops?|dropped|plunges?|plummets?|sinks?|slumps?|tumbles?|downgraded?|downgrades|cuts?|lawsuit|sued|sues|probe|investigation|recall|layoffs?|weak|bearish|warns?|warning|losses|lower|declines?|halts?|fine[sd]?|antitrust|slowdown|concerns?)\b/i;

/** +1, -1 or 0 for one headline by keyword. */
export function headlineTone(headline) {
  const pos = POSITIVE.test(headline);
  const neg = NEGATIVE.test(headline);
  return pos === neg ? 0 : pos ? 1 : -1;
}

/**
 * Score earnings, valuation, analysts and news.
 * metric: Finnhub /stock/metric "metric" object; the rest come from the parsers above.
 * Returns { parts: [{ key, title, lean, summary, details }], score, earningsSoon, headlines }.
 */
export function computeFundamentals({ metric = null, earnings = [], nextEarnings = null, recommendation = null, news = [], nowMs = Date.now() }) {
  const m = metric || {};
  const parts = [];
  const epsGrowth = num(m.epsGrowthTTMYoy);
  const revGrowth = num(m.revenueGrowthTTMYoy);

  // Earnings: did the company beat what analysts expected, and is profit growing?
  {
    const judged = earnings.filter((e) => e.estimate != null);
    const beats = judged.filter((e) => e.actual > e.estimate).length;
    const misses = judged.filter((e) => e.actual < e.estimate).length;
    const details = [];
    let points = 0;
    if (judged.length) {
      details.push(`Beat analyst estimates in ${beats} of the last ${judged.length} quarters${misses ? ` (missed ${misses})` : ''}.`);
      const last = judged[0];
      if (last.surprisePercent != null) {
        details.push(`Latest quarter (${last.period}): $${last.actual.toFixed(2)} a share vs $${last.estimate.toFixed(2)} expected (${last.surprisePercent >= 0 ? '+' : '−'}${Math.abs(last.surprisePercent).toFixed(1)}%).`);
      }
      if (beats >= Math.max(3, judged.length - 1) && beats > misses) points += 1;
      else if (misses >= Math.max(2, Math.ceil(judged.length / 2)) && misses > beats) points -= 1;
    }
    if (epsGrowth != null) {
      details.push(`Earnings per share ${epsGrowth >= 0 ? 'grew' : 'fell'} ${pct0(epsGrowth)} over the past year.`);
      if (epsGrowth >= 10) points += 1;
      else if (epsGrowth <= -10) points -= 1;
    }
    if (revGrowth != null) details.push(`Revenue ${revGrowth >= 0 ? 'grew' : 'fell'} ${pct0(revGrowth)} over the past year.`);
    if (details.length) {
      const lean = Math.sign(points);
      const summary = lean > 0 ? 'Profits are beating expectations and growing.'
        : lean < 0 ? 'Profits are missing expectations or shrinking.'
          : 'Earnings are mixed: no clear beat-and-grow pattern.';
      parts.push({ key: 'earnings', title: 'Earnings', lean, summary, details });
    }
  }

  // Valuation: how much you pay for each dollar of profit, against the broad
  // market's typical 20 to 25 times. Fast growth can justify a higher P/E.
  {
    const pe = num(m.peTTM) ?? num(m.peBasicExclExtraTTM) ?? num(m.peNormalizedAnnual);
    const details = [];
    let lean = null;
    let summary = '';
    if (pe != null) {
      const x = pe.toFixed(1);
      if (pe <= 0) {
        lean = -1;
        summary = 'The company lost money over the past year, so there is no P/E to lean on.';
      } else if (pe < 15) {
        lean = 1;
        summary = `Cheap: a P/E of ${x}, below the broad market's typical 20 to 25.`;
      } else if (pe <= 30) {
        lean = 0;
        summary = `Fairly priced: a P/E of ${x}, near the broad market's typical 20 to 25.`;
      } else if (epsGrowth != null && epsGrowth >= pe * 0.75) {
        lean = 0;
        summary = `Expensive at a P/E of ${x}, but profits grew ${pct0(epsGrowth)} last year, which helps justify it.`;
      } else {
        lean = -1;
        summary = `Expensive: a P/E of ${x}. The price already assumes a lot of future growth, so a disappointment can hit it hard.`;
      }
    }
    const ps = num(m.psTTM);
    if (ps != null) details.push(`Price is ${ps.toFixed(1)} times yearly sales.`);
    const margin = num(m.netProfitMarginTTM);
    if (margin != null) details.push(`Keeps ${margin.toFixed(1)}% of revenue as profit (net margin).`);
    const dy = num(m.dividendYieldIndicatedAnnual) ?? num(m.currentDividendYieldTTM);
    if (dy != null && dy > 0) details.push(`Pays a ${dy.toFixed(2)}% dividend yield.`);
    if (lean != null) parts.push({ key: 'valuation', title: 'Valuation', lean, summary, details });
  }

  // Analysts: the latest month of Wall Street ratings.
  if (recommendation) {
    const r = recommendation;
    const buy = r.strongBuy + r.buy;
    const sell = r.sell + r.strongSell;
    const total = buy + r.hold + sell;
    const buyShare = buy / total;
    const sellShare = sell / total;
    const lean = buyShare >= 0.6 ? 1 : sellShare >= 0.3 ? -1 : 0;
    const summary = lean > 0 ? 'Most analysts rate it a buy.' : lean < 0 ? 'A large share of analysts rate it a sell.' : 'Analysts are split, mostly on hold.';
    parts.push({
      key: 'analysts', title: 'Analysts', lean, summary,
      details: [`${buy} of ${total} analysts say buy, ${r.hold} hold, ${sell} sell${r.period ? ` (${monthName(r.period)})` : ''}.`],
    });
  }

  // News: the past week's headlines and their tone by keyword.
  const weekAgo = nowMs - 7 * DAY_MS;
  const recent = news.filter((n) => !n.time || n.time >= weekAgo);
  const headlines = recent.slice(0, 5).map((n) => ({ ...n, tone: headlineTone(n.headline) }));
  {
    const tones = recent.map((n) => headlineTone(n.headline));
    const pos = tones.filter((t) => t > 0).length;
    const neg = tones.filter((t) => t < 0).length;
    let lean = 0;
    let summary;
    if (recent.length < 3) {
      summary = recent.length ? 'Quiet week: only a story or two.' : 'No company news in the past week.';
    } else if (pos - neg >= 2 && pos >= neg * 2) {
      lean = 1;
      summary = 'Headlines this week lean positive.';
    } else if (neg - pos >= 2 && neg >= pos * 2) {
      lean = -1;
      summary = 'Headlines this week lean negative.';
    } else {
      summary = 'Headlines this week are mixed.';
    }
    parts.push({
      key: 'news', title: 'News', lean, summary,
      details: recent.length ? [`${recent.length} ${recent.length === 1 ? 'story' : 'stories'} in 7 days: ${pos} upbeat, ${neg} worrying, the rest neutral (by keywords in the headline).`] : [],
    });
  }

  let earningsSoon = null;
  if (nextEarnings) {
    const days = Math.round((Date.parse(`${nextEarnings.date}T12:00:00Z`) - nowMs) / DAY_MS);
    if (days >= 0 && days <= 14) {
      const when = { bmo: ' before the open', amc: ' after the close' }[nextEarnings.hour] || '';
      earningsSoon = {
        ...nextEarnings,
        days,
        note: `Earnings report on ${dayName(nextEarnings.date)}${when}. Prices often jump or drop sharply on report day, so buying right before it is a gamble.`,
      };
    }
  }

  const score = parts.reduce((s, p) => s + p.lean, 0);
  return { parts, score, earningsSoon, nextEarnings, headlines };
}

/**
 * Overall read from the price trend (computeSignals, may be null when chart data
 * is missing) and the fundamentals. Trend scores -3..+3, each fundamental part -1..+1.
 */
export function combineAdvice(trend, fundamentals) {
  const trendScore = trend && trend.label !== 'Not enough data' ? trend.score : 0;
  const score = trendScore + (fundamentals?.score ?? 0);
  const verdict = score >= 3 ? 'buy' : score <= -3 ? 'sell' : 'hold';
  const label = { buy: 'Leaning buy', hold: 'Hold / wait', sell: 'Leaning sell' }[verdict];
  const pieces = [];
  if (trend) pieces.push(`price trend ${{ buy: 'up', sell: 'down', hold: 'mixed' }[trend.verdict]}`);
  for (const p of fundamentals?.parts ?? []) pieces.push(`${p.title.toLowerCase()} ${LEAN_WORD[p.lean]}`);
  const summary = pieces.length ? `${pieces[0][0].toUpperCase()}${pieces.join(', ').slice(1)}.` : '';
  return { verdict, label, score, summary };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function monthName(period) {
  const [y, mo] = String(period).split('-').map(Number);
  return mo >= 1 && mo <= 12 ? `${MONTHS[mo - 1]} ${y}` : String(period);
}
function dayName(date) {
  const d = new Date(`${date}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? date : `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

// ---------- Sample data, used when the Finnhub key is missing ----------

function seed(s) {
  let h = 11;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) % 100003;
  return h;
}

/** Deterministic sample inputs for computeFundamentals. */
export function sampleFundamentalInputs(symbol, nowMs = Date.now()) {
  const s = seed(symbol);
  const pick = (i, xs) => xs[(s + i * 7) % xs.length];
  const growth = pick(1, [-18, 4, 12, 25, 41]);
  const quarters = [0, 1, 2, 3].map((i) => {
    const d = new Date(nowMs - (i * 91 + 40) * DAY_MS);
    const estimate = 1 + ((s + i) % 150) / 100;
    const surprise = pick(i + 2, [-6, 2, 5, 9, -1]);
    return {
      period: d.toISOString().slice(0, 10), quarter: null, year: null,
      estimate, actual: Math.round(estimate * (1 + surprise / 100) * 100) / 100, surprisePercent: surprise,
    };
  });
  const next = new Date(nowMs + pick(3, [6, 20, 35, 50]) * DAY_MS).toISOString().slice(0, 10);
  const titles = [
    `${symbol} beats expectations as demand stays strong`,
    `Analyst upgrades ${symbol} on margin outlook`,
    `${symbol} shares fall after cautious guidance`,
    `What to watch in ${symbol} this week`,
    `${symbol} faces probe over pricing practices`,
  ];
  return {
    metric: {
      peTTM: pick(4, [-12, 11, 18, 27, 38, 62]),
      psTTM: pick(5, [1.2, 3.4, 7.9, 14.1]),
      epsGrowthTTMYoy: growth,
      revenueGrowthTTMYoy: growth / 2 + 3,
      netProfitMarginTTM: pick(6, [4.1, 9.8, 21.5, 33.2]),
      dividendYieldIndicatedAnnual: pick(7, [0, 0.5, 1.8]),
    },
    earnings: quarters,
    nextEarnings: { date: next, hour: 'amc', epsEstimate: null },
    recommendation: { period: new Date(nowMs).toISOString().slice(0, 7) + '-01', strongBuy: s % 12, buy: (s >> 2) % 20, hold: 3 + ((s >> 4) % 15), sell: (s >> 6) % 4, strongSell: (s >> 8) % 2 },
    news: titles.slice(0, 3 + (s % 3)).map((headline, i) => ({ headline, source: 'Sample News', url: null, time: nowMs - (i + 1) * 9 * 3_600_000 })),
  };
}
