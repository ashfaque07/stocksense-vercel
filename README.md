# StockSense (Vercel)

Trending NSE stocks, AI analysis and strategy-based intraday auto trading on Groww. React (Vite) frontend plus one Vercel function (`api/[...route].js`). Storage is Upstash Redis.

Multi-user: each person signs in with their own account and trades on their own Groww account. Trades, limits, strategy modes, alerts and the saved Groww login are all per user. Trending stocks and AI analysis are shared.

## Deploy

1. Import the repo in Vercel (framework: Vite).
2. Add the Upstash Redis integration (sets `KV_REST_API_URL` / `KV_REST_API_TOKEN`).
3. Set the env vars from `.env.example`. The important ones: `SESSION_SECRET`, `ENCRYPTION_KEY`, `ADMIN_EMAILS`, `CRON_SECRET`, an AI key.
4. Deploy, then set up the scheduler below.

## Scheduler

Three URLs must be called on a schedule, each with the header `Authorization: Bearer <CRON_SECRET>` (GET):

| URL | When (IST) | What it does |
|---|---|---|
| `/api/groww-token` | Mon-Fri 08:30, 08:40, 08:50 | fetches every user's Groww token before the market opens (see Groww login below) |
| `/api/trade-run` | every minute, Mon-Fri, 09:00-15:59 | runs a trade cycle for every user (it only acts 09:30-15:25) |
| `/api/trending-refresh` | every 5 minutes, Mon-Fri, 09:00-15:55 | refreshes gainers/losers (it only acts from 09:15) |

Vercel Hobby only allows daily crons, so the app uses the free [cron-job.org](https://cron-job.org) (every-minute jobs, custom headers, Asia/Kolkata time zone). One command creates both jobs:

1. Create a cron-job.org account, then **Settings > API** in its console and create an API key.
2. In `.env` set `CRONJOB_API_KEY`, `APP_URL` (your production https URL, no trailing path) and `CRON_SECRET` (the same value as in Vercel).
3. Deploy first, then run `npm run cron:setup`. It calls both endpoints once to confirm they accept `CRON_SECRET`, then creates the jobs (running it again updates them).
4. `npm run cron:status` shows each job's last and next run; `npm run cron:remove` deletes them.

If a job fails 3 times in a row, cron-job.org emails you. Remember `AUTO_TRADE_ENABLED=true` in Vercel, or the trade endpoint does nothing.

On the Vercel Pro plan you can use Vercel Cron instead: add `crons` to `vercel.json` with `{ "path": "/api/trade-run", "schedule": "* 4-9 * * 1-5" }` and `{ "path": "/api/trending-refresh", "schedule": "*/5 3-10 * * 1-5" }` (UTC).

Set `AUTO_TRADE_ENABLED=true` to let the scheduler trade; `AUTO_TRADE_MODE=live` lets users switch strategies to live (paper by default).

## Accounts

- Admins are the emails in `ADMIN_EMAILS`. They get an **Admin** page in the sidebar. Everyone else never sees it, and the server refuses its API.
- Who can register: admins, emails in `ALLOWED_EMAILS`, and emails an admin adds on the Admin page (no redeploy needed). Sign-up is on the sign-in page ("First time? Create an account").
- Admin page: each user's status, Groww login type and today's token result, strategy modes, open trades, today's and total P&L; allow or remove sign-up emails; **disable/enable** a user (signed out at once, no new trades, open positions still exit); **reset password** (signs them out everywhere); **delete** (removes the account and all its data; refused while they have open positions). Admins cannot disable or delete themselves or other admins.
- Passwords are hashed (scrypt). The session is a signed HttpOnly cookie valid for 7 days. 8 failed sign-ins lock an email for 15 minutes.
- Each user saves a Groww login in Settings, stored AES-256-GCM encrypted with `ENCRYPTION_KEY`. Do not change `ENCRYPTION_KEY` afterwards or saved logins stop working (users would save them again).
- **Groww login, two types.** *TOTP (automatic)*: on groww.in/trade-api/api-keys use "Generate TOTP token" and save the token and the secret; the app then fetches the day's access token by itself every morning, with nothing to do by hand. *API key (daily approval)*: save the key and secret, and approve the key on Groww's page every trading day before 09:30. Groww's own docs disagree on whether TOTP also needs a daily approval (the cURL page says yes, the Python SDK page says no expiry), so try TOTP first and watch the status in Settings.
- The `/api/groww-token` job asks Groww for each user's token at 08:30, 08:40 and 08:50 (only for users without one yet today). The result shows in Settings and on the Admin page; if it fails the user gets a Telegram message (once a day) when they saved a chat id. After a failed login the app waits 10 minutes before trying again, because Groww allows only 150 token requests a day.

## Groww relay (fixed IP)

Groww only accepts calls from an IP address registered with it, and Vercel has no fixed outbound IP. So every Groww call goes through a small relay, `relay/groww-relay.cjs`, on a server with a fixed public IP (for example your Oracle VM). You register that IP with Groww; Groww then only ever sees the relay.

1. Set `RELAY_SSH_HOST` (`user@host`), `RELAY_SSH_KEY` (path to the private key file) and `GROWW_RELAY_SECRET` (a long random string) in `.env`, then run `npm run relay:deploy`. It uploads `relay/groww-relay.cjs`, syntax-checks it on the VM, starts it under pm2 as `groww-relay` (port 3001, listening on 127.0.0.1 only) and probes it. It never touches an existing `upstox-relay`. `npm run relay:status` re-runs the probe. (By hand instead: `RELAY_SECRET=<same string> PORT=3001 HOST=127.0.0.1 pm2 start groww-relay.cjs --name groww-relay`; Node 18+, no packages.)
2. Put it behind **HTTPS** (Caddy, nginx or a Cloudflare Tunnel) pointing at `127.0.0.1:3001`, and open only that HTTPS port. The requests carry users' Groww access tokens, so the app refuses a plain `http://` relay (except on localhost for testing).
3. Register the server's public IP with Groww for each user's API key.
4. In Vercel set `GROWW_RELAY_URL` (the https address) and `GROWW_RELAY_SECRET` (the same string as `RELAY_SECRET`), then redeploy.

**Plain http instead (like the old Upstox relay).** Without a domain you can use `GROWW_RELAY_URL=http://<vm-ip>:3001` together with `GROWW_RELAY_ALLOW_HTTP=true` (in Vercel too), `RELAY_BIND=0.0.0.0` in `.env` before `npm run relay:deploy`, TCP 3001 open in the VM firewall (`sudo iptables -I INPUT <line above the REJECT rule> -p tcp -m state --state NEW --dport 3001 -j ACCEPT`, then `sudo netfilter-persistent save`) and an ingress rule for 3001 in the cloud provider's network settings (Oracle: the VCN security list). This is the risky option: every user's Groww access token and the relay secret then travel unencrypted, so anyone on the network path can read them and place orders. Without `GROWW_RELAY_ALLOW_HTTP=true` the app refuses an http relay.

The relay forwards only the Groww API paths the app uses and only with the shared secret, so it is not an open proxy. It does not log headers or request bodies. `GET /health` on the relay answers `{"ok":true}` so you can check that it is up. If the relay is down, Groww calls fail with a clear error: trades are not placed and open positions are retried on the next cycle.

## Telegram alerts

One shared bot (`TELEGRAM_BOT_TOKEN`) sends alerts when a trade is entered:

- **Channel:** if `STOCKSENSE_CHANNEL_ID` is set, the channel gets one post per stock per strategy per day, however many users enter it. The post has the symbol, strategy, entry, target and stop loss only (no quantity, no user). Make the bot an admin of the channel. Not affected by users' alert switches.
- **Per user:** each user can also save their own chat id in Settings and get their own message with the quantity, subject to their on/off and per-strategy switches.

## Auto trading

Each cycle (`server/services/tradeService.js`), per user: exit open trades on stop-loss, target or 15:15 square-off, then buy every stock a strategy's `pick()` returns, up to the strategy's daily limit. Live trades rest the target and stop-loss at Groww as one OCO order. Strategies live in `src/strategies/`.

## Local

`npm install`, copy `.env.example` to `.env` and fill it in (put your own email in `ADMIN_EMAILS`), then `npm run dev`. Vite serves the app and runs the same API handler Vercel uses, so no Vercel CLI is needed. Open the URL it prints (usually http://localhost:5173). Add `?mock=1` to the URL to use dummy data without signing in.
