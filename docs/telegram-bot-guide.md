# Telegram bot and daily brief: setup guide

The bot lets you text a ticker from your phone and get the price plus the Financial adviser's buy / hold / sell read, without opening the app. Every weekday morning it also sends a short brief of your watchlist. Everything here is free: Telegram bots cost nothing, the brief runs from a Vercel cron job (included on the Hobby plan), and it uses the same free Finnhub and Twelve Data keys as the app.

Setup takes about 10 minutes. You only do it once.

## What you'll need

- The Telegram app on your phone (or Telegram Desktop).
- Your Vercel project open in a browser (vercel.com → your project).
- Your app's main web address, the short one under **Domains** on the Vercel project page (for example `stock-viewer-abc.vercel.app`). Don't use a long per-deployment link.

## Step 1: Create the bot in Telegram

1. In Telegram, search for **@BotFather** (it has a blue check mark) and open it.
2. Send `/newbot`.
3. Give it a display name, for example `My Stock Viewer`.
4. Give it a username that ends in `bot`, for example `val_stocks_bot`. It must be unique on Telegram.
5. BotFather replies with a **token** that looks like `123456789:AAH...`. Copy it. Treat it like a password: anyone with it can control the bot.

## Step 2: Make a cron secret

This is a password you make up. It stops strangers from triggering your brief or setup page.

- On your Mac, open Terminal and run `openssl rand -hex 24`, then copy the result.
- Or use any password generator: 30+ letters and numbers, no spaces.

## Step 3: Add two environment variables in Vercel

1. Vercel → your project → **Settings** → **Environment Variables**.
2. Add `TELEGRAM_BOT_TOKEN` with the token from Step 1.
3. Add `CRON_SECRET` with the secret from Step 2.
4. For both, keep **Production** ticked (Preview is optional), then **Save**.
5. Redeploy so the function sees them: **Deployments** → the top one → **⋯** → **Redeploy**.

## Step 4: Connect the bot to your app

In your browser, open this address with your own domain and secret:

```
https://YOUR-APP-DOMAIN/api/telegram-setup?key=YOUR-CRON-SECRET
```

You should see something like `{"ok":true,"webhook":"https://YOUR-APP-DOMAIN/api/telegram",...}`. That tells Telegram to forward your messages to the app, and fills in the bot's command menu.

## Step 5: Make the bot yours only

1. In Telegram, open your bot (search for its username, or use the `t.me/...` link BotFather gave you) and press **Start**.
2. The bot replies: "Your chat id is 123456789". Copy the number.
3. In Vercel, add `TELEGRAM_CHAT_ID` with that number, and redeploy again (as in Step 3).

From now on the bot answers only you and ignores everyone else.

## Step 6: Try it

- Send `AAPL`, `nvda`, or `how's tsla doing?`. You get the price, the change (▲/▼), and the adviser's read with its reasons.
- Send `$aapl $msft $nvda` for up to 5 stocks at once (shorter answers).
- Send `/link` followed by your sync code, for example `/link ABCD-EFGH-JKLM-NPQR`, so the brief uses the same watchlist as the app. The code is in the app's **Sync** panel. The bot deletes your message right away so the code doesn't stay in the chat.
- Send `/brief` to get the brief now. The first one can take up to 3 minutes for a long list, because Twelve Data's free plan allows 8 calls a minute.

## The daily brief

It arrives every weekday (Monday to Friday) between **10:00 and 11:00 AM New York time** in winter, and between 11:00 AM and noon in summer. Vercel's free plan picks a minute within that hour. On market holidays it's skipped, because no stock traded.

It shows:

- **Big movers**: stocks up or down 2% or more today.
- **Adviser changes**: stocks whose buy / hold / sell read changed since the last brief.
- **All stocks**: price, change and the adviser's read for each one.

You can see the job in Vercel → your project → **Settings** → **Cron Jobs**, and press **Run** to send a brief right away (on a holiday it sends nothing).

## Bot commands

| Command | What it does |
| --- | --- |
| `AAPL` (any ticker) | Price and adviser read |
| `/brief` | The watchlist brief now |
| `/link CODE` | Use your app watchlist for the brief |
| `/list` | Show which stocks the brief covers |
| `/unlink` | Go back to the default list |
| `/help` | Show the commands |

Until you `/link`, the brief covers the app's default list (AAPL, MSFT, NVDA, TSLA, AMZN). You can also set a fixed list with a `BRIEF_SYMBOLS` environment variable, such as `AAPL,MSFT,SPY`.

## What it costs in API calls

| Action | Finnhub (60/min free) | Twelve Data (800/day free) |
| --- | --- | --- |
| One ticker in chat | 1 to 3 calls | 1 credit (then cached 6 h) |
| Daily brief, 20 stocks | about 60 calls over 2 to 3 min | up to 20 credits |

A brief plus a few dozen questions a day stays well inside both free plans. The adviser covers the first 20 stocks of a longer list; the rest show price only.

## If something doesn't work

- **The bot doesn't reply at all.** Open the setup address from Step 4 again and check it says `"ok":true`. Make sure you used the main domain, not a per-deployment link.
- **The setup page says "Wrong key".** The `key=` part must match `CRON_SECRET` exactly, and you must redeploy after adding it.
- **The bot replies with your chat id every time.** `TELEGRAM_CHAT_ID` isn't set yet, or you didn't redeploy after adding it.
- **"Adviser: not available right now".** Twelve Data's 8-a-minute limit was hit. Wait a minute and ask again.
- **`/link` says sync is not set up.** The app's Upstash Redis variables are missing; see the sync section of the system overview.
- **Logs:** Vercel → your project → **Logs** shows each bot request and any error.

Signals are rule-based and are not financial advice.
