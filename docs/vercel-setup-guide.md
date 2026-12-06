# Put the stock watchlist online with Vercel: step-by-step

Takes about 20 minutes. Everything here is free. You need your GitHub login.

## Step 1. Merge the pull request (puts the code on `main`)
1. Open https://github.com/valshcherbakov/stock-viewer/pull/1
2. Scroll to the bottom. The check "test-and-build" should show a green ✓.
3. Click **Merge pull request**, then **Confirm merge**.

## Step 2. Get your two free market data keys
Keep these keys private, like passwords. Don't paste them into chats or commit them to GitHub.

**Finnhub (live prices)**
1. Go to https://finnhub.io/register and sign up.
2. After you log in, the dashboard (https://finnhub.io/dashboard) shows your **API key**. Copy it into a note for now.

**Twelve Data (charts)**
1. Go to https://twelvedata.com/register and sign up (choose the free "Basic" plan).
2. Open https://twelvedata.com/account/api-keys and copy your **API key**.

## Step 3. Create a Vercel account
1. Go to https://vercel.com/signup
2. Choose **Hobby** (free, for personal projects) and enter your name.
3. Click **Continue with GitHub** and approve. This links Vercel to your GitHub.

## Step 4. Import the project
1. Go to https://vercel.com/new
2. Under **Import Git Repository**, find **stock-viewer** and click **Import**.
   - Don't see it? Click **Adjust GitHub App Permissions** (or "Install"), choose your account, select **stock-viewer** (or All repositories), and save. Then go back to the list.
3. On the **Configure Project** page:
   - **Framework Preset** should say **Vite**. Leave the build settings as they are.
   - Open **Environment Variables** and add two entries:
     - Name `FINNHUB_API_KEY`, Value: your Finnhub key → **Add**
     - Name `TWELVE_DATA_API_KEY`, Value: your Twelve Data key → **Add**
4. Click **Deploy** and wait about a minute for the confetti.

## Step 5. Open your app
1. Click **Continue to Dashboard**, then **Visit** (or the `stock-viewer-….vercel.app` link).
2. You should see your watchlist with real prices. If you see the blue "Showing sample prices" box, the keys didn't load. See Troubleshooting below.
3. Quick check: add `/api/status` to the end of your URL. It should say `"quotes":"finnhub","history":"twelvedata"`.

Bookmark the URL. It works on your phone too.

## How updates work from now on
- Each new pull request gets its own **preview** link (Vercel posts it in the PR).
- When you merge a PR into `main`, Vercel updates your live site automatically.

## Troubleshooting
- **Still sample prices:** In Vercel, open the project → **Settings → Environment Variables**. Check both names are spelled exactly as above and are enabled for Production. Then go to **Deployments**, click **⋯** on the latest one → **Redeploy**. Key changes only apply after a redeploy.
- **Build failed:** Open the failed deployment and copy the red error lines into the thread, and I'll fix it.
- **"Rate limit reached" on a chart:** The free Twelve Data plan allows 8 requests a minute. Wait a minute; the app retries by itself.

## Optional: let `@claude` help in GitHub comments
1. Install the Claude GitHub app on the repo: https://github.com/apps/claude
2. Get an API key from https://platform.claude.com (this is billed per use).
3. In GitHub: repo → **Settings → Secrets and variables → Actions → New repository secret**. Name `ANTHROPIC_API_KEY`, paste the key, save.
4. Comment `@claude` plus a request on any issue or PR.
