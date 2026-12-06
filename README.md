# stock-viewer

Track equities and the stock market: a personal watchlist of the stocks you choose, with live quotes and price charts from free market data APIs.

Design mockup: [Stock watchlist UI design](https://claude.ai/artifact/Xr4Y3HH5ShxecnkF8jB4T9)

More documentation: [docs/](docs/README.md) (system overview with diagram, Vercel setup guide, design brief).

## Features

- Add any US ticker (e.g. `GOOGL`, `BRK.B`) and remove it with ×. Your list is saved in the browser.
- Watchlist table: price, change (▲/▼ and %), today's sparkline, volume.
- Detail panel: big price, 1D / 1W / 1M / 1Y chart, open, previous close, day high/low, 52-week high/low.
- **Financial adviser** button in the detail panel: a free, rule-based read (Leaning buy / Hold / Leaning sell) from the 50- and 200-day averages, 14-day RSI and 52-week range, with a note on when to enter. It is an automatic reading of chart signals, not financial advice.
- Prices refresh every 60 seconds.
- Runs with **sample data** out of the box; add free API keys to get real data.

## Data sources

| Data | Provider | Free tier |
|---|---|---|
| Quotes, company name, 52-week range | [Finnhub](https://finnhub.io/register) | ~60 calls/min, real-time US quotes |
| Price history (charts, sparklines, volume) | [Twelve Data](https://twelvedata.com/register) | 8 calls/min, 800 calls/day, personal use only |

The keys live only in the server (`server/api.js`); the browser never sees them. The server caches responses and queues Twelve Data calls to stay inside the free limits, so with a long watchlist the sparklines may take a minute or two to fill in.

Both free tiers are for personal, non-commercial use. Check each provider's terms before publishing the app.

## Run it

Needs Node.js 20.19 or newer.

```bash
npm install
cp .env.example .env    # then paste your API keys into .env (optional)
npm run dev             # app on http://localhost:5173, API on :8787
```

Production-style:

```bash
npm run build
npm start               # serves the app and API on http://localhost:8787
```

Tests: `npm test`

## Deploy to Vercel

1. In [Vercel](https://vercel.com/new), import this GitHub repo. The settings come from `vercel.json` (Vite build, `dist/` output, API function in `api/`), so leave the defaults.
2. In the project's **Settings → Environment Variables**, add `FINNHUB_API_KEY` and `TWELVE_DATA_API_KEY` (Production and Preview).
3. Deploy. After that, every pull request gets a preview URL and every merge to `main` deploys production.

Manual deploys from your machine: `npx vercel link` once, then `npx vercel deploy` (preview) or `npx vercel deploy --prod`.

On Vercel the API runs as one serverless function (`api/index.js`) using the same handler as the local server. Its cache and rate limiter are per function instance, so the free-tier limits are best-effort there.

## Sync your list across devices

The **Sync** button (cloud icon) keeps the same watchlist on your phone and computer.

One-time setup in Vercel:
1. Open the project → **Storage** → **Create Database** (or **Browse Marketplace**) → choose **Upstash** → **Redis**, free plan.
2. Connect it to the stock-viewer project for all environments. Vercel adds `KV_REST_API_URL` and `KV_REST_API_TOKEN`.
3. Redeploy.

Then in the app: on your first device tap **Sync → Create sync code**; on each other device tap **Sync → Already have a code?** and enter it. The server stores only a hash of the code, and each list uses a few hundred Redis commands a day out of the free plan's 500K a month.

## Claude Code

This repo is set up for [Claude Code](https://code.claude.com):

- `CLAUDE.md`: commands, architecture, data-budget and UI rules Claude follows.
- `.claude/settings.json`: pre-approved commands (tests, build, git), asks before `git push` and production deploys, and blocks reading `.env` files.
- `.claude/skills/`: `/check` (tests + build) and `/deploy` (Vercel preview, production only on request).
- `.claude/agents/`: `api-budget-reviewer` (keeps API usage inside the free tiers) and `ui-reviewer` (design and accessibility).
- `.github/workflows/claude.yml`: mention `@claude` in an issue or PR comment to get help. To turn it on, install the [Claude GitHub App](https://github.com/apps/claude) and add an `ANTHROPIC_API_KEY` repository secret (or run `/install-github-app` in Claude Code).
- `.github/workflows/ci.yml`: runs tests and the build on every PR.

## Project layout

```
api/index.js           Vercel Function entry point
server/api.js          API handler: /api/quotes, /api/details, /api/history, /api/status
server/index.js        local server (dev and `npm start`)
server/lib.js          parsing, caching, rate limiting, sample data
src/App.jsx            page layout and quote polling
src/components/        AddTicker, WatchlistTable, DetailPanel
src/styles.css         design tokens and styles
```
