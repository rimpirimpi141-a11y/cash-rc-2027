# CASH RC 2027 — Deployment Guide

1. Push code to GitHub.
2. Connect & deploy the repo in Cloudflare Workers dashboard (D1 DB binding auto-attaches via `wrangler.toml`).
3. Add `BOT_TOKEN` in Cloudflare Dashboard Secrets/Variables (`WEBHOOK_SECRET` is optional and not required).
4. Paste and run the SQL from `migrations/0001_init.sql` in the Cloudflare D1 Console.
5. Open the Telegram `setWebhook` URL (without `secret_token`, with `allowed_updates=["message","callback_query","chat_member","my_chat_member","chat_join_request"]`) in your browser, then start the bot and run **Test Full Bot**.
