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
server/index.js       local Node server (dev + `npm start`); not used on Vercel
src/App.jsx           page layout, quote polling (60 s)
src/components/       AddTicker, WatchlistTable (rows fetch their 1D sparkline), DetailPanel
src/useFetch.js       fetch + interval refresh + retry after errors
src/useWatchlist.js   watchlist and selection, saved in localStorage and the ?list= URL param
src/useTheme.js       light/dark theme (data-theme on <html>), saved in localStorage
src/styles.css        design tokens (CSS variables) and all styles
```

API routes: `status` (also runs cached live connection checks for the header pills; the Twelve Data check costs 1 credit per 10 min), `quotes?symbols=A,B`, `details?symbol=A`, `history?symbol=A&range=1D|1W|1M|1Y`. Keep `server/api.js` web-standard so it runs in both the local server and Vercel; add routes there, not in `api/`.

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
- Production deploys (`vercel --prod`) need the user's explicit OK; see `.claude/skills/deploy/SKILL.md`.
- Cache and rate limiter are in memory per function instance, so limits are best-effort on Vercel.

## Working agreements

- Small, focused PRs; describe what was tested.
- Add or update unit tests in `server/*.test.js` for server logic changes.
- Don't add dependencies without a clear need; the API server intentionally has none.
