# CASH RC 2027 — Deployment Guide

1. Push code to GitHub.
2. Connect & deploy the repo in Cloudflare Workers dashboard (D1 DB binding auto-attaches via `wrangler.toml`).
3. Add `BOT_TOKEN` (and `WEBHOOK_SECRET` if used) in Cloudflare Dashboard Secrets/Variables.
4. Paste and run the SQL from `migrations/0001_init.sql` in the Cloudflare D1 Console.
5. Set the Telegram webhook URL (with `chat_member` updates enabled) via browser/API, then start the bot and run **Test Full Bot**.
