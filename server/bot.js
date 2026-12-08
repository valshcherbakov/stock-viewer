// Pure helpers for the Telegram bot and the daily watchlist brief: reading
// tickers out of a chat message and formatting replies. No network or process
// state here, so everything is easy to unit test. The routes live in server/api.js.

import { normalizeSymbol } from './lib.js';

export const MAX_CHAT_SYMBOLS = 5;
/** Daily-move size (in %) that counts as a "big mover" in the brief. */
export const BIG_MOVE_PERCENT = 2;
/** The brief reads the adviser for at most this many symbols (Twelve Data: 1 credit each). */
export const BRIEF_ADVICE_LIMIT = 20;

// Words people type around a ticker ("how's tsla doing today?") that are not tickers.
const STOP_WORDS = new Set(`
  A ABOUT AND ANY ARE AT BE BUY CAN CHECK DO DOES DOING FOR GET GIVE GOOD HELLO HEY HI HOW HOWS
  I IN INFO IS IT ITS LOOK ME MY NOW OF ON OR PLEASE PRICE QUOTE SELL SHOULD SHOW STOCK STOCKS
  TELL THE THIS TO TODAY WHAT WHATS WITH YOU
`.trim().split(/\s+/));

/**
 * Tickers in a chat message, up to MAX_CHAT_SYMBOLS.
 * "$aapl and $msft" -> ['AAPL', 'MSFT'];  "how's tsla doing?" -> ['TSLA'].
 * When the message uses $TICKER, only those count.
 */
export function parseTickers(text) {
  const raw = String(text ?? '');
  const dollar = [...raw.matchAll(/\$([A-Za-z][A-Za-z0-9.-]{0,9})/g)].map((m) => m[1]);
  const words = dollar.length
    ? dollar
    : raw.split(/[\s,;/]+/).map((w) => w.replace(/['’]/g, '').replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, ''));
  const out = [];
  for (const w of words) {
    const s = normalizeSymbol(w);
    if (!s || (!dollar.length && STOP_WORDS.has(s)) || out.includes(s)) continue;
    out.push(s);
    if (out.length === MAX_CHAT_SYMBOLS) break;
  }
  return out;
}

/** "/link@MyBot ABCD" -> { command: 'link', arg: 'ABCD' }, or null for plain text. */
export function parseCommand(text) {
  const m = String(text ?? '').trim().match(/^\/([a-z_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i);
  return m ? { command: m[1].toLowerCase(), arg: (m[2] || '').trim() } : null;
}

/** Escape text for Telegram's HTML parse mode. */
export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const MINUS = '−';
const money = (n) => (Number.isFinite(n) ? `$${n.toFixed(2)}` : '–');
const signed = (n, digits = 2) => `${n >= 0 ? '+' : MINUS}${Math.abs(n).toFixed(digits)}`;

/** "▲ +1.42 (+0.76%)": arrow and sign, never colour alone. */
export function formatChange(q) {
  const arrow = q.change >= 0 ? '▲' : '▼';
  return `${arrow} ${signed(q.change)} (${signed(q.changePercent)}%)`;
}

const VERDICT_ICON = { buy: '🟢', hold: '🟡', sell: '🔴' };

/**
 * Reply for one symbol: price, change and the adviser's read.
 * `full` adds the reasons and the entry note (used when one symbol was asked for).
 */
export function formatSymbolReply({ symbol, quote, advice, error }, { full = true } = {}) {
  if (!quote && !advice) return `<b>${esc(symbol)}</b>: ${esc(error || 'no data found. Check the ticker.')}`;
  const name = advice?.name || quote?.name || symbol;
  const lines = [`<b>${esc(symbol)}</b> · ${esc(name)}`];
  if (quote) lines.push(`${money(quote.price)}  ${formatChange(quote)}`);
  if (advice) {
    lines.push(`${VERDICT_ICON[advice.verdict] || ''} Adviser: <b>${esc(advice.label)}</b>`);
    if (full) {
      for (const r of advice.reasons || []) lines.push(`• ${esc(r)}`);
      if (advice.entry) lines.push(`<i>${esc(advice.entry)}</i>`);
    }
  } else {
    lines.push('Adviser: not available right now (chart data limit). Try again in a minute.');
  }
  return lines.join('\n');
}

export const DISCLAIMER = '<i>Rule-based signals, not financial advice.</i>';

export const HELP_TEXT = [
  '<b>Stock Viewer bot</b>',
  'Send a ticker like <code>AAPL</code> or <code>$tsla $nvda</code> (up to 5) to get the price and the adviser\'s buy / hold / sell read.',
  '',
  '/brief: your watchlist brief now (it also arrives every weekday morning)',
  '/link CODE: use the watchlist from the app (Sync code from the app\'s Sync panel)',
  '/list: show which stocks the brief covers',
  '/unlink: stop using the app\'s watchlist',
  '/help: this message',
].join('\n');

export const BOT_COMMANDS = [
  { command: 'brief', description: 'Watchlist brief now' },
  { command: 'list', description: 'Stocks the brief covers' },
  { command: 'link', description: 'Use the app watchlist: /link SYNC-CODE' },
  { command: 'unlink', description: 'Stop using the app watchlist' },
  { command: 'help', description: 'How to use this bot' },
];

/** Calendar date (YYYY-MM-DD) in New York for a timestamp. */
export function nyDate(ms) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}

/** True when at least one quote traded today (New York time): false on weekends and market holidays. */
export function tradedToday(quotes, nowMs = Date.now()) {
  const today = nyDate(nowMs);
  return quotes.some((q) => q?.time && nyDate(q.time) === today);
}

/**
 * The watchlist brief.
 * items: [{ symbol, quote, advice }]; previous: { SYMBOL: 'buy'|'hold'|'sell' } from the last brief.
 * Returns { text, verdicts } where verdicts is the map to store for next time.
 */
export function buildBrief(items, previous = {}, nowMs = Date.now()) {
  const day = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(nowMs));
  const lines = [`<b>📊 Watchlist brief · ${esc(day)}</b>`];
  const priced = items.filter((i) => i.quote);
  const movers = priced
    .filter((i) => Math.abs(i.quote.changePercent) >= BIG_MOVE_PERCENT)
    .sort((a, b) => Math.abs(b.quote.changePercent) - Math.abs(a.quote.changePercent));

  lines.push('', `<b>Big movers</b> (${BIG_MOVE_PERCENT}% or more)`);
  if (movers.length) {
    for (const i of movers) lines.push(`${i.quote.changePercent >= 0 ? '▲' : '▼'} <b>${esc(i.symbol)}</b> ${signed(i.quote.changePercent)}% at ${money(i.quote.price)}`);
  } else {
    lines.push('None today: every stock moved less than that.');
  }

  const verdicts = { ...previous };
  const changes = [];
  for (const i of items) {
    if (!i.advice) continue;
    const before = previous[i.symbol];
    if (before && before !== i.advice.verdict) changes.push(`<b>${esc(i.symbol)}</b>: ${before} → <b>${i.advice.verdict}</b> (${esc(i.advice.label)})`);
    verdicts[i.symbol] = i.advice.verdict;
  }
  lines.push('', '<b>Adviser changes</b> since the last brief');
  lines.push(...(changes.length ? changes : ['No changes.']));

  lines.push('', '<b>All stocks</b>');
  for (const i of [...priced].sort((a, b) => b.quote.changePercent - a.quote.changePercent)) {
    const v = i.advice ? ` ${VERDICT_ICON[i.advice.verdict]} ${i.advice.verdict}` : '';
    lines.push(`${esc(i.symbol)} ${money(i.quote.price)} ${i.quote.changePercent >= 0 ? '▲' : '▼'} ${signed(i.quote.changePercent)}%${v}`);
  }
  const missing = items.filter((i) => !i.quote).map((i) => i.symbol);
  if (missing.length) lines.push(`No price for ${esc(missing.join(', '))}.`);
  lines.push('', DISCLAIMER);
  return { text: lines.join('\n'), verdicts };
}

/** The app's default watchlist, used by the brief until a list is linked. */
export const DEFAULT_BRIEF_SYMBOLS = ['AAPL', 'MSFT', 'NVDA', 'TSLA', 'AMZN'];

/** Split a long message at line breaks to stay under Telegram's 4096-character limit. */
export function splitMessage(text, max = 4000) {
  const parts = [];
  let current = '';
  for (const line of String(text).split('\n')) {
    const next = current ? `${current}\n${line}` : line;
    if (next.length > max && current) {
      parts.push(current);
      current = line.slice(0, max);
    } else {
      current = next.slice(0, max);
    }
  }
  if (current) parts.push(current);
  return parts;
}
