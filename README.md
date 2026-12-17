# StockSense (Vercel)

Trending NSE stocks, AI analysis and strategy-based intraday auto trading on Groww. React (Vite) frontend plus one Vercel function (`api/[...route].js`). Storage is Upstash Redis.

## Deploy

1. Import the repo in Vercel (framework: Vite).
2. Add the Upstash Redis integration (sets `KV_REST_API_URL` / `KV_REST_API_TOKEN`).
3. Set the env vars from `.env.example` (Groww keys, `TRADE_ADMIN_KEY`, `CRON_SECRET`, AI keys).
4. Deploy. Crons in `vercel.json` run the trade cycle (every minute, 09:30-15:29 IST) and the trending refresh (every 5 minutes).

Per-minute crons need the Vercel Pro plan. Set `AUTO_TRADE_ENABLED=true` to let the cron trade; `AUTO_TRADE_MODE=live` for real orders (paper by default).

## Auto trading

Each cycle (`server/services/tradeService.js`): exit open trades on stop-loss, target or 15:15 square-off, then buy every stock a strategy's `pick()` returns, up to its daily limit. Strategies live in `src/strategies/`.

## Local

`npm install`, copy `.env.example` to `.env` and fill it in, then `npm run dev`. Vite serves the app and runs the same API handler Vercel uses, so no Vercel CLI is needed. Open the URL it prints (usually http://localhost:5173). Add `?mock=1` to the URL to use dummy data without any keys.
