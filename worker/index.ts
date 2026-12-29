import { webhookCallback } from 'grammy';
import { Hono } from 'hono';
import { createApiRouter } from './api';
import { createBot, syncMiniAppMenuButton } from './bot';
import { checkBotAdminInChannel, processBroadcastQueueTick } from './db';
import type { Env, ForceChannelRow } from './types';

const app = new Hono<{ Bindings: Env }>();

// Mount Telegram Mini App REST API (shares exact same env.DB D1 binding)
app.route('/api', createApiRouter());

// Telegram Bot Webhook endpoint (verify optional X-Telegram-Bot-Api-Secret-Token)
app.post('/webhook', async (c) => {
  if (c.env.WEBHOOK_SECRET) {
    const headerSecret = c.req.header('X-Telegram-Bot-Api-Secret-Token') || '';
    if (headerSecret !== c.env.WEBHOOK_SECRET) {
      return c.json({ ok: false, error: 'Invalid webhook secret' }, 401);
    }
  }
  const bot = createBot(c.env);
  const handler = webhookCallback(bot, 'hono');
  return handler(c);
});

// Serve built Vite Mini App static assets via Cloudflare Workers ASSETS binding
app.all('*', async (c) => {
  if (c.env.ASSETS) {
    return c.env.ASSETS.fetch(c.req.raw);
  }
  return c.text('CASH RC 2027 Worker Online.', 200);
});

export default {
  fetch: app.fetch,

  // Cron Trigger: processes queued broadcast batches (~25 msg/sec),
  // audits bot admin health across active force channels,
  // and keeps the Telegram WebApp Menu Button synced to MINI_APP_URL.
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      (async () => {
        await processBroadcastQueueTick(env);

        const minute = new Date(controller.scheduledTime).getUTCMinutes();
        if (minute === 0) {
          await syncMiniAppMenuButton(env);
        }
        if (minute % 10 === 0) {
          const { results } = await env.DB
            .prepare('SELECT * FROM force_channels WHERE is_active = 1')
            .all<ForceChannelRow>();
          for (const ch of results || []) {
            await checkBotAdminInChannel(env, ch);
          }
        }
      })(),
    );
  },
};
