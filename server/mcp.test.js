import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleApiRequest } from './api.js';
import { TOOLS, checkArguments, handleMcpMessage, samplePoints, summarizeHistory } from './mcp.js';
import { allowedRedirect, parseAuthorizeParams, pkceMatches, sha256Base64url, validClientId } from './oauth.js';

const ORIGIN = 'https://stocks.example.com';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const SYNC_CODE = 'MCPT-ESTA-BCDE-FGHJ';
const VERIFIER = 'a'.repeat(20) + '-verifier-' + 'b'.repeat(30);

const req = (path, init = {}) => handleApiRequest(new Request(`${ORIGIN}${path}`, init));
const form = (obj) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(obj).toString() });

describe('MCP protocol handler (no network)', () => {
  const tools = { get_watchlist: async () => ({ text: 'AAPL', data: { symbols: ['AAPL'] } }) };
  const rpc = (method, params, extra = {}) => ({ jsonrpc: '2.0', id: 1, method, params, ...extra });
  const send = async (msg, headers = {}) => {
    const res = await handleMcpMessage(msg, { tools, headers: new Headers(headers) });
    return { status: res.status, body: res.status === 202 ? null : await res.json() };
  };

  it('negotiates a 2025 protocol version on initialize', async () => {
    const { body } = await send(rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }));
    expect(body.result.protocolVersion).toBe('2025-06-18');
    expect(body.result.capabilities.tools).toBeDefined();
    const unknown = await send(rpc('initialize', { protocolVersion: '1999-01-01' }));
    expect(unknown.body.result.protocolVersion).toBe('2025-11-25');
  });

  it('accepts notifications with 202 and no body', async () => {
    expect((await send({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
  });

  it('lists every tool with a schema', async () => {
    const { body } = await send(rpc('tools/list', {}), { 'mcp-protocol-version': '2025-11-25' });
    expect(body.result.tools.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name));
    for (const t of body.result.tools) expect(t.inputSchema.type).toBe('object');
  });

  it('speaks the stateless 2026-07-28 protocol', async () => {
    const meta = { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } };
    const headers = { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'server/discover' };
    const { body } = await send(rpc('server/discover', meta), headers);
    expect(body.result.supportedVersions).toContain('2026-07-28');
    expect(body.result.resultType).toBe('complete');
    expect(body.result._meta['io.modelcontextprotocol/serverInfo'].name).toBe('stock-viewer');

    const call = await send(rpc('tools/call', { name: 'get_watchlist', arguments: {}, ...meta }), {
      'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/call', 'mcp-name': 'get_watchlist',
    });
    expect(call.body.result.content[0].text).toBe('AAPL');

    const mismatch = await send(rpc('tools/call', { name: 'get_watchlist', arguments: {}, ...meta }), {
      'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/list',
    });
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.error.code).toBe(-32020);

    const missing = await send(rpc('nope/nothing', meta), { 'mcp-protocol-version': '2026-07-28' });
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe(-32601);
  });

  it('rejects an unknown protocol version with the supported list', async () => {
    const { status, body } = await send(rpc('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2030-01-01' } }));
    expect(status).toBe(400);
    expect(body.error.code).toBe(-32022);
    expect(body.error.data.supported).toContain('2025-11-25');
  });

  it('returns bad tool arguments as a tool error the model can read', async () => {
    const { body } = await send(rpc('tools/call', { name: 'get_watchlist', arguments: { oops: 1 } }));
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).toMatch(/unknown argument/);
  });

  it('checks arguments against the tool schemas', () => {
    const quote = TOOLS.find((t) => t.name === 'get_quote');
    expect(checkArguments(quote, { stocks: ['AAPL'] })).toBeNull();
    expect(checkArguments(quote, {})).toMatch(/required/);
    expect(checkArguments(quote, { stocks: [] })).toMatch(/at least/);
    expect(checkArguments(quote, { stocks: Array(11).fill('A') })).toMatch(/at most/);
    const hist = TOOLS.find((t) => t.name === 'get_price_history');
    expect(checkArguments(hist, { stock: 'AAPL', range: '5Y' })).toMatch(/one of/);
  });

  it('summarizes price history', () => {
    const points = Array.from({ length: 100 }, (_, i) => ({ t: `2026-01-01 ${i}`, c: 100 + i }));
    const s = summarizeHistory('X', '1M', points);
    expect(s).toMatchObject({ start: 100, end: 199, high: 199, low: 100, changePercent: 99 });
    expect(s.points).toHaveLength(30);
    expect(samplePoints(points, 30).at(-1)).toBe(points.at(-1));
  });
});

describe('OAuth helpers', () => {
  it('only sends people back to Claude or a loopback address', () => {
    expect(allowedRedirect(CALLBACK)).toBe(true);
    expect(allowedRedirect('http://localhost:3118/callback')).toBe(true);
    expect(allowedRedirect('http://127.0.0.1:9999/callback')).toBe(true);
    expect(allowedRedirect('https://evil.example.com/api/mcp/auth_callback')).toBe(false);
    expect(allowedRedirect('https://claude.ai.evil.com/api/mcp/auth_callback')).toBe(false);
    expect(allowedRedirect('https://claude.ai/other')).toBe(false);
    expect(allowedRedirect('not a url')).toBe(false);
  });

  it('accepts registered and metadata-document client ids', () => {
    expect(validClientId('mcp_client_abcdefghijklmnopqrst')).toBe(true);
    expect(validClientId('https://claude.ai/oauth/claude-code-client-metadata')).toBe(true);
    expect(validClientId('')).toBe(false);
    expect(validClientId('random')).toBe(false);
  });

  it('checks PKCE S256', async () => {
    const challenge = await sha256Base64url(VERIFIER);
    expect(await pkceMatches(VERIFIER, challenge)).toBe(true);
    expect(await pkceMatches(VERIFIER + 'x', challenge)).toBe(false);
    expect(await pkceMatches('short', challenge)).toBe(false);
  });

  it('refuses sign-in links without PKCE', () => {
    const r = parseAuthorizeParams(new URLSearchParams({ client_id: 'mcp_client_abcdefghijklmnopqrst', redirect_uri: CALLBACK, response_type: 'code' }));
    expect(r.error).toMatch(/PKCE/);
    expect(r.redirect).toBe(true);
  });
});

describe('MCP server end to end (sample data, in-memory store)', () => {
  let accessToken;
  let refreshToken;

  beforeAll(async () => {
    delete process.env.FINNHUB_API_KEY;
    delete process.env.TWELVE_DATA_API_KEY;
    process.env.SYNC_MEMORY_STORE = '1';
    // The list the website synced.
    await req('/api/watchlist', { method: 'PUT', headers: { 'x-sync-code': SYNC_CODE, 'content-type': 'application/json' }, body: JSON.stringify({ symbols: ['AAPL', 'MSFT'], updatedAt: 1 }) });
  });
  afterAll(() => { delete process.env.SYNC_MEMORY_STORE; });

  const mcp = async (method, params = {}, token = accessToken) => {
    const res = await req('/api/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}`, 'mcp-protocol-version': '2025-11-25' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 7, method, params }),
    });
    return { status: res.status, headers: res.headers, body: res.status === 401 ? null : await res.json() };
  };
  const tool = async (name, args = {}) => (await mcp('tools/call', { name, arguments: args })).body.result;

  it('asks for sign-in with a pointer to the discovery documents', async () => {
    const res = await req('/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain(`resource_metadata="${ORIGIN}/api/oauth-protected-resource"`);
    const pr = await (await req('/.well-known/oauth-protected-resource/api/mcp')).json();
    expect(pr).toMatchObject({ resource: `${ORIGIN}/api/mcp`, authorization_servers: [ORIGIN] });
    const byRewrite = await (await req('/api?route=oauth-protected-resource')).json();
    expect(byRewrite.resource).toBe(`${ORIGIN}/api/mcp`);
    const as = await (await req('/.well-known/oauth-authorization-server')).json();
    expect(as).toMatchObject({ issuer: ORIGIN, code_challenge_methods_supported: ['S256'], token_endpoint: `${ORIGIN}/api/oauth-token` });
    expect((await req('/api/mcp')).status).toBe(405);
  });

  it('signs in with the sync code (register, authorize, token, refresh)', async () => {
    const reg = await req('/api/oauth-register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: [CALLBACK], client_name: 'Claude' }) });
    expect(reg.status).toBe(201);
    const { client_id: clientId } = await reg.json();
    const bad = await req('/api/oauth-register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['https://evil.example.com/cb'] }) });
    expect(bad.status).toBe(400);

    const auth = {
      response_type: 'code', client_id: clientId, redirect_uri: CALLBACK, state: 'xyz',
      code_challenge: await sha256Base64url(VERIFIER), code_challenge_method: 'S256', resource: `${ORIGIN}/api/mcp`, scope: 'watchlist',
    };
    const page = await req(`/api/oauth-authorize?${new URLSearchParams(auth)}`);
    expect(page.status).toBe(200);
    const pageHtml = await page.text();
    expect(pageHtml).toContain('Sync code');
    expect(pageHtml).toContain('Claude (claude.ai)');
    expect((await req(`/api/oauth-authorize?${new URLSearchParams({ ...auth, redirect_uri: 'https://evil.example.com/cb' })}`)).status).toBe(400);

    const wrong = await req('/api/oauth-authorize', form({ ...auth, sync_code: 'ZZZZ-ZZZZ-ZZZZ-ZZZZ' }));
    expect(wrong.status).toBe(401);
    expect(await wrong.text()).toContain('match a watchlist');

    const ok = await req('/api/oauth-authorize', form({ ...auth, sync_code: SYNC_CODE.toLowerCase() }));
    expect(ok.status).toBe(302);
    const back = new URL(ok.headers.get('location'));
    expect(`${back.origin}${back.pathname}`).toBe(CALLBACK);
    expect(back.searchParams.get('state')).toBe('xyz');
    expect(back.searchParams.get('iss')).toBe(ORIGIN);
    const code = back.searchParams.get('code');

    const badPkce = await req('/api/oauth-token', form({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: CALLBACK, code_verifier: VERIFIER + 'x' }));
    expect((await badPkce.json()).error).toBe('invalid_grant');
    // A failed exchange still uses up the code; sign in again.
    const again = new URL((await req('/api/oauth-authorize', form({ ...auth, sync_code: SYNC_CODE }))).headers.get('location')).searchParams.get('code');
    const tok = await req('/api/oauth-token', form({ grant_type: 'authorization_code', code: again, client_id: clientId, redirect_uri: CALLBACK, code_verifier: VERIFIER, resource: `${ORIGIN}/api/mcp` }));
    expect(tok.status).toBe(200);
    const t1 = await tok.json();
    expect(t1).toMatchObject({ token_type: 'Bearer', scope: 'watchlist' });
    const reuse = await req('/api/oauth-token', form({ grant_type: 'authorization_code', code: again, client_id: clientId, redirect_uri: CALLBACK, code_verifier: VERIFIER }));
    expect((await reuse.json()).error).toBe('invalid_grant');

    const ref = await req('/api/oauth-token', form({ grant_type: 'refresh_token', refresh_token: t1.refresh_token, client_id: clientId }));
    const t2 = await ref.json();
    expect(t2.access_token).toBeTruthy();
    expect(t2.refresh_token).not.toBe(t1.refresh_token);
    const oldRefresh = await req('/api/oauth-token', form({ grant_type: 'refresh_token', refresh_token: t1.refresh_token }));
    expect((await oldRefresh.json()).error).toBe('invalid_grant');
    accessToken = t2.access_token;
    refreshToken = t2.refresh_token;
    expect(refreshToken).toMatch(/^mcp_rt_/);
  });

  it('rejects a wrong token', async () => {
    const res = await mcp('tools/list', {}, 'mcp_at_wrong');
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('invalid_token');
  });

  it('initializes and lists tools when signed in', async () => {
    const init = await mcp('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    expect(init.body.result.serverInfo.name).toBe('stock-viewer');
    const list = await mcp('tools/list');
    expect(list.body.result.tools.length).toBe(TOOLS.length);
  });

  it('reads the synced watchlist', async () => {
    const r = await tool('get_watchlist');
    expect(r.isError).toBe(false);
    expect(r.structuredContent.symbols).toEqual(['AAPL', 'MSFT']);
    expect(r.content[0].text).toMatch(/AAPL .*\$\d/);
  });

  it('adds and removes stocks by name or ticker, and the website sees it', async () => {
    const add = await tool('add_to_watchlist', { stocks: ['Nvidia', 'aapl', 'TSLA'] });
    expect(add.structuredContent.added).toEqual(['NVDA', 'TSLA']);
    expect(add.structuredContent.alreadyOnList).toEqual(['AAPL']);
    const site = await (await req('/api/watchlist', { headers: { 'x-sync-code': SYNC_CODE } })).json();
    expect(site.symbols).toEqual(['AAPL', 'MSFT', 'NVDA', 'TSLA']);
    expect(site.updatedAt).toBeGreaterThan(1);

    const rm = await tool('remove_from_watchlist', { stocks: ['tesla', 'MSFT', 'GOOGL'] });
    expect(rm.structuredContent.removed).toEqual(['TSLA', 'MSFT']);
    expect(rm.structuredContent.notOnList).toEqual(['GOOGL']);
    expect(rm.structuredContent.symbols).toEqual(['AAPL', 'NVDA']);
  });

  it('gets quotes, advice, history and the brief', async () => {
    const q = await tool('get_quote', { stocks: ['apple', 'AMZN'] });
    expect(q.structuredContent.quotes.map((x) => x.symbol)).toEqual(['AAPL', 'AMZN']);
    const a = await tool('get_advice', { stock: 'NVDA' });
    expect(['buy', 'hold', 'sell']).toContain(a.structuredContent.overall.verdict);
    expect(a.content[0].text).toMatch(/Valuation:/);
    expect(a.content[0].text).toMatch(/not financial advice/);
    const h = await tool('get_price_history', { stock: 'AAPL', range: '1W' });
    expect(h.structuredContent).toMatchObject({ symbol: 'AAPL', range: '1W' });
    expect(h.structuredContent.points.length).toBeLessThanOrEqual(30);
    const b = await tool('get_brief');
    expect(b.content[0].text).toMatch(/Watchlist brief/);
    expect(b.content[0].text).toMatch(/AAPL/);
  });
});
