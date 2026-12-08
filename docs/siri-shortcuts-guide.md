# Ask Siri for stock advice and your daily brief

This guide sets up three things on your iPhone, using only the built-in **Shortcuts** app. Nothing to install, nothing to pay.

1. **"Hey Siri, give me stock advice and daily brief"**: Siri reads your watchlist brief aloud (big movers, which stocks lean buy or sell, and any change in the adviser's call).
2. **"Hey Siri, check a stock"**: Siri asks "Which stock?", you say a name like "Apple" or spell "A A P L", and it reads the price and the adviser's advice.
3. **A weekday notification** about 30 minutes after the market opens, with the full brief.

It takes about 10 minutes. The same shortcuts also work on a Mac, iPad and Apple Watch once they sync through iCloud.

## Before you start

You need two things from the Stock Viewer app:

- **Your app address**: the short one you normally use, for example `https://stock-viewer-abc.vercel.app`. Not a long per-deployment link.
- **Your sync code**: open the app, tap **Sync**, and copy the code shown there. It is what lets Siri read *your* watchlist, so keep it private, like a password.

In the steps below, replace `YOUR-APP` with your app address.

## 1. "Give me stock advice and daily brief"

1. Open **Shortcuts** and tap **+** (top right) to make a new shortcut.
2. Tap the name at the top, choose **Rename**, and type: `Give me stock advice and daily brief`. This name is what you say to Siri.
3. Tap **Add Action**, search for **Get Contents of URL**, and tap it.
4. Tap the blue **URL** and type: `YOUR-APP/api/brief`
5. Tap the small arrow (**>**) on the action to show more options. Under **Headers**, tap **Add new header**:
   - **Key**: `X-Sync-Code`
   - **Text**: your sync code
6. Tap the search bar at the bottom, search for **Speak Text**, and add it. It already says *Speak Contents of URL*, which is right.
7. Tap **Done**.

Try it: say **"Hey Siri, give me stock advice and daily brief"**. You'll hear something like:

> Here is your stock brief for Monday, December 8. Big movers: NVIDIA is up 4.2% at $120.00. Leaning buy: Microsoft and Apple. Leaning sell: Tesla. 2 stocks are on hold. These are rule-based signals, not financial advice.

The first brief of the day can take up to 30 seconds while the adviser loads your stocks (the free chart data allows 8 lookups a minute). If it says some stocks are "still loading", ask again a minute later.

## 2. "Check a stock"

1. In Shortcuts, tap **+** and rename the new shortcut to `Check a stock`.
2. Add the action **Ask for Input**. Tap **Prompt** and type `Which stock?`. Leave the type as **Text**.
3. Add the action **URL Encode**. It should say *URL Encode Provided Input*. (This makes a name with spaces, like "Bank of America", safe to send.)
4. Add the action **URL**. Type `YOUR-APP/api/ask?q=`, then, right after the `=`, tap **URL Encoded Text** in the suggestions bar above the keyboard to insert it.
5. Add **Get Contents of URL**. It should say *Get contents of URL*; no headers needed here.
6. Add **Speak Text** (*Speak Contents of URL*).
7. Tap **Done**.

Try it: **"Hey Siri, check a stock"**, then answer **"Apple"**. You'll hear:

> Apple, A A P L, is at $187.23, up 0.8% today. The adviser says leaning buy. The trend is up and not stretched. Buying in parts is reasonable here; recent support is near $180.10. This is a rule-based signal, not financial advice.

Tips:
- Company names work for most stocks ("Tesla", "Microsoft", "Ford"). For a small or unusual company, spell the ticker: "T S L A".
- Want the reasons too? Make the URL `YOUR-APP/api/ask?detail=1&q=` instead. Siri then also reads the moving averages, RSI and 52-week range behind the advice.

## 3. Weekday notification after the market opens

The US market opens at 9:30 AM New York time. A brief at 10:00 AM New York time has real moves to report.

1. In Shortcuts, tap the **Automation** tab at the bottom, then **+** (or **New Automation**).
2. Choose **Time of Day**.
3. Set the time to 10:00 AM New York time in your own time zone (10:00 AM Eastern, 9:00 AM Central, 8:00 AM Mountain, 7:00 AM Pacific).
4. Under **Repeat**, choose **Weekly** and select **Monday to Friday** only.
5. Choose **Run Immediately** and turn off **Notify When Run**, so it runs without asking you. Tap **Next**.
6. Tap **New Blank Automation**, then add **Get Contents of URL**:
   - URL: `YOUR-APP/api/brief?style=text`
   - Show more (**>**) → **Headers** → add `X-Sync-Code` with your sync code, as in part 1.
7. Add **Show Notification**. Tap its text and replace it with **Contents of URL** from the suggestions bar.
8. Tap **Done**.

Each weekday morning a notification appears with the full brief: big movers with ▲/▼ and +/− signs, adviser changes, and every stock's price and call. On market holidays it says the market is closed and shows the last prices.

## What each request costs

| You ask for | Finnhub (free: 60 a minute) | Twelve Data (free: 800 a day) |
| --- | --- | --- |
| One stock | 1 to 4 lookups | 1 credit, then cached for 6 hours |
| Brief of a 20-stock list | about 20 to 60 lookups | up to 20 credits, cached for 6 hours |

Even several briefs and a dozen stock checks a day stay well inside both free plans.

## If something goes wrong

- **Siri says it can't find the shortcut.** Say the name exactly as you typed it, or rename the shortcut to something shorter like `Stock brief`.
- **"That sync code doesn't look right."** Copy the code again from the app's Sync panel, and check there are no extra spaces in the header.
- **"I couldn't find a watchlist for that sync code."** The code works in the app but has no list yet: open the app, add a stock, and try again.
- **Without a sync code**, the brief covers the app's default list (AAPL, MSFT, NVDA, TSLA, AMZN).
- **Siri reads an error page.** Check `YOUR-APP` is your main app address and starts with `https://`.

These are rule-based signals from price history, not financial advice.
