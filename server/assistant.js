// Pure helpers for the voice assistant routes (/api/ask and /api/brief), used
// from Siri through Apple Shortcuts: understanding a spoken stock name and
// writing answers that read well aloud. No network or process state here.

import { normalizeSymbol } from './lib.js';

/** Daily-move size (in %) that counts as a "big mover" in the brief. */
export const BIG_MOVE_PERCENT = 2;
/** The brief reads the adviser for at most this many stocks (Twelve Data: 1 credit each, cached 6 h). */
export const BRIEF_ADVICE_LIMIT = 20;
/** The app's default watchlist, used by the brief when no sync code is sent. */
export const DEFAULT_BRIEF_SYMBOLS = ['AAPL', 'MSFT', 'NVDA', 'TSLA', 'AMZN'];

// Words people say around a stock name: "check the Apple stock please".
const FILLER = /\b(check|how(?:'s| is| are)?|what(?:'s| is)?|about|the|price|of|for|stock|stocks|shares?|quote|please|me|give|tell|doing|today|ticker|symbol)\b/gi;

/**
 * What the person said or typed -> { ticker } when it is clearly a ticker
 * ("AAPL", "$aapl", spelled out "A A P L"), else { query } to look up by name ("apple").
 */
export function parseSpokenQuery(raw) {
  const input = String(raw ?? '').trim();
  const dollar = input.match(/\$([A-Za-z][A-Za-z0-9.-]{0,9})/);
  if (dollar) return { ticker: normalizeSymbol(dollar[1]) };
  const cleaned = input.replace(FILLER, ' ').replace(/[^A-Za-z0-9.\s-]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[.\s-]+|[.\s-]+$/g, '');
  if (!cleaned) return { query: '' };
  // Letters spelled out by dictation: "A A P L", "A. A. P. L."
  if (/^([A-Za-z][.\s]+){1,4}[A-Za-z]\.?$/.test(cleaned)) return { ticker: normalizeSymbol(cleaned.replace(/[.\s]/g, '')) };
  // One word typed or dictated in capitals: "AAPL", "BRK.B"
  if (/^[A-Z][A-Z0-9]{0,4}(\.[A-Z])?$/.test(cleaned)) return { ticker: normalizeSymbol(cleaned) };
  return { query: cleaned };
}

const LISTED_TYPES = new Set(['Common Stock', 'ETP', 'ADR', 'REIT']);

/**
 * Pick the stock a name refers to from Finnhub /search results
 * ([{ symbol, description, type }]). Prefers a company whose name starts with
 * the query ("ford" -> Ford Motor, not FORD), else Finnhub's top US listing.
 */
export function pickSearchResult(results, query) {
  const q = String(query ?? '').trim().toLowerCase();
  const listed = (Array.isArray(results) ? results : []).filter(
    (r) => r && /^[A-Z]{1,5}(\.[A-Z])?$/.test(r.symbol || '') && (!r.type || LISTED_TYPES.has(r.type)),
  );
  if (!listed.length) return null;
  const byName = listed.filter((r) => String(r.description || '').toLowerCase().startsWith(q));
  return (byName[0] || listed[0]).symbol;
}

/** "NVIDIA Corp" -> "NVIDIA", "Apple Inc" -> "Apple": shorter to listen to. */
export function shortName(name, symbol) {
  const n = String(name || '').replace(/\s*\((sample)\)$/i, '');
  const short = n.replace(/[,.]?\s+(Inc|Corp|Corporation|Co|Company|Ltd|Limited|plc|Holdings?|Group|N\.?V|S\.?A|AG|SE|Platforms|Class [A-C])\.?$/gi, '').trim();
  const again = short.replace(/[,.]?\s+(Inc|Corp|Corporation|Co|Ltd|Holdings?|Platforms)\.?$/gi, '').trim();
  return again || n || symbol;
}

const money = (n) => (Number.isFinite(n) ? `$${n.toFixed(2)}` : 'unknown');
const pct = (n) => `${Math.abs(n).toFixed(1)}%`;
const upDown = (n) => (n >= 0 ? 'up' : 'down');
const spell = (symbol) => symbol.split('').join(' ');
const MINUS = '−';
const signed = (n) => `${n >= 0 ? '+' : MINUS}${Math.abs(n).toFixed(2)}`;
const VERDICT_WORDS = { buy: 'leaning buy', hold: 'hold and wait', sell: 'leaning sell' };

/**
 * Answer for one stock, written to be spoken by Siri (and readable on screen).
 * detail adds the adviser's reasons.
 */
export function formatAskAnswer({ symbol, quote, advice }, { detail = false } = {}) {
  const name = shortName(advice?.name || quote?.name, symbol);
  const parts = [];
  if (quote) {
    parts.push(`${name}, ${spell(symbol)}, is at ${money(quote.price)}, ${upDown(quote.changePercent)} ${pct(quote.changePercent)} today.`);
  } else {
    parts.push(`${name}, ${spell(symbol)}.`);
  }
  if (advice) {
    parts.push(`The adviser says ${VERDICT_WORDS[advice.verdict] || advice.label}.`);
    if (detail) parts.push(...(advice.reasons || []));
    if (advice.entry) parts.push(advice.entry);
  } else {
    parts.push('The adviser read is not available right now. Try again in a minute.');
  }
  parts.push('This is a rule-based signal, not financial advice.');
  return parts.join(' ');
}

/** Calendar date (YYYY-MM-DD) in New York for a timestamp. */
export function nyDate(ms) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}

/** True when at least one quote traded today, New York time (false on weekends and market holidays). */
export function tradedToday(quotes, nowMs = Date.now()) {
  const today = nyDate(nowMs);
  return quotes.some((q) => q?.time && nyDate(q.time) === today);
}

const listWords = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/**
 * The watchlist brief.
 * items: [{ symbol, quote, advice }] in watchlist order; previous: { SYMBOL: verdict } from the last brief.
 * style 'speech' is short, for Siri to read aloud; 'text' lists every stock, for a notification or screen.
 * Returns { text, verdicts }: verdicts is the map to store for next time.
 */
export function buildBrief(items, previous = {}, { nowMs = Date.now(), style = 'speech' } = {}) {
  const day = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(nowMs));
  const nameOf = (i) => shortName(i.advice?.name || i.quote?.name, i.symbol);
  const priced = items.filter((i) => i.quote);
  const movers = priced
    .filter((i) => Math.abs(i.quote.changePercent) >= BIG_MOVE_PERCENT)
    .sort((a, b) => Math.abs(b.quote.changePercent) - Math.abs(a.quote.changePercent));

  const verdicts = { ...previous };
  const changes = [];
  for (const i of items) {
    if (!i.advice) continue;
    const before = previous[i.symbol];
    if (before && before !== i.advice.verdict) changes.push({ item: i, before, after: i.advice.verdict });
    verdicts[i.symbol] = i.advice.verdict;
  }
  const withVerdict = (v) => items.filter((i) => i.advice?.verdict === v);
  const pending = items.filter((i) => i.quote && !i.advice).length;
  const closed = priced.length > 0 && !tradedToday(priced.map((i) => i.quote), nowMs);

  if (style === 'text') {
    const lines = [`Watchlist brief · ${day}`];
    if (closed) lines.push('Market closed today: last prices.');
    lines.push('', `Big movers (${BIG_MOVE_PERCENT}% or more):`);
    lines.push(...(movers.length
      ? movers.map((i) => `${i.quote.changePercent >= 0 ? '▲' : '▼'} ${i.symbol} ${signed(i.quote.changePercent)}% at ${money(i.quote.price)}`)
      : ['None today.']));
    lines.push('', 'Adviser changes:');
    lines.push(...(changes.length ? changes.map((c) => `${c.item.symbol}: ${c.before} → ${c.after}`) : ['No changes.']));
    lines.push('', 'All stocks:');
    for (const i of [...priced].sort((a, b) => b.quote.changePercent - a.quote.changePercent)) {
      lines.push(`${i.symbol} ${money(i.quote.price)} ${i.quote.changePercent >= 0 ? '▲' : '▼'} ${signed(i.quote.changePercent)}%${i.advice ? ` · ${i.advice.verdict}` : ''}`);
    }
    const missing = items.filter((i) => !i.quote).map((i) => i.symbol);
    if (missing.length) lines.push(`No price for ${missing.join(', ')}.`);
    if (pending) lines.push(`Adviser still loading for ${pending}; ask again in a minute.`);
    lines.push('', 'Rule-based signals, not financial advice.');
    return { text: lines.join('\n'), verdicts };
  }

  const s = [`Here is your stock brief for ${day}.`];
  if (closed) s.push('The market is closed today, so these are the last prices.');
  if (movers.length) {
    s.push(`Big movers: ${movers.map((i) => `${nameOf(i)} is ${upDown(i.quote.changePercent)} ${pct(i.quote.changePercent)} at ${money(i.quote.price)}`).join('; ')}.`);
  } else if (priced.length) {
    s.push(`No big moves: all ${priced.length} of your stocks are within ${BIG_MOVE_PERCENT}% of yesterday's close.`);
  }
  if (changes.length) {
    s.push(`Adviser changes since your last brief: ${changes.map((c) => `${nameOf(c.item)} went from ${c.before} to ${c.after}`).join('; ')}.`);
  }
  const buys = withVerdict('buy').map(nameOf);
  const sells = withVerdict('sell').map(nameOf);
  if (buys.length) s.push(`Leaning buy: ${listWords(buys)}.`);
  if (sells.length) s.push(`Leaning sell: ${listWords(sells)}.`);
  const holds = withVerdict('hold').length;
  if (holds) s.push(`${holds === 1 ? 'One stock is' : `${holds} stocks are`} on hold.`);
  if (pending) s.push(`The adviser is still loading ${pending === 1 ? 'one stock' : `${pending} stocks`}; ask again in a minute for the rest.`);
  const missing = items.filter((i) => !i.quote).map((i) => spell(i.symbol));
  if (missing.length) s.push(`I couldn't get a price for ${listWords(missing)}.`);
  s.push('These are rule-based signals, not financial advice.');
  return { text: s.join(' '), verdicts };
}
