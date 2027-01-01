# Cashredeem (@LCcodeapp) — Deployment Guide

1. Push code to GitHub.
2. Connect & deploy the repo in Cloudflare Workers dashboard (D1 DB binding auto-attaches and Workers Logs observability stays enabled via `wrangler.toml`).
3. Confirm `BOT_TOKEN` is set in Cloudflare Dashboard -> Settings -> Variables and Secrets (`WEBHOOK_SECRET` is optional and not required).
4. On new D1 databases, paste and run the SQL from `migrations/0001_init.sql` in the Cloudflare D1 Console. On existing databases, everything upgrades automatically (no destructive migration needed).
5. Refresh the Telegram `setWebhook` URL pointing to `/webhook` (without `secret_token` in simple mode, with `allowed_updates=["message","callback_query","chat_member","my_chat_member","chat_join_request"]`), republish the Mini App, then start `@LCcodeapp` and run **Test Full Bot**.
