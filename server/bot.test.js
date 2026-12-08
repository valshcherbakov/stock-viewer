import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildBrief, formatSymbolReply, nyDate, parseCommand, parseTickers, splitMessage, tradedToday,
} from './bot.js';
import { createRateLimiter } from './lib.js';
import { handleApiRequest } from './api.js';

describe('parseTickers', () => {
  it('reads plain, lowercase and $ tickers', () => {
    expect(parseTickers('aapl')).toEqual(['AAPL']);
    expect(parseTickers('AAPL, msft nvda')).toEqual(['AAPL', 'MSFT', 'NVDA']);
    expect(parseTickers('what about $tsla and $brk.b?')).toEqual(['TSLA', 'BRK.B']);
  });

  it('skips the words around a ticker', () => {
    expect(parseTickers("How's TSLA doing today?")).toEqual(['TSLA']);
    expect(parseTickers('show me the price of nvda please')).toEqual(['NVDA']);
    expect(parseTickers('hi')).toEqual([]);
  });

  it('caps at 5 and drops duplicates', () => {
    expect(parseTickers('a b c d e f g a')).toEqual(['B', 'C', 'D', 'E', 'F']);
    expect(parseTickers('AAPL aapl $AAPL')).toEqual(['AAPL']);
  });
});

describe('parseCommand', () => {
  it('splits command and argument', () => {
    expect(parseCommand('/link abcd-efgh')).toEqual({ command: 'link', arg: 'abcd-efgh' });
    expect(parseCommand('/brief@StockBot')).toEqual({ command: 'brief', arg: '' });
    expect(parseCommand('AAPL')).toBeNull();
  });
});

const q = (symbol, price, changePercent, time = Date.now()) => ({
  symbol, name: `${symbol} Inc`, price, change: (price * changePercent) / 100, changePercent, time,
});
const adv = (verdict) => ({ verdict, label: { buy: 'Leaning buy', hold: 'Hold / wait', sell: 'Leaning sell' }[verdict], reasons: ['Trend <up>.'], entry: 'Buy in parts.' });

describe('formatSymbolReply', () => {
  it('shows arrows and signs, not just colour, and escapes HTML', () => {
    const up = formatSymbolReply({ symbol: 'AAPL', quote: q('AAPL', 200, 1.5), advice: adv('buy') });
    expect(up).toMatch(/\$200\.00 {2}▲ \+3\.00 \(\+1\.50%\)/);
    expect(up).toMatch(/Leaning buy/);
    expect(up).toContain('Trend &lt;up&gt;.');
    const down = formatSymbolReply({ symbol: 'TSLA', quote: q('TSLA', 100, -2), advice: null }, { full: false });
    expect(down).toMatch(/▼ −2\.00 \(−2\.00%\)/);
    expect(down).toMatch(/not available/);
  });

  it('explains a symbol with no data', () => {
    expect(formatSymbolReply({ symbol: 'ZZZZ', quote: null, advice: null, error: 'No quote found for ZZZZ' })).toMatch(/No quote found/);
  });
});

describe('buildBrief', () => {
  it('lists big movers, adviser changes and every stock', () => {
    const items = [
      { symbol: 'AAPL', quote: q('AAPL', 200, 0.5), advice: adv('buy') },
      { symbol: 'NVDA', quote: q('NVDA', 120, 4.2), advice: adv('hold') },
      { symbol: 'TSLA', quote: q('TSLA', 300, -3.1), advice: adv('sell') },
      { symbol: 'XYZ', quote: null, advice: null },
    ];
    const { text, verdicts } = buildBrief(items, { AAPL: 'hold', NVDA: 'hold' });
    expect(text).toMatch(/▲ <b>NVDA<\/b> \+4\.20%/);
    expect(text).toMatch(/▼ <b>TSLA<\/b> −3\.10%/);
    expect(text.indexOf('NVDA')).toBeLessThan(text.indexOf('TSLA'));
    expect(text).toMatch(/AAPL<\/b>: hold → <b>buy/);
    expect(text).not.toMatch(/NVDA<\/b>: hold →/);
    expect(text).toMatch(/No price for XYZ/);
    expect(verdicts).toEqual({ AAPL: 'buy', NVDA: 'hold', TSLA: 'sell' });
  });

  it('says so when nothing moved or changed', () => {
    const { text } = buildBrief([{ symbol: 'AAPL', quote: q('AAPL', 200, 0.1), advice: adv('hold') }], { AAPL: 'hold' });
    expect(text).toMatch(/None today/);
    expect(text).toMatch(/No changes\./);
  });
});

describe('market day and message helpers', () => {
  it('knows whether the market traded today in New York', () => {
    const now = Date.parse('2026-12-08T16:00:00Z');
    expect(nyDate(now)).toBe('2026-12-08');
    expect(tradedToday([{ time: Date.parse('2026-12-08T15:00:00Z') }], now)).toBe(true);
    expect(tradedToday([{ time: Date.parse('2026-12-05T20:59:00Z') }, null], now)).toBe(false);
  });

  it('splits long messages at line breaks', () => {
    const parts = splitMessage(Array.from({ length: 10 }, (_, i) => `line ${i}`.padEnd(30, '.')).join('\n'), 100);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.length <= 100)).toBe(true);
    expect(parts.join('\n').split('\n')).toHaveLength(10);
  });

  it('rate limiter lets one call wait longer than the default', async () => {
    let t = 0;
    const sleep = async (ms) => { t += ms; };
    const limit = createRateLimiter({ perMinute: 1, maxWaitMs: 1000, now: () => t, sleep });
    await limit.run(() => 'first');
    await expect(limit.run(() => 'second')).rejects.toMatchObject({ status: 429 });
    await expect(limit.run(() => 'third', { maxWaitMs: 70_000 })).resolves.toBe('third');
  });
});

// ---------- Routes, with sample market data and Telegram mocked ----------

const TOKEN = '123456:test-token';
const CHAT = '4242';
const sha256Hex = async (text) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, '0')).join('');

describe('Telegram bot routes', () => {
  const realFetch = globalThis.fetch;
  let sent;
  let updateId = 1000;
  let secret;

  const post = async (text, { chatId = CHAT, headerSecret = secret, messageId = 7 } = {}) => {
    const res = await handleApiRequest(new Request('http://localhost/api?route=telegram', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(headerSecret ? { 'x-telegram-bot-api-secret-token': headerSecret } : {}) },
      body: JSON.stringify({ update_id: updateId++, message: { message_id: messageId, chat: { id: Number(chatId) }, text } }),
    }));
    return res;
  };
  const messages = () => sent.filter((c) => c.method === 'sendMessage').map((c) => c.body.text).join('\n---\n');

  beforeEach(async () => {
    sent = [];
    delete process.env.FINNHUB_API_KEY;
    delete process.env.TWELVE_DATA_API_KEY;
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    process.env.TELEGRAM_CHAT_ID = CHAT;
    process.env.CRON_SECRET = 'cron-secret';
    process.env.SYNC_MEMORY_STORE = '1';
    secret = (await sha256Hex(`stock-viewer-webhook:${TOKEN}`)).slice(0, 48);
    globalThis.fetch = vi.fn(async (url, init) => {
      const m = String(url).match(/^https:\/\/api\.telegram\.org\/bot([^/]+)\/(\w+)$/);
      if (!m) throw new Error(`unexpected fetch ${url}`);
      sent.push({ token: m[1], method: m[2], body: JSON.parse(init.body) });
      return Response.json({ ok: true, result: true });
    });
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    for (const k of ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'CRON_SECRET', 'SYNC_MEMORY_STORE', 'BRIEF_SYMBOLS']) delete process.env[k];
  });

  it('rejects calls without the webhook secret', async () => {
    expect((await post('AAPL', { headerSecret: 'wrong' })).status).toBe(401);
    expect((await post('AAPL', { headerSecret: '' })).status).toBe(401);
    expect(sent).toHaveLength(0);
  });

  it('answers a ticker with price and adviser read', async () => {
    const res = await post("how's aapl?");
    expect(res.status).toBe(200);
    const reply = sent.find((c) => c.method === 'sendMessage');
    expect(reply.token).toBe(TOKEN);
    expect(reply.body.chat_id).toBe(CHAT);
    expect(reply.body.parse_mode).toBe('HTML');
    expect(reply.body.text).toMatch(/<b>AAPL<\/b> · Apple Inc/);
    expect(reply.body.text).toMatch(/[▲▼]/);
    expect(reply.body.text).toMatch(/Adviser: <b>/);
    expect(reply.body.text).toMatch(/not financial advice/);
  });

  it('ignores every other chat', async () => {
    expect((await post('AAPL', { chatId: '999' })).status).toBe(200);
    expect(sent).toHaveLength(0);
  });

  it('tells the sender their chat id before TELEGRAM_CHAT_ID is set', async () => {
    delete process.env.TELEGRAM_CHAT_ID;
    await post('/start', { chatId: '555' });
    expect(messages()).toMatch(/chat id is <code>555<\/code>/);
    expect(messages()).not.toMatch(/Adviser/);
  });

  it('handles a re-sent update only once', async () => {
    const body = JSON.stringify({ update_id: 1, message: { message_id: 1, chat: { id: Number(CHAT) }, text: '/help' } });
    const req = () => new Request('http://localhost/api/telegram', { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': secret }, body });
    await handleApiRequest(req());
    await handleApiRequest(req());
    expect(sent.filter((c) => c.method === 'sendMessage')).toHaveLength(1);
  });

  it('links the app watchlist by sync code and deletes the code message', async () => {
    const code = 'WXYZ-WXYZ-WXYZ-WXYZ';
    await handleApiRequest(new Request('http://localhost/api/watchlist', {
      method: 'PUT', headers: { 'x-sync-code': code, 'content-type': 'application/json' }, body: JSON.stringify({ symbols: ['META', 'QQQ'], updatedAt: 5 }),
    }));
    await post(`/link ${code.toLowerCase()}`, { messageId: 99 });
    expect(sent.find((c) => c.method === 'deleteMessage')?.body).toEqual({ chat_id: CHAT, message_id: 99 });
    expect(messages()).toMatch(/Linked.*META, QQQ/);
    sent = [];
    await post('/list');
    expect(messages()).toMatch(/META, QQQ \(from your app watchlist\)/);
    sent = [];
    await post('/unlink');
    await post('/list');
    expect(messages()).toMatch(/AAPL, MSFT, NVDA, TSLA, AMZN/);
  });

  it('refuses a bad sync code', async () => {
    await post('/link nope');
    expect(messages()).toMatch(/followed by the sync code/);
    expect(sent.some((c) => c.method === 'deleteMessage')).toBe(false);
  });

  it('sends the brief only with the cron secret', async () => {
    const call = (headers = {}, qs = '') => handleApiRequest(new Request(`http://localhost/api/brief${qs}`, { headers }));
    expect((await call()).status).toBe(401);
    expect((await call({ authorization: 'Bearer nope' })).status).toBe(401);
    expect(sent).toHaveLength(0);

    process.env.BRIEF_SYMBOLS = 'AAPL,NVDA';
    const res = await call({ authorization: 'Bearer cron-secret' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sent: true, symbols: 2 });
    const text = messages();
    expect(text).toMatch(/Watchlist brief/);
    expect(text).toMatch(/Big movers/);
    expect(text).toMatch(/AAPL \$\d+\.\d\d [▲▼]/);
    expect(text).not.toMatch(/Tip: send \/link/);
  });

  it('says what is missing when the brief is not set up', async () => {
    delete process.env.CRON_SECRET;
    const res = await handleApiRequest(new Request('http://localhost/api/brief', { headers: { authorization: 'Bearer x' } }));
    expect(res.status).toBe(501);
  });

  it('setup registers the webhook on this site with the secret', async () => {
    const wrong = await handleApiRequest(new Request('https://app.example.com/api?route=telegram-setup&key=nope'));
    expect(wrong.status).toBe(401);
    const res = await handleApiRequest(new Request('https://app.example.com/api?route=telegram-setup&key=cron-secret'));
    expect(res.status).toBe(200);
    const hook = sent.find((c) => c.method === 'setWebhook').body;
    expect(hook).toMatchObject({ url: 'https://app.example.com/api/telegram', secret_token: secret, allowed_updates: ['message'] });
    expect(sent.find((c) => c.method === 'setMyCommands').body.commands.map((c) => c.command)).toContain('brief');
    expect(JSON.stringify(await res.json())).not.toContain(TOKEN);
  });
});
