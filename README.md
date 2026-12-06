# stock-viewer

Track equities and the stock market: a personal watchlist of the stocks you choose, with live quotes and price charts from free market data APIs.

Design mockup: [Stock watchlist UI design](https://claude.ai/artifact/Xr4Y3HH5ShxecnkF8jB4T9)

## Features

- Add any US ticker (e.g. `GOOGL`, `BRK.B`) and remove it with ×. Your list is saved in the browser.
- Watchlist table: price, change (▲/▼ and %), today's sparkline, volume.
- Detail panel: big price, 1D / 1W / 1M / 1Y chart, open, previous close, day high/low, 52-week high/low.
- Prices refresh every 60 seconds.
- Runs with **sample data** out of the box; add free API keys to get real data.

## Data sources

| Data | Provider | Free tier |
|---|---|---|
| Quotes, company name, 52-week range | [Finnhub](https://finnhub.io/register) | ~60 calls/min, real-time US quotes |
| Price history (charts, sparklines, volume) | [Twelve Data](https://twelvedata.com/register) | 8 calls/min, 800 calls/day, personal use only |

The keys live only in the server (`server/index.js`); the browser never sees them. The server caches responses and queues Twelve Data calls to stay inside the free limits, so with a long watchlist the sparklines may take a minute or two to fill in.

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

## Project layout

```
server/index.js        API server: /api/quotes, /api/details, /api/history, /api/status
server/lib.js          parsing, caching, rate limiting, sample data
src/App.jsx            page layout and quote polling
src/components/        AddTicker, WatchlistTable, DetailPanel
src/styles.css         design tokens and styles
```
