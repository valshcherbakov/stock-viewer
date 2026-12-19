// The MCP (Model Context Protocol) server: lets an AI app such as Claude use the
// watchlist as a set of tools ("get a quote", "add a stock", ...). Claude is the
// agent: it reads what the person asks, picks the tools, and writes the answer.
//
// This file holds the protocol part only: the tool list and a JSON-RPC handler.
// The work each tool does is passed in (see mcpTools in server/api.js), so this
// file makes no network calls and is easy to unit test.
//
// Transport: Streamable HTTP, stateless, one JSON answer per POST. It speaks both
// protocol eras: 2025-03-26 to 2025-11-25 (an `initialize` handshake first) and
// 2026-07-28 (no handshake; each request names its version in params._meta).

export const SERVER_INFO = { name: 'stock-viewer', title: 'Stock Viewer watchlist', version: '1.0.0' };
export const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
export const MODERN_VERSIONS = ['2026-07-28'];
export const SUPPORTED_VERSIONS = [...MODERN_VERSIONS, ...LEGACY_VERSIONS];

const META_VERSION = 'io.modelcontextprotocol/protocolVersion';
const META_SERVER = 'io.modelcontextprotocol/serverInfo';

export const INSTRUCTIONS = [
  "Tools for the user's personal stock watchlist (the same list as their Stock Viewer website and Siri brief).",
  'Stocks can be given by ticker (AAPL) or company name (Apple); the tools look names up.',
  'Changes made with add_to_watchlist / remove_from_watchlist show up on the website within about two minutes.',
  'The adviser is a free rule-based signal (price trend: moving averages, RSI, 52-week range; plus earnings vs estimates, P/E valuation, analyst ratings and keyword-scored news headlines), not financial advice: say so when you pass on a buy/hold/sell read.',
  'Chart data is limited to 8 lookups a minute, so prefer get_quote for prices and call get_advice or get_price_history only for the stocks the user asks about.',
].join(' ');

const stockList = (description) => ({
  type: 'array',
  description,
  items: { type: 'string' },
  minItems: 1,
  maxItems: 10,
});

/** Tool definitions, in a fixed order. */
export const TOOLS = [
  {
    name: 'get_watchlist',
    title: 'Show my watchlist',
    description: "The stocks on the user's watchlist, each with its latest price and today's change.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'get_quote',
    title: 'Get stock prices',
    description: "Latest price, today's change and today's high/low for one or more stocks, on the watchlist or not.",
    inputSchema: {
      type: 'object',
      properties: { stocks: stockList('Tickers or company names, e.g. ["AAPL", "Tesla"]. Up to 10.') },
      required: ['stocks'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'get_advice',
    title: 'Get the adviser read',
    description:
      'The rule-based adviser read for one stock: an overall leaning buy / hold / leaning sell built from the price trend (50- and 200-day averages, 14-day RSI, 52-week range) and the business (earnings vs analyst estimates and growth, P/E valuation, analyst ratings, the past week\'s news headlines), with reasons, the next earnings date when it is close, and an entry note. Not financial advice.',
    inputSchema: {
      type: 'object',
      properties: { stock: { type: 'string', description: 'Ticker or company name, e.g. "NVDA" or "Nvidia".' } },
      required: ['stock'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'get_price_history',
    title: 'Get price history',
    description:
      'How one stock moved over a period: start and end price, change in %, high and low, plus up to 30 sampled prices. Ranges: 1D (today, 5-minute steps), 1W, 1M, 1Y.',
    inputSchema: {
      type: 'object',
      properties: {
        stock: { type: 'string', description: 'Ticker or company name.' },
        range: { type: 'string', enum: ['1D', '1W', '1M', '1Y'], description: 'Period. Defaults to 1M.' },
      },
      required: ['stock'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'get_brief',
    title: 'Get my daily brief',
    description:
      "The daily watchlist brief, same as the Siri one: big movers, adviser changes since the last brief, and every stock's price and verdict.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'add_to_watchlist',
    title: 'Add stocks to my watchlist',
    description: "Add one or more stocks to the user's watchlist (max 30 stocks in all). Names are looked up; unknown stocks are skipped and reported.",
    inputSchema: {
      type: 'object',
      properties: { stocks: stockList('Tickers or company names to add, e.g. ["Microsoft", "AMD"].') },
      required: ['stocks'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'remove_from_watchlist',
    title: 'Remove stocks from my watchlist',
    description: "Remove one or more stocks from the user's watchlist.",
    inputSchema: {
      type: 'object',
      properties: { stocks: stockList('Tickers or company names to remove.') },
      required: ['stocks'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
];

const TOOL_NAMES = new Set(TOOLS.map((t) => t.name));

// JSON-RPC error codes.
export const ERR = {
  PARSE: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL: -32603,
  HEADER_MISMATCH: -32020,
  UNSUPPORTED_VERSION: -32022,
};

/** A tool's input problem, shown to the model as a tool error it can fix. */
export class ToolInputError extends Error {}

const jsonResponse = (status, body) =>
  new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: body === null ? { 'Cache-Control': 'no-store' } : { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });

const rpcError = (id, code, message, data) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data ? { data } : {}) } });

/** Check a tool's arguments against the small subset of JSON Schema the tools use. */
export function checkArguments(tool, args) {
  const a = args ?? {};
  if (typeof a !== 'object' || Array.isArray(a)) return 'arguments must be an object';
  const { properties = {}, required = [] } = tool.inputSchema;
  for (const key of required) if (a[key] === undefined || a[key] === null) return `"${key}" is required`;
  for (const [key, value] of Object.entries(a)) {
    const prop = properties[key];
    if (!prop) return `unknown argument "${key}"`;
    if (prop.type === 'string' && typeof value !== 'string') return `"${key}" must be a string`;
    if (prop.enum && !prop.enum.includes(value)) return `"${key}" must be one of ${prop.enum.join(', ')}`;
    if (prop.type === 'array') {
      if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) return `"${key}" must be a list of strings`;
      if (value.length < (prop.minItems ?? 0)) return `"${key}" needs at least ${prop.minItems} item`;
      if (value.length > (prop.maxItems ?? Infinity)) return `"${key}" can have at most ${prop.maxItems} items`;
    }
  }
  return null;
}

/**
 * Handle one MCP POST body.
 * tools: { [toolName]: async (args) => ({ text, data }) } for the signed-in list.
 * headers: the request headers (for the 2026 protocol's header checks).
 * Returns a web-standard Response.
 */
export async function handleMcpMessage(message, { tools, headers = new Headers() }) {
  if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return jsonResponse(400, rpcError(message?.id, ERR.INVALID_REQUEST, 'Expected one JSON-RPC 2.0 request'));
  }
  const { id, method } = message;
  const params = message.params ?? {};
  const isNotification = id === undefined;
  if (isNotification) return jsonResponse(202, null); // notifications/initialized and friends: nothing to do

  // Which protocol era is this request from?
  const metaVersion = params?._meta?.[META_VERSION];
  const headerVersion = headers.get('mcp-protocol-version');
  const modern = method !== 'initialize' && (typeof metaVersion === 'string' || MODERN_VERSIONS.includes(headerVersion));
  const version = modern ? metaVersion || headerVersion : headerVersion || '2025-03-26';

  const reply = (result) => {
    const body = { ...result, resultType: 'complete' };
    if (modern) body._meta = { ...(result._meta || {}), [META_SERVER]: SERVER_INFO };
    return jsonResponse(200, { jsonrpc: '2.0', id, result: body });
  };
  const fail = (code, msg, data) => {
    const status = !modern ? 200 : code === ERR.METHOD_NOT_FOUND ? 404 : code === ERR.INTERNAL ? 500 : 400;
    return jsonResponse(status, rpcError(id, code, msg, data));
  };

  if (method !== 'initialize' && !SUPPORTED_VERSIONS.includes(version)) {
    return jsonResponse(400, rpcError(id, ERR.UNSUPPORTED_VERSION, `Unsupported protocol version: ${version}`, { supported: SUPPORTED_VERSIONS, requested: version }));
  }
  if (modern) {
    const mismatch = headerMismatch(headers, message, metaVersion);
    if (mismatch) return jsonResponse(400, rpcError(id, ERR.HEADER_MISMATCH, mismatch));
  }

  switch (method) {
    case 'initialize': {
      const asked = params.protocolVersion;
      return reply({
        protocolVersion: LEGACY_VERSIONS.includes(asked) ? asked : LEGACY_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    case 'server/discover':
      return reply({
        supportedVersions: SUPPORTED_VERSIONS,
        capabilities: { tools: { listChanged: false } },
        instructions: INSTRUCTIONS,
        ttlMs: 3_600_000,
        cacheScope: 'public',
      });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply(modern ? { tools: TOOLS, ttlMs: 3_600_000, cacheScope: 'public' } : { tools: TOOLS });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === params.name);
      if (!tool || !TOOL_NAMES.has(params.name) || !tools[params.name]) return fail(ERR.INVALID_PARAMS, `Unknown tool: ${params.name}`);
      const problem = checkArguments(tool, params.arguments);
      if (problem) return reply(toolError(`Invalid arguments for ${tool.name}: ${problem}.`));
      try {
        const { text, data } = await tools[tool.name](params.arguments ?? {});
        return reply({ content: [{ type: 'text', text }], ...(data !== undefined ? { structuredContent: data } : {}), isError: false });
      } catch (err) {
        // Tool failures go back to the model as a result it can read and explain.
        const msg = err instanceof ToolInputError || err?.status ? err.message : 'Something went wrong on the server. Try again in a minute.';
        return reply(toolError(msg));
      }
    }
    default:
      return fail(ERR.METHOD_NOT_FOUND, `Method not found: ${method}`);
  }
}

const toolError = (text) => ({ content: [{ type: 'text', text }], isError: true });

/** 2026-07-28: the HTTP headers that mirror the body must agree with it. */
function headerMismatch(headers, message, metaVersion) {
  const decode = (v) => {
    const m = /^=\?base64\?(.*)\?=$/.exec(v ?? '');
    return m ? new TextDecoder().decode(Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0))) : v;
  };
  const hv = headers.get('mcp-protocol-version');
  if (hv && metaVersion && hv !== metaVersion) return `Header mismatch: MCP-Protocol-Version '${hv}' does not match body '${metaVersion}'`;
  const hm = headers.get('mcp-method');
  if (hm && hm !== message.method) return `Header mismatch: Mcp-Method '${hm}' does not match body '${message.method}'`;
  const hn = headers.get('mcp-name');
  const bodyName = message.params?.name ?? message.params?.uri;
  if (hn && bodyName !== undefined && decode(hn) !== bodyName) return `Header mismatch: Mcp-Name does not match body '${bodyName}'`;
  return null;
}

/** Pick about `max` evenly spaced points (always keeping the last one). */
export function samplePoints(points, max = 30) {
  if (points.length <= max) return points;
  const step = (points.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => points[Math.round(i * step)]);
}

/**
 * Price history -> a short summary for the model. points: [{ t, c }], oldest
 * first; t is the exchange's local (New York) time as Twelve Data gives it.
 */
export function summarizeHistory(symbol, range, points) {
  if (!points.length) return null;
  const first = points[0].c;
  const last = points.at(-1).c;
  const closes = points.map((p) => p.c);
  const round = (n) => Math.round(n * 100) / 100;
  return {
    symbol,
    range,
    from: points[0].t,
    to: points.at(-1).t,
    timeZone: 'America/New_York',
    start: round(first),
    end: round(last),
    changePercent: round(((last - first) / first) * 100),
    high: round(Math.max(...closes)),
    low: round(Math.min(...closes)),
    points: samplePoints(points).map((p) => ({ t: p.t, c: round(p.c) })),
  };
}
