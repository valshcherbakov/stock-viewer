# Ask Siri for stock advice and your daily brief

This guide sets up three things on your iPhone, using only the built-in **Shortcuts** app. Nothing to install, nothing to pay.

1. **"Hey Siri, give me stock advice and daily brief"**: Siri reads your watchlist brief aloud (big movers, which stocks lean buy or sell, and any change in the adviser's call).
2. **"Hey Siri, my stock advisor"**: Siri asks "Which stock?", you say a name like "Apple" or spell "A A P L", and it reads the price and the adviser's advice.
3. **A weekday notification** about 30 minutes after the market opens, with the full brief.

It takes about 10 minutes, and most of it is copy and paste. The same shortcuts also work on a Mac, iPad and Apple Watch once they sync through iCloud.

## Before you start

You need two things from the Stock Viewer app:

- **Your app address**: the short one you normally use, for example `https://stock-viewer-abc.vercel.app`. Not a long per-deployment link.
- **Your sync code**: open the app, tap **Sync**, and copy the code shown there. It is what lets Siri read *your* watchlist, so keep it private, like a password.

In the steps below, replace `YOUR-APP` with your app address.

## Set Siri to listen and talk

If a shortcut works when you tap it but, through "Hey Siri", shows a keyboard and answers in text without speaking, two Siri settings are the cause. Change them once:

1. Open **Settings** → **Apple Intelligence & Siri** (on some iPhones just **Siri**).
2. Tap **Talk & Type to Siri** (or **Type to Siri** under **Accessibility** → **Siri**) and turn typing off, or choose **Talk** only. With typing on, Siri asks for typed text instead of listening.
3. Go back, tap **Siri Responses**, and choose **Prefer Spoken Responses**. Otherwise Siri stays silent when your phone's ring switch is on silent, and shows the answer as text.

## How the Shortcuts app works now

On newer iPhones (iOS 27 with Apple Intelligence), tapping **+** in Shortcuts doesn't show an **Add Action** button any more. It asks you to **describe your shortcut** in plain words, and builds it for you. That's the easiest way, so each shortcut below starts with a description you can copy and paste. You only change two things in it: your app address and your sync code.

After it builds the shortcut, always open it to check it (step "Check it" below), because the AI sometimes misses a detail such as the header.

If your phone shows **Add Action** instead (older iPhones, or Apple Intelligence turned off), use the "By hand" steps under each shortcut.

## 1. "Give me stock advice and daily brief"

**Describe it (easiest)**

1. Open **Shortcuts**, make sure you're on the **Shortcuts** tab, and tap **+** (top right).
2. Copy this, replace `YOUR-APP` and `YOUR-SYNC-CODE`, paste it into the description box, and send it:

   ```
   Get the contents of the URL YOUR-APP/api/brief using GET, with a request header named X-Sync-Code set to YOUR-SYNC-CODE. Then speak the result out loud. Name the shortcut "Give me stock advice and daily brief".
   ```

3. **Check it**: tap the edit option to see the steps. You should see two actions:
   - **Get contents of** your `…/api/brief` address. Tap the small arrow (**>**) on it: **Method** is GET, and under **Headers** there's `X-Sync-Code` with your code. If the header is missing, tap **Add new header** and add it.
   - **Speak** (or **Speak Text**) with **Contents of URL**.
4. Check the name at the top is `Give me stock advice and daily brief`. If not, tap the name, choose **Rename**, and fix it. This name is what you say to Siri.
5. Tap **Done**.

**By hand (if you see Add Action)**

1. Tap **+**, then tap the name at the top → **Rename** → `Give me stock advice and daily brief`.
2. Tap **Add Action**, then type `Get Contents of URL` in the search field at the bottom and tap it.
3. Tap the blue **URL** and type `YOUR-APP/api/brief`.
4. Tap the arrow (**>**) on the action, and under **Headers** tap **Add new header**: key `X-Sync-Code`, text your sync code.
5. In the search field at the bottom, type `Speak Text` and tap it. It should say *Speak Contents of URL*.
6. Tap **Done**.

**Try it**: say **"Hey Siri, give me stock advice and daily brief"**. You'll hear something like:

> Here is your stock brief for Monday, December 8. Big movers: NVIDIA is up 4.2% at $120.00. Here is the adviser's advice. Microsoft: leaning buy, uptrend. Tesla: leaning sell, downtrend. NVIDIA: hold and wait, uptrend, overbought. For Microsoft: The trend is up and not stretched. Buying in parts is reasonable here; recent support is near $327.52. These are rule-based signals, not financial advice.

Every weekday morning before the market opens, the app pre-loads the adviser data for your watchlist, so the brief answers in a few seconds. That starts the morning after your first brief, because your first brief is what tells the app which list to pre-load. Until then, or if you add new stocks, the brief may take up to 30 seconds. If it says it couldn't get advice for some stocks, ask again a minute later.

## 2. "My stock advisor" (check one stock)

Give this shortcut a name that sounds nothing like Apple's own apps. With a name like "Check a stock", Siri sends you to the built-in Stocks app instead of running your shortcut. "My stock advisor" works well.

This shortcut listens with **Dictate Text**, not **Ask for Input**. When you answer an Ask for Input question by voice, Siri can treat your answer as a brand-new command: "Apple" opens Maps to the nearest Apple Store, and "VTI" opens another app. Dictate Text just writes down what you say and hands it to the shortcut.

**Describe it (easiest)**

1. In Shortcuts, tap **+**.
2. Copy this, replace `YOUR-APP`, paste it, and send it:

   ```
   Speak "Which stock?". Then use the Dictate Text action to listen to me, and stop listening after a pause. URL-encode the dictated text. Get the contents of the URL YOUR-APP/api/ask?q= followed by the encoded text. Then speak the result out loud. Name the shortcut "My stock advisor".
   ```

3. **Check it**: open the steps. You should see, in this order:
   - **Speak** "Which stock?"
   - **Dictate Text**. Tap the arrow (**>**) on it and set **Stop Listening** to **After Pause**.
   - **URL Encode** *Dictated Text*
   - **URL**: `YOUR-APP/api/ask?q=` followed by **URL Encoded Text**
   - **Get contents of URL**
   - **Speak** *Contents of URL*

   No header is needed here. If you see **Ask for Input** instead of Dictate Text, delete it (swipe left or tap the ✕) and add **Dictate Text** from the search field at the bottom.
4. Tap **Done**.

**Fix the one you already made**

1. Open the shortcut (tap **⋯** on it, or touch and hold it → **Edit**). Rename it to `My stock advisor` if it still says "Check a stock".
2. Delete the **Ask for Input** step.
3. Search for **Speak Text**, add it at the top, and type `Which stock?` as its text.
4. Search for **Dictate Text** and add it right below. Set **Stop Listening** to **After Pause**.
5. Tap the **URL Encode** step's input and choose **Dictated Text**.
6. Tap **Done**.

**By hand (if you see Add Action)**

1. Tap **+** and rename the shortcut to `My stock advisor`.
2. Add **Speak Text** and type `Which stock?`.
3. Add **Dictate Text**. Tap the arrow (**>**) and set **Stop Listening** to **After Pause**.
4. Add **URL Encode**. It should say *URL Encode Dictated Text*.
5. Add **URL**. Type `YOUR-APP/api/ask?q=`, then right after the `=` tap **URL Encoded Text** in the bar above the keyboard.
6. Add **Get Contents of URL**, then **Speak Text** (*Speak Contents of URL*).
7. Tap **Done**.

**Try it**: say only **"Hey Siri, my stock advisor"**. Siri says "Which stock?" and starts listening. Say **"Apple"** (or "VTI", or spell "T S L A") and pause. Don't add the stock to the first sentence ("my stock advisor Apple"), because Siri can't pass it along. You'll hear:

> Apple, A A P L, is at $187.23, up 0.8% today. The adviser says leaning buy. The trend is up and not stretched. Buying in parts is reasonable here; recent support is near $180.10. This is a rule-based signal, not financial advice.

Tips:
- Company names work for most stocks ("Tesla", "Microsoft", "Ford"). For a small or unusual company, spell the ticker: "T S L A".
- Want the reasons too? Use `YOUR-APP/api/ask?detail=1&q=` instead. Siri then also reads the moving averages, RSI and 52-week range behind the advice.

## 3. Weekday notification after the market opens

The US market opens at 9:30 AM New York time. A brief at 10:00 AM New York time has real moves to report. Automations are made by hand on every iPhone.

1. In Shortcuts, tap the **Automation** tab at the bottom, then **+** (or **New Automation**).
2. Choose **Time of Day**.
3. Set the time to 10:00 AM New York time in your own time zone (10:00 AM Eastern, 9:00 AM Central, 8:00 AM Mountain, 7:00 AM Pacific).
4. Under **Repeat**, choose **Weekly** and select **Monday to Friday** only.
5. Choose **Run Immediately** and turn off **Notify When Run**, so it runs without asking you. Tap **Next**.
6. Tap **New Blank Automation**. Use the search field at the bottom (or **Add Action**) to add **Get Contents of URL**:
   - URL: `YOUR-APP/api/brief?style=text`
   - Arrow (**>**) → **Headers** → add `X-Sync-Code` with your sync code, as in part 1.
7. Search for and add **Show Notification**. Tap its text and replace it with **Contents of URL** from the bar above the keyboard.
8. Tap **Done**.

Shortcut: if the screen offers to describe the automation instead, paste: `Get the contents of YOUR-APP/api/brief?style=text with a request header X-Sync-Code set to YOUR-SYNC-CODE, then show the result as a notification.` and check it the same way as part 1.

Each weekday morning a notification appears with the full brief: big movers with ▲/▼ and +/− signs, adviser changes, and every stock's price and call. On market holidays it says the market is closed and shows the last prices.

## What each request costs

| You ask for | Finnhub (free: 60 a minute) | Twelve Data (free: 800 a day) |
| --- | --- | --- |
| One stock | 1 to 4 lookups | 1 credit, then cached for 6 hours |
| Brief of a 20-stock list | about 20 to 60 lookups | up to 20 credits, cached for 6 hours |

Even several briefs and a dozen stock checks a day stay well inside both free plans.

## If something goes wrong

- **The described shortcut looks wrong or does something else.** Delete it (touch and hold it → **Delete**) and try the description again, or use the "By hand" steps. You can also describe a fix, such as "add a header X-Sync-Code with value …".
- **Your answer to "Which stock?" opens Maps or another app.** The shortcut is still using **Ask for Input**. Swap it for **Dictate Text** (see "Fix the one you already made" in part 2).
- **Through "Hey Siri" you get a keyboard, or text without speech.** Change the two Siri settings in "Set Siri to listen and talk" near the top of this guide.
- **Siri opens the Stocks app or says "check the app" instead of running your shortcut.** The shortcut's name is too close to Apple's own Stocks commands. Rename it to something unique, like `My stock advisor`, and say only the name.
- **Siri says it can't find the shortcut.** Say the name exactly as you typed it, or rename the shortcut to something shorter like `Stock brief`.
- **"That sync code doesn't look right."** Copy the code again from the app's Sync panel, and check there are no extra spaces in the header.
- **"I couldn't find a watchlist for that sync code."** The code works in the app but has no list yet: open the app, add a stock, and try again.
- **Without a sync code**, the brief covers the app's default list (AAPL, MSFT, NVDA, TSLA, AMZN).
- **Siri reads an error page.** Check `YOUR-APP` is your main app address and starts with `https://`.

These are rule-based signals from price history, not financial advice.
