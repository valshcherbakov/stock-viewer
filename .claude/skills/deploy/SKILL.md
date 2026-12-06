---
name: deploy
description: Build and deploy the app to Vercel. Preview by default; production only when the user explicitly asks. Use when asked to deploy, ship, publish, or get a preview URL.
disable-model-invocation: true
---

# Deploy to Vercel

The normal path is Git: once the GitHub repo is connected to a Vercel project, every PR gets a preview deployment and merging to `main` deploys production. Use the CLI steps below only when the user asks for a manual deploy.

1. Run the `check` skill (tests + build). Stop if anything fails.
2. Confirm the project is linked: `.vercel/project.json` exists. If not, tell the user to run `npx vercel link` themselves (it needs their Vercel login) and stop.
3. Check env vars exist without printing values: `npx vercel env ls production`. `FINNHUB_API_KEY` and `TWELVE_DATA_API_KEY` should be listed; if not, the deployed app shows sample data. Tell the user, never ask them to paste keys into chat.
4. Preview deploy: `npx vercel deploy`. Report the preview URL.
5. Production: only if the user explicitly said production/prod in this conversation, run `npx vercel deploy --prod` (this asks for permission). Report the production URL.
6. Smoke test the deployed URL: `curl -s <url>/api/status` should return JSON with `quotes` and `history` sources.
