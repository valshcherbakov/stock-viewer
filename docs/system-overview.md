# Stock Viewer: System Overview

Last updated Dec 6, 2026 · Exported from the [online version](https://claude.ai/artifact/VwfXHJGUdAi2zSvSTwsWwk)

## What it is

Stock Viewer is a personal web app that shows a watchlist of stocks Val picks, with live prices from Finnhub and charts from Twelve Data, both on free plans. It runs on Vercel: the page is a React app, and one small server function holds the API keys so they never reach the browser.

- **Code:** [valshcherbakov/stock-viewer](https://github.com/valshcherbakov/stock-viewer) (features added in PRs 1 to 5)
- **Design mockup:** [Stock watchlist UI design](https://claude.ai/artifact/Xr4Y3HH5ShxecnkF8jB4T9)
- **Cost:** $0 (Vercel Hobby, Finnhub free, Twelve Data Basic, Upstash Redis free). The free data plans are for personal, non-commercial use.

## Architecture

```mermaid
flowchart LR
  subgraph Devices["Your devices"]
    B["Browser: phone or computer<br/>React page"]
  end
  subgraph Vercel
    P["Static page<br/>(dist/)"]
    F["API function<br/>api/index.js<br/>holds the API keys"]
  end
  FH["Finnhub<br/>prices, names, 52-week range"]
  TD["Twelve Data<br/>charts, sparklines, daily history"]
  R["Upstash Redis<br/>synced watchlist"]
  GH["GitHub<br/>code, CI"]

  B -- "loads page" --> P
  B -- "/api/..." --> F
  F --> FH
  F --> TD
  F -- "sync code (hashed)" --> R
  GH -- "merge to main deploys" --> Vercel
```

The browser loads the page and calls only `/api` on the same site. The API function is the one place that holds the Finnhub and Twelve Data keys and calls those services. It also stores the synced watchlist in Upstash Redis. Code changes go from GitHub through CI to a Vercel preview, and to production on merge.

## How data flows

The browser only ever calls its own `/api` routes. The server function answers from its cache when it can, and calls Finnhub or Twelve Data only when the cached answer has expired.

When the page opens:

1. The watchlist and the selected stock load from the browser's local storage (default: AAPL, MSFT, NVDA, TSLA, AMZN).
2. `/api/status` checks both connections and sets the green or red pills.
3. `/api/quotes` fetches every symbol's price in one request (Finnhub).
4. Each table row asks `/api/history?range=1D` for its sparkline and today's volume (Twelve Data).
5. The detail panel asks `/api/details` for the 52-week range (Finnhub) and `/api/history` for the selected chart range (Twelve Data).

After that, each part refreshes on its own timer:

| What | Browser asks every | Server cache keeps it | Provider |
| --- | --- | --- | --- |
| Prices in the table | 60 s | 30 s | Finnhub |
| Connection pills | 5 min | 5 min (Finnhub), 10 min (Twelve Data) | Both |
| Sparklines and volume | 15 min | 5 min | Twelve Data |
| Detail chart, 1D | when opened | 5 min | Twelve Data |
| Detail chart, 1W / 1M / 1Y | when opened | 1 h / 6 h / 12 h | Twelve Data |
| Company name, 52-week range | when opened | 12 to 24 h | Finnhub |

If a request fails (for example, a rate limit), the browser keeps showing the last good data and tries again after 30 s.

## Components

The app has three layers: the page (React), the API handler shared by every environment, and two thin entry points that run that handler locally or on Vercel.

**API routes**

| Route | Returns | Source |
| --- | --- | --- |
| `/api/status` | Which sources are set up, plus a live check per provider for the pills | Finnhub quote, Twelve Data `/api_usage` |
| `/api/quotes?symbols=AAPL,MSFT` | Price, change, open, high, low, previous close, company name | Finnhub |
| `/api/details?symbol=AAPL` | Company name, 52-week high and low | Finnhub |
| `/api/history?symbol=AAPL&range=1D` | Price points for 1D, 1W, 1M or 1Y, plus today's volume | Twelve Data |
| `/api/advice?symbol=AAPL` | Financial adviser read: Leaning buy / Hold / Leaning sell, reasons, when to enter | Twelve Data daily closes + Finnhub, then fixed rules in `server/lib.js` |
| `/api/watchlist` | Saved watchlist for a sync code (GET / PUT) | Upstash Redis |
| `/api/telegram` | Telegram bot webhook: a ticker in, price and adviser read out (only answers your chat) | Finnhub, Twelve Data, Telegram |
| `/api/brief` | Weekday watchlist brief sent to Telegram, called by a Vercel cron job | Finnhub, Twelve Data, Telegram, Upstash Redis |
| `/api/telegram-setup?key=…` | One-time: connects the bot to the app | Telegram |

**Files**

| File | Role |
| --- | --- |
| `src/App.jsx` | Page layout, polls prices every 60 s |
| `src/components/ConnectionPills.jsx` | Green/red Finnhub and Twelve Data pills |
| `src/components/AddTicker.jsx` | Ticker box, checks format and duplicates |
| `src/components/WatchlistTable.jsx` | Table rows, sparklines, remove buttons |
| `src/components/DetailPanel.jsx` | Big price, range buttons, chart, stats |
| `src/useWatchlist.js` | Saves the list in the browser and the URL, syncs it when a sync code is set |
| `src/components/SyncPanel.jsx` | Create or enter a sync code |
| `src/components/AdviserPanel.jsx` | Financial adviser button and result |
| `src/useTheme.js` | Light / dark mode |
| `src/useFetch.js` | Fetch, refresh on a timer, retry on error |
| `server/api.js` | All `/api` routes, caching, provider calls, connection checks |
| `server/lib.js` | Parsing, cache, rate limiter, sample data |
| `server/bot.js` | Telegram bot and brief: reading tickers from a message, formatting replies |
| `api/index.js` | Vercel entry point |
| `server/index.js` | Local server for `npm run dev` and `npm start` |
| `vercel.json` | Build settings and the `/api` rewrite |

With no API keys set, every route returns realistic sample data, so the app always works.

## Financial adviser

The adviser uses no AI. Finnhub and Twelve Data supply real prices, and fixed rules in the app's code turn them into a verdict:

| Signal | Score |
| --- | --- |
| Price above / below its 50-day average | +1 / −1 |
| 50-day average above / below the 200-day | +1 / −1 |
| RSI below 30 (oversold) / above 70 (overbought) | +1 / −1 |

A total of +2 or more shows **Leaning buy**, −2 or less **Leaning sell**, anything else **Hold / wait**. The "When to enter" tip uses the 50-day average and recent 20-day support. It reads only the price chart, not news or earnings, and is not financial advice. Cost: 1 Twelve Data call per stock per 6 hours, only when the button is pressed.

## Telegram bot and daily brief

Text a ticker to your own Telegram bot and it replies with the price and the adviser's read. Every weekday, about an hour after the market opens, it sends a brief of your watchlist: big movers (2% or more), adviser changes since the last brief, and every stock's price. It answers only your chat. Setup: [Telegram bot guide](telegram-bot-guide.md).

## Sync across devices

Tap **Sync → Create sync code** on one device and **Sync → Already have a code?** on the others. The list is stored in a free Upstash Redis database under a hash of the code (the code itself is never stored). Set up with `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in Vercel.

## Market data and the free-tier budget

Finnhub's limit is comfortable, but Twelve Data's 800 calls a day is the real constraint: with one tab open, a 20-stock watchlist uses it up in about 9 hours, mostly on sparklines.

| Provider | Used for | Free limit | Server's own cap |
| --- | --- | --- | --- |
| [Finnhub](https://finnhub.io/pricing) | Prices, company names, 52-week range | About 60 calls/min, real-time US quotes | 55 calls/min |
| [Twelve Data](https://twelvedata.com/pricing) | Sparklines, charts, volume, connection check | 8 calls/min, 800/day, personal use only | 8/min, 790/day |

**Estimated Twelve Data use with one tab open all day** (sparklines refresh every 15 min, plus up to 6 connection checks an hour; opening detail charts adds a few more):

| Stocks on the watchlist | Calls per hour | 800 daily calls last about |
| --- | --- | --- |
| 5 | 26 | about 30 hours |
| 10 | 46 | 17 hours |
| 20 | 86 | 9 hours |

Finnhub uses about one call per stock per minute (20 a minute for 20 stocks), well under its limit.

**How the server stays inside the limits**

- Every provider call goes through a cache, so repeated requests within the cache time cost nothing.
- A rate limiter queues calls to stay under each per-minute limit. It returns "rate limit reached" rather than waiting longer than 20 s, and the page retries after 30 s.
- Twelve Data stops at 790 calls a day. After that, charts show "Daily API limit reached" until midnight UTC (7 PM New York time).
- On Vercel the cache lives in each running copy of the function. Several copies, or several open tabs, can each spend calls, so the limits are best-effort.

Successful answers are also cached by Vercel's CDN, so reloads and other open tabs reuse them. Slowing sparklines to every 30 minutes, or pausing them outside market hours, would stretch a 20-stock list further.

## Deployment pipeline

Every change reaches the live site through a pull request, and merging to `main` is the only step that changes production.

1. A change is pushed to a branch and opened as a pull request on GitHub.
2. GitHub Actions CI (`.github/workflows/ci.yml`) runs the unit tests and the production build on Node 22.
3. Vercel builds a **preview** deployment and posts its link on the pull request.
4. Val reviews the preview and merges the pull request into `main`.
5. Vercel builds and publishes **production** within a couple of minutes.

**Vercel settings** (from `vercel.json`): Vite framework, `npm ci` install, `npm run build`, output folder `dist/`, every `/api/<route>` rewritten to the single function `api/index.js`, 300 s maximum run time (the daily brief may wait for Twelve Data's 8-a-minute limit), and a weekday cron job at 15:00 UTC that calls `/api/brief`.

**Environment variables** (Vercel, then Settings, then Environment Variables):

| Name | Value from | Environments |
| --- | --- | --- |
| `FINNHUB_API_KEY` | [Finnhub dashboard](https://finnhub.io/dashboard) | Production, Preview, Development |
| `TWELVE_DATA_API_KEY` | [Twelve Data API keys](https://twelvedata.com/account/api-keys) | Production, Preview, Development |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | [Upstash console](https://console.upstash.com) → your database → REST API | Production, Preview, Development |
| `TELEGRAM_BOT_TOKEN` | @BotFather in Telegram | Production |
| `TELEGRAM_CHAT_ID` | Your bot tells you on /start | Production |
| `CRON_SECRET` | A long random password you make up | Production |

A change to a variable only takes effect after the next deployment, either a merge or a Redeploy. Locally, the same names go in a `.env` file (copied from `.env.example`), which git ignores.

## Claude Code setup

The repo carries its own instructions for Claude Code, so any future Claude session follows the same rules on data limits, design and deployment.

| File | What it does |
| --- | --- |
| `CLAUDE.md` | Commands, architecture, market-data budget rules, UI conventions, deployment notes |
| `.claude/settings.json` | Lets Claude run tests, builds and git commands. Asks before `git push` and production deploys. Blocks reading `.env` files. Installs packages when a session starts. |
| `.claude/skills/check` | `/check`: runs the tests and the build and reports failures |
| `.claude/skills/deploy` | `/deploy`: Vercel preview deploy; production only when asked |
| `.claude/agents/api-budget-reviewer.md` | Reviewer that checks changes stay inside the free API limits |
| `.claude/agents/ui-reviewer.md` | Reviewer that checks design and accessibility rules |
| `.github/workflows/claude.yml` | `@claude` in a GitHub issue or PR comment starts Claude on the request |

The `@claude` workflow is off until the [Claude GitHub App](https://github.com/apps/claude) is installed on the repo and an `ANTHROPIC_API_KEY` secret is added in GitHub (Settings, then Secrets and variables, then Actions). API usage is billed per request.

## Operating it

The two pills under the page title are the first thing to check: green means the key works, red means the app is on sample data or the provider rejected the key.

| What you see | What it means | What to do |
| --- | --- | --- |
| Green "Connected" | Key works | Nothing |
| Red "Not connected" | No key reached this deployment, so sample data is shown | Add the key in Vercel for this environment (Production or Preview), then Redeploy |
| Red "Error" | Key is set but was rejected | Hover the pill for the reason; check the key value in Vercel, then Redeploy |
| Chart says "Rate limit reached" | More than 8 Twelve Data calls in a minute | Wait; the page retries after 30 s |
| Chart says "Daily API limit reached" | 790 Twelve Data calls used today | Wait until 7 PM New York time, or trim the watchlist |

A quick health check without opening the page: add `/api/status` to the site's address. It shows `"quotes":"finnhub","history":"twelvedata"` when both keys are set.

**Links**

- Repository: [github.com/valshcherbakov/stock-viewer](https://github.com/valshcherbakov/stock-viewer)
- Vercel dashboard: [vercel.com/dashboard](https://vercel.com/dashboard)
- Finnhub: [dashboard](https://finnhub.io/dashboard), [pricing](https://finnhub.io/pricing)
- Twelve Data: [API keys](https://twelvedata.com/account/api-keys), [pricing](https://twelvedata.com/pricing), [`/api_usage` docs](https://twelvedata.com/docs/llms/advanced/api-usage.md)
- Vercel functions: [Node.js runtime docs](https://vercel.com/docs/functions/runtimes/node-js)
