# Your watchlist as a real AI agent (MCP)

With this, you can talk to Claude about your stocks in plain language, by typing or by voice, and Claude does the work:

- "Add Microsoft and AMD to my watchlist."
- "Remove Tesla."
- "Which of my stocks dropped the most this week, and should I worry?"
- "Give me my daily brief."
- "What does the adviser say about Nvidia, and why?"

It's free. Claude is the brain, and your app gives it the tools. No paid AI key, no new app on your phone.

This guide has two parts. First, a short explanation of how it works. Then the steps to connect it, which take about five minutes.

## Part 1: How MCP works, in plain words

### The problem MCP solves

An AI like Claude is very good at understanding what you mean and working out the steps. On its own, though, it can't see your watchlist or change it. It needs a way to reach your app.

**MCP (Model Context Protocol)** is that way. It's a standard "plug" that lets any AI app use tools from any service. You can think of it as USB for AI. Your app offers a socket (the **MCP server**), and Claude plugs into it (Claude is the **MCP client**).

### The three parts

| Part | In this project | Its job |
| --- | --- | --- |
| **The agent** | Claude (web, Mac app, or iPhone app) | Understands your question, decides which tools to use and in what order, and writes the answer |
| **The MCP server** | Your Stock Viewer app, at `YOUR-APP/api/mcp` | Lists the tools it offers and runs them when Claude asks |
| **The tools** | `get_watchlist`, `get_quote`, `get_advice`, `get_price_history`, `get_brief`, `add_to_watchlist`, `remove_from_watchlist` | Small, exact actions, each with a name, a description, and the inputs it takes |

The key idea: **the server doesn't need any AI in it.** Your app just says "here is what I can do". Claude does the thinking. That's why this is free: you're using the Claude you already have.

### What happens when you ask a question

Say you ask: *"Which of my stocks dropped most this week?"*

```
You ──"Which of my stocks dropped most this week?"──▶ Claude
Claude: "I need the list first."
   Claude ──tools/call get_watchlist──────────────▶ your app ──▶ Upstash (your synced list)
   Claude ◀──"AAPL, MSFT, NVDA, TSLA, AMZN + prices"── your app
Claude: "Now each stock's week."
   Claude ──tools/call get_price_history (NVDA, 1W)─▶ your app ──▶ Twelve Data
   ...one call per stock...
Claude ──"Tesla fell the most, down 6.2%. The adviser says hold..."──▶ You
```

Nobody wrote code for "which dropped most". Claude chose the tools, called them, compared the numbers, and explained. That's what makes it an **agent** and not a fixed script like the Siri shortcuts.

### What the messages look like

MCP messages are small JSON texts sent over HTTPS (the format is called JSON-RPC). There are only a few kinds:

1. **Hello** (`initialize`): Claude and your app agree on a protocol version.
2. **What can you do?** (`tools/list`): your app answers with the tool list. Each tool has a description written for the AI, for example:

   ```json
   {
     "name": "add_to_watchlist",
     "description": "Add one or more stocks to the user's watchlist (max 30 stocks in all)...",
     "inputSchema": { "type": "object", "properties": { "stocks": { "type": "array", "items": { "type": "string" } } } }
   }
   ```

   Claude reads these descriptions to decide which tool fits your question. Writing them clearly is the most important part of building an MCP server.
3. **Do this** (`tools/call`): Claude sends `{"name": "add_to_watchlist", "arguments": {"stocks": ["Microsoft"]}}`, your app runs it and answers with text, such as "Added MSFT. Your watchlist now has 6 stocks...".

### Where it lives in the code

| File | What it does |
| --- | --- |
| `server/mcp.js` | The protocol part: the tool list (names, descriptions, inputs) and the handler for `initialize`, `tools/list` and `tools/call` |
| `server/api.js` | The tools' real work (in `mcpTools`), reusing what the website and Siri already use: quotes, adviser, history, brief, and the synced list. It also has the `/api/mcp` route and the sign-in routes |
| `server/oauth.js` | Sign-in: the page where you type your sync code, and the tokens Claude gets |
| `server/mcp.test.js` | Tests that run the whole flow: sign in, list tools, add and remove stocks, ask for advice |

### How it stays private

Your app is on the public internet, so the MCP server must know it's really you. Claude connectors use the standard sign-in method, **OAuth**, and here's how it works for you:

1. When you add the connector, Claude opens a small page from your own app: **"Connect your watchlist"**.
2. You type your **sync code**, the same one the website uses under Sync. It's already the private key to your list.
3. Your app gives Claude a **token**, a long random pass that only opens your list. Claude keeps it and sends it with every request. The token never contains your sync code.

<img src="images/mcp-sign-in.png" alt="The Connect your watchlist page" width="300">

Good to know:

- The sign-in page only ever sends you back to Claude (claude.ai), or to Claude Code on your own computer. It can't send your pass to any other website.
- The server stores only scrambled copies (SHA-256 hashes) of the sync code and the tokens.
- Without your sync code, nobody can read or change your list. Someone who creates their own sync code on your site only gets their own list. They could see public stock prices, but anyone can already do that on the website.
- To cut Claude off, remove the connector in Claude's settings. Its tokens then stop being used and expire on their own (access after 1 day, renewal after 90 days unused).

## Part 2: Connect it to Claude

### Before you start

- The pull request that adds this is merged, and Vercel has finished deploying (Vercel → your project → Deployments shows **Ready**).
- **Your app address**: the short one you normally use, for example `https://stock-viewer-abc.vercel.app`. Not a long per-deployment link. Below, replace `YOUR-APP` with it.
- **Your sync code**: on the website, open **Sync** and copy it.
- No new settings in Vercel are needed. It uses the same Upstash database as sync.

### Step 1: Add the connector (on a computer)

Custom connectors are added on the web or in the Mac app. After that they also work on your iPhone.

1. Go to [claude.ai/customize/connectors](https://claude.ai/customize/connectors). In the Mac app, it's **Customize → Connectors**.
2. Click the **+** (or **+ Add**) near the top of the Connectors list, then choose **Add custom connector**. The page itself may only show plugin and directory connectors; the custom option is inside this menu.
3. **URL**: `YOUR-APP/api/mcp` (for example `https://stock-viewer-abc.vercel.app/api/mcp`). Click **Continue**.
4. **Name**: check it, or type `Stock Viewer`.
5. **Sign-in method**: keep **OAuth**. For how Claude identifies itself, the default is fine (either "Use Claude's published identity" or "Register automatically" works). Leave any client ID and secret empty.
6. Click **Add**, then **Connect**.
7. A page opens: **Connect your watchlist**. Paste your sync code and tap **Allow**.
8. You're back in Claude, and the connector shows **Connected**. Open it to see the seven tools.

On the Free plan, Claude allows one custom connector. That's enough for this. On a **Team** plan, only an owner can add connectors: **Settings → Organization settings → Connectors → Add → Custom**, then members click **Connect**.

### Step 2: Try it

1. Start a new chat.
2. Click **+** → **Connectors** and check that **Stock Viewer** is on.
3. Ask: **"What's on my watchlist?"**
4. The first time Claude uses a tool, it asks for permission. Choose **Allow once** to see each step, or **Always allow** for the read-only tools once you trust them. For `remove_from_watchlist`, it's worth keeping the question so nothing is removed by mistake.

Then try:

- "Add AMD to my watchlist." Then reload the website: AMD is there. An open page picks it up by itself within about two minutes.
- "Give me my daily brief."
- "How did Apple do over the last month?"
- "Which of my stocks is the adviser most positive about, and why?"

### Step 3: Use it on your iPhone

1. Open the Claude app on your iPhone. If it was already open, close it and open it again so it loads the new connector.
2. Start a chat. Tap **+** and check that **Stock Viewer** is on.
3. Type, or tap the **microphone** on the keyboard to dictate, for example "add Netflix to my watchlist".

You can also try Claude's **voice mode** (the sound-wave button) for a hands-free conversation. I couldn't confirm from Claude's documentation that voice mode can use custom connectors yet. If it answers without your list, use the microphone dictation in a normal chat instead.

## What it costs on the free data plans

Each chat turn uses the same cached data as the website:

| Tool | Data calls |
| --- | --- |
| `get_watchlist`, `get_quote` | Finnhub prices, 1 per stock (cached 30 s). Free plan: 60 a minute |
| `get_advice` | 1 Twelve Data credit per stock, then cached for 6 hours. The morning pre-load usually covers your list for free |
| `get_price_history` | 1 Twelve Data credit per stock and range, cached (1D for 5 min, 1W for 1 h, 1M for 6 h, 1Y for 12 h) |
| `get_brief` | Same as the Siri brief |
| `add_to_watchlist`, `remove_from_watchlist` | 1 name lookup and 1 price check per stock |

Twelve Data allows 8 credits a minute and 800 a day. A question like "which stock dropped most this week" on 20 stocks uses about 20 credits, so Claude may need two or three minutes to get all of them. If it hits the limit, the tool says so and Claude tells you to try again in a minute.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| "Couldn't reach the MCP server" when adding it | Check the URL ends in `/api/mcp` and uses your short app address. Open `YOUR-APP/api/oauth-protected-resource` in a browser: it should show a short text starting with `{"resource":`. If not, the new version isn't deployed yet |
| The sign-in page says the sync code doesn't match a watchlist | Copy the code again from the website's Sync panel. The list must have synced at least once |
| The sign-in page says sync is not set up | The Upstash variables are missing in Vercel; see the [Vercel guide](vercel-setup-guide.md) |
| Claude says it can't find a tool, or answers without your list | Make sure **Stock Viewer** is on under **+ → Connectors** in that chat |
| Adviser or history says the rate limit is reached | Normal on the free plan. Ask again in a minute |
| Connector shows **Reconnect** | Click it and type your sync code again |

## Next ideas (only if you want them)

- **Claude Code**: the same server works there with `claude mcp add --transport http stock-viewer YOUR-APP/api/mcp`.
- **More tools**: for example `get_company_news` (Finnhub has free company news). A new tool is about 20 lines in `server/api.js` plus its description in `server/mcp.js`.
