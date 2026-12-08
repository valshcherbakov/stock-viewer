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
server/bot.js         pure helpers for the Telegram bot and daily brief: ticker parsing, reply and brief formatting
server/index.js       local Node server (dev + `npm start`); not used on Vercel
src/App.jsx           page layout, quote polling (60 s)
src/components/       AddTicker, WatchlistTable (rows fetch their 1D sparkline), DetailPanel
src/useFetch.js       fetch + interval refresh + retry after errors
src/useWatchlist.js   watchlist and selection, saved in localStorage and the ?list= URL param, synced via /api/watchlist when a sync code is set (newest updatedAt wins). On launch the device's saved list wins over ?list= and defaults (src/watchlistState.js)
src/components/SyncPanel.jsx  create / enter / turn off a sync code
src/components/AdviserPanel.jsx  "Financial adviser" button: rule-based buy / hold / sell read from /api/advice
src/useTheme.js       light/dark theme (data-theme on <html>), saved in localStorage
src/styles.css        design tokens (CSS variables) and all styles
```

API routes: `watchlist` (GET/PUT with an `X-Sync-Code` header; stores the list in Upstash Redis under a SHA-256 of the code; 501 when no Redis env vars), `status` (also runs cached live connection checks for the header pills; the Twelve Data check costs 1 credit per 10 min), `quotes?symbols=A,B`, `details?symbol=A`, `history?symbol=A&range=1D|1W|1M|1Y`, `advice?symbol=A` (rule-based signals from `computeSignals` in `server/lib.js`: 50/200-day averages, 14-day RSI, 52-week position; 1 Twelve Data call per symbol per 6 h, CDN 30 min). `telegram` (POST, Telegram webhook; checks a secret derived from the bot token and answers only `TELEGRAM_CHAT_ID`), `brief` (GET from the weekday Vercel cron in `vercel.json`, needs `Authorization: Bearer $CRON_SECRET`; skips market holidays; `?force=1` sends anyway), `telegram-setup?key=$CRON_SECRET` (registers the webhook and command menu). Bot state lives in Redis under `bot:*` (linked watchlist is stored as the hashed sync key, never the code). The brief reads the adviser one stock at a time (max 20) and may wait for Twelve Data slots, which is why the function's max duration is 300 s. Setup guide: `docs/telegram-bot-guide.md`. The adviser is free and rule-based by the user's choice; don't add a paid AI provider without asking. Keep `server/api.js` web-standard so it runs in both the local server and Vercel; add routes there, not in `api/`.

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

- `vercel.json` sets framework `vite`, output `dist/`, the `/api` rewrite, and a 30 s function limit.
- Connecting the GitHub repo in Vercel gives a preview deploy per PR and a production deploy on merge to `main`.
- Set `FINNHUB_API_KEY` and `TWELVE_DATA_API_KEY` in Vercel → Project → Settings → Environment Variables.
- Telegram bot: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `CRON_SECRET` (optional `BRIEF_SYMBOLS`). Never print the bot token; it sits in Telegram API URLs, so don't log fetch URLs.
- Cron: Hobby allows once-a-day jobs with ±59 min precision; `0 15 * * 1-5` UTC lands 10–11 AM New York in winter, 11–12 in summer.
- Sync uses Upstash Redis from the Vercel Marketplace (`KV_REST_API_URL`/`KV_REST_API_TOKEN`, or `UPSTASH_REDIS_REST_URL`/`_TOKEN`). Never log or store a sync code in plain text; it is the only secret protecting a list.
- Production deploys (`vercel --prod`) need the user's explicit OK; see `.claude/skills/deploy/SKILL.md`.
- Cache and rate limiter are in memory per function instance, so limits are best-effort on Vercel.

## Working agreements

- Small, focused PRs; describe what was tested.
- Add or update unit tests in `server/*.test.js` for server logic changes.
- Don't add dependencies without a clear need; the API server intentionally has none.
