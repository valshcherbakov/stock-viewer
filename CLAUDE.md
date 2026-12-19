# stock-viewer

Personal stock watchlist: the user picks tickers, sees live quotes, sparklines and a detail chart. React + Vite front end, a small API that hides market data keys, deployed on Vercel.

## Commands

- `npm install`: install dependencies (Node 20.19+; CI and Vercel use Node 22)
- `npm run dev`: app on http://localhost:5173, API on :8787 (Vite proxies `/api`)
- `npm test`: Vitest unit tests (`server/*.test.js`)
- `npm run build`: production build into `dist/`
- `npm start`: serve `dist/` and the API together on :8787

Run `npm test && npm run build` before every commit. Both must pass; CI (`.github/workflows/ci.yml`) runs the same.

## Architecture

```
api/index.js          Vercel Function entry; vercel.json rewrites /api/<route> to /api?route=<route>
server/api.js         web-standard handler (Request -> Response) for every /api route
server/lib.js         pure helpers: symbol parsing, response parsing, TTL cache, rate limiter, sample data
server/fundamentals.js pure helpers for the adviser's earnings / valuation / analysts / news read (Finnhub parsers, scoring, sample data)
server/assistant.js   pure helpers for the Siri routes: spoken name -> ticker, spoken answers, the watchlist brief
server/mcp.js         MCP server protocol (no network): tool list + JSON-RPC handler, both protocol eras (2025 initialize, 2026-07-28 stateless)
server/oauth.js       pure OAuth helpers for MCP sign-in: metadata, redirect allowlist, PKCE, sign-in page
server/index.js       local Node server (dev + `npm start`); not used on Vercel
src/App.jsx           page layout, quote polling (60 s)
src/components/       AddTicker, WatchlistTable (rows fetch their 1D sparkline), DetailPanel
src/useFetch.js       fetch + interval refresh + retry after errors
src/useWatchlist.js   watchlist and selection, saved in localStorage and the ?list= URL param, synced via /api/watchlist when a sync code is set: the server's copy always wins unless this device has an unsaved change (`reconcile` in src/watchlistState.js); the server stamps saves with its own clock, device clocks are never compared. Without sync, the device's saved list wins over ?list= and defaults
src/components/SyncPanel.jsx  create / enter / turn off a sync code
src/components/AdviserPanel.jsx  "Financial adviser" button: rule-based buy / hold / sell read from /api/advice (overall lean, then price trend, earnings, valuation, analysts, news)
src/canonicalHost.js  production builds forward per-deployment *.vercel.app addresses to the main domain (where the list and sync code are saved); vite.config.js passes Vercel's build-time host names
src/useTheme.js       light/dark theme (data-theme on <html>), saved in localStorage
src/styles.css        design tokens (CSS variables) and all styles
```

API routes: `watchlist` (GET/PUT with an `X-Sync-Code` header; stores the list in Upstash Redis under a SHA-256 of the code; 501 when no Redis env vars), `status` (also runs cached live connection checks for the header pills; the Twelve Data check costs 1 credit per 10 min), `quotes?symbols=A,B`, `details?symbol=A`, `history?symbol=A&range=1D|1W|1M|1Y`, `advice?symbol=A` (rule-based: price trend from `computeSignals` in `server/lib.js` (50/200-day averages, 14-day RSI, 52-week position; 1 Twelve Data call per symbol per 6 h) plus earnings, valuation, analyst ratings and news from `computeFundamentals` in `server/fundamentals.js` (free Finnhub `stock/metric`, `stock/earnings`, `calendar/earnings`, `stock/recommendation` cached 12 h, `company-news` cached 30 min: at most 5 Finnhub calls per stock); `combineAdvice` adds them into the overall lean; CDN 30 min). `ask` and the MCP `get_advice` use the same full read; the `brief` and `warm` stay price-trend only so a 20-stock brief doesn't spend ~100 Finnhub calls. `ask?q=apple` and `brief?style=speech|text` (optional `X-Sync-Code` header for the user's list) return plain text for Siri via Apple Shortcuts (`docs/siri-shortcuts-guide.md`); names are resolved with Finnhub `/search` (cached 7 days). The brief reads the adviser one stock at a time, waits for Twelve Data slots at most 25 s in total, then says which reads are missing and why; it stores the last verdicts under `<hashed sync key>:brief` to report changes, and adds the hashed key to the Redis set `brief:lists`. Daily closes for the adviser are also kept in Redis as `daily:<SYMBOL>:<NY date>` (36 h TTL), and `warm` (GET, no secret, idempotent) pre-loads them for every `brief:lists` stock (max 40) from a weekday Vercel cron at 13:00 UTC, before the open. Twelve Data's per-minute credits are shared with the app's charts, so a brief retries a 429 once at the next minute when its budget allows. `mcp` (POST, Streamable HTTP, JSON answers) is an MCP server for Claude custom connectors (`docs/mcp-agent-guide.md`): tools `get_watchlist`, `get_quote`, `get_advice`, `get_price_history`, `get_brief`, `add_to_watchlist`, `remove_from_watchlist`, implemented in `mcpTools` in `server/api.js` on top of the same cached functions. It needs a Bearer token from the OAuth 2.1 sign-in (`oauth-register` DCR without storage, `oauth-authorize` page where the person types their sync code, `oauth-token` with PKCE S256 and rotating refresh tokens; discovery at `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`, rewritten in `vercel.json`). Only Claude's callback and loopback redirects are allowed. Redis keeps only hashes: `mcp:code:*` (5 min), `mcp:at:*` (1 day), `mcp:rt:*` (90 days), each mapping to the list's hashed key; signed-in lists join `brief:lists` for the warm-up. Writes save the list with a new `updatedAt`, so the site picks them up on its next pull. Claude is the agent, so no AI provider runs on the server. The user chose Siri over Telegram/SMS/WhatsApp (no extra app, free). The adviser is free and rule-based by the user's choice; don't add a paid AI provider without asking. Keep `server/api.js` web-standard so it runs in both the local server and Vercel; add routes there, not in `api/`.

## Market data rules

- Quotes, names and 52-week range: **Finnhub** (`FINNHUB_API_KEY`). Free tier ~60 calls/min; candles/history are NOT free.
- History for charts, sparklines and volume: **Twelve Data** (`TWELVE_DATA_API_KEY`). Free tier 8 calls/min, 800/day, personal use only.
- Every outbound call goes through the cache and the rate limiter in `server/api.js`. Successful `quotes`, `details` and `history` responses also carry `s-maxage` so Vercel's CDN shares them across function instances. Never call a provider from the browser, and never add a call that runs per render or per second.
- With a key missing, that source falls back to deterministic sample data. Keep the app fully usable with no keys (tests rely on it).
- Before adding a new endpoint or provider, estimate calls per minute/day for a 20-symbol watchlist and keep it inside the free tiers.

## Secrets

- Keys live in `.env` locally (copy `.env.example`) and in Vercel project environment variables. Never commit `.env`, print keys, or send them to the client.
- Claude Code is denied read access to `.env*` files (see `.claude/settings.json`) except `.env.example`.

## UI conventions

Match the design in the [mockup](https://claude.ai/artifact/Xr4Y3HH5ShxecnkF8jB4T9): Inter for text, JetBrains Mono for numbers (`.num`), accent `#1d4ed8`, up `#0f7b4a`, down `#b42318`. Use the CSS variables in `src/styles.css`.

- Up/down is never shown by color alone: keep the ▲/▼ and +/− signs.
- Click targets at least 44 px; real `<button>`/`<label>` elements; `aria-label` on icon-only buttons.
- Must work at 390 px wide without sideways page scroll. Under 640 px the table turns into a list (CSS grid on each row, volume hidden).
- Every colour is a CSS variable with a dark value under `:root[data-theme='dark']`; never hard-code a colour in a component.

## Deployment (Vercel)

- `vercel.json` sets framework `vite`, output `dist/`, the `/api` rewrite, a 300 s function limit (the warm-up waits for Twelve Data slots), and the weekday `/api/warm` cron (Hobby: once a day, ±59 min).
- Connecting the GitHub repo in Vercel gives a preview deploy per PR and a production deploy on merge to `main`.
- Set `FINNHUB_API_KEY` and `TWELVE_DATA_API_KEY` in Vercel → Project → Settings → Environment Variables.
- Sync uses Upstash Redis from the Vercel Marketplace (`KV_REST_API_URL`/`KV_REST_API_TOKEN`, or `UPSTASH_REDIS_REST_URL`/`_TOKEN`). Never log or store a sync code in plain text; it is the only secret protecting a list. Optional `SITE_SYNC_CODE` (the owner's sync code): `/api/watchlist` with no `X-Sync-Code` header uses that list, so every browser shows it with no code to enter (anyone with the site address can see and change it; the user chose this convenience).
- Production deploys (`vercel --prod`) need the user's explicit OK; see `.claude/skills/deploy/SKILL.md`.
- Cache and rate limiter are in memory per function instance, so limits are best-effort on Vercel.

## Working agreements

- Small, focused PRs; describe what was tested.
- Add or update unit tests in `server/*.test.js` for server logic changes.
- Don't add dependencies without a clear need; the API server intentionally has none.
