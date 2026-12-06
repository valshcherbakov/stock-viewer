# Stock watchlist: design and data sources

_Last updated: 6 December 2026_

## Goal

A personal web app that shows the stocks I choose (a watchlist), using free market data.

## Current state

- Repo: [valshcherbakov/stock-viewer](https://github.com/valshcherbakov/stock-viewer). Built and live on Vercel (see [system-overview.md](system-overview.md)). This file is the original design brief.
- Clickable mockup (sample data): [Stock watchlist UI design](https://claude.ai/artifact/Xr4Y3HH5ShxecnkF8jB4T9). Press Play to try it.

## UI design

One dashboard page, works on desktop and phone (panels stack on narrow screens).

### Header
- Title "My watchlist" and a status line: data sources and refresh interval (every 60 s).
- **Add a stock** field (ticker, e.g. `GOOGL`) with an **Add** button.
  - Rejects invalid input ("Enter a ticker symbol like GOOGL.") and duplicates ("GOOGL is already on your watchlist.").

### Watchlist table (left, main area)
| Column | Content |
|---|---|
| Symbol | Ticker in bold, company name below. Click to open in the detail panel. |
| Price | Last price |
| Change | ▲/▼ plus absolute change, % change below. Green when up, red when down (arrow and sign mean it isn't color alone). |
| Today | Small sparkline of today's price movement |
| Volume | Shares traded today |
| × | Remove from watchlist |

- Selected row is highlighted.
- Empty state: "Your watchlist is empty. Add a ticker above to start."
- Table scrolls sideways on small screens.

### Detail panel (right)
- Company name, ticker, big price, change and % change.
- Range switcher: **1D / 1W / 1M / 1Y**.
- Line chart with shaded area for the chosen range.
- Stats: Open, Prev close, Day high, Day low, 52-week high, 52-week low.

### Visual style
- Font: Inter (text), JetBrains Mono (numbers, tabular).
- Background #F4F5F7, cards white with #E5E7EB border, 12 px corners.
- Accent blue #1D4ED8. Up green #0F7B4A, down red #B42318.
- Buttons and click targets at least 44 px.

## Market data sources (researched December 2026)

| Provider | Free tier | Real-time US quotes | History / charts | Notes |
|---|---|---|---|---|
| **Finnhub** | ~60 calls/min | Yes | No (candles are paid) | Free key; personal/non-commercial |
| **Twelve Data** | 8 calls/min, 800/day | Yes (US stocks & ETFs) | Yes | Free "Basic" plan is personal use only, not commercial |
| Alpha Vantage | 25 calls/day | No (real-time & 15-min delayed are premium) | Yes (daily) | Too limited for a live watchlist |
| Massive (formerly Polygon.io) | 5 calls/min | No (end-of-day only) | 2 years | Fine for daily closes only |

### Recommendation
- **Finnhub** for live quotes: refreshing a 10–20 stock watchlist every minute fits in 60 calls/min.
- **Twelve Data** for chart history (1W/1M/1Y), cached so the 800/day limit isn't hit.
- Keep API keys on a small backend/proxy, not in browser code.
- Both free tiers are for personal use; check terms again before making the app public or commercial.

### Sources
- Finnhub pricing: https://finnhub.io/pricing
- Finnhub free plan has no candles (staff reply): https://github.com/finnhubio/Finnhub-API/issues/546
- Finnhub limits summary: https://apicostcalc.com/finnhub.html
- Twelve Data pricing: https://twelvedata.com/pricing
- Alpha Vantage free key: https://www.alphavantage.co/support/api-key
- Massive vs Finnhub: https://massive.com/compare/massive-vs-finnhub

## Proposed next step (not started)

Build the app in the repo: React + Vite front end, a small backend that holds the API keys and calls Finnhub/Twelve Data, watchlist saved locally. Waiting for Val's go-ahead before any code changes.
