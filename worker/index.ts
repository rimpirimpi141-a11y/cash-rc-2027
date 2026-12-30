import { webhookCallback } from 'grammy';
import { Hono } from 'hono';
import { createApiRouter } from './api';
import { runWithWaitUntil } from './bg';
import { createBot, removePersistentMenuButton } from './bot';
import { checkBotAdminInChannel, processBroadcastQueueTick } from './db';
import { BOT_HANDLE, getBotDeepLink, getBotUsername, getMiniAppUrl, type Env, type ForceChannelRow } from './types';

const app = new Hono<{ Bindings: Env }>();

function buildWebhookHandler(env: Env) {
  const bot = createBot(env);
  bot.catch((err) => {
    const message = err.error instanceof Error ? err.error.message : String(err.error);
    console.error(`[bot] Unhandled update error (update_id=${err.ctx.update.update_id}):`, message);
  });
  return webhookCallback(bot, 'hono', {
    onTimeout: 'return',
    timeoutMilliseconds: 25000,
  });
}

let cachedBotToken = '';
let cachedWebhookHandler: ReturnType<typeof buildWebhookHandler> | null = null;

function getCachedWebhookHandler(env: Env): ReturnType<typeof buildWebhookHandler> {
  if (!cachedWebhookHandler || cachedBotToken !== env.BOT_TOKEN) {
    cachedWebhookHandler = buildWebhookHandler(env);
    cachedBotToken = env.BOT_TOKEN;
  }
  return cachedWebhookHandler;
}

function checkRequiredBindings(env: Env): { ok: true } | { ok: false; missing: string[] } {
  const missing: string[] = [];
  if (!env.BOT_TOKEN || !env.BOT_TOKEN.trim()) missing.push('BOT_TOKEN');
  if (!env.DB) missing.push('DB');
  return missing.length === 0 ? { ok: true } : { ok: false, missing };
}

// Mount strictly Device-Verification-Only REST API (guards against missing DB binding cleanly)
app.use('/api/*', async (c, next) => {
  if (!c.env.DB) {
    console.error('[api] Missing D1 binding: DB (cash_rc_2027_db)');
    return c.json(
      { ok: false, error: 'Database binding DB is missing. Attach cash_rc_2027_db in Cloudflare Workers settings.' },
      503,
    );
  }
  return next();
});
app.route('/api', createApiRouter());

// Simple browser check for webhook endpoint health
app.get('/webhook', (c) => {
  const check = checkRequiredBindings(c.env);
  if (!check.ok) {
    return c.json(
      {
        ok: false,
        status: 'misconfigured',
        missing_bindings: check.missing,
        message: `Add missing binding(s) in Cloudflare Dashboard: ${check.missing.join(', ')}`,
      },
      503,
    );
  }
  const secretEnabled = Boolean(c.env.WEBHOOK_SECRET && c.env.WEBHOOK_SECRET.trim());
  return c.json({
    ok: true,
    status: 'ready',
    mode: 'bot-first-device-gate',
    webhook_secret_enabled: secretEnabled,
    payout_mode: 'instant_stock',
    allowed_updates: ['message', 'callback_query', 'chat_member', 'my_chat_member', 'chat_join_request'],
    bot_handle: BOT_HANDLE,
    bot_username: getBotUsername(c.env),
    referral_link_base: `${getBotDeepLink(c.env)}?start=ref_`,
    mini_app_url: getMiniAppUrl(c.env),
  });
});

// Telegram Bot Webhook endpoint (simple mode: WEBHOOK_SECRET is completely optional)
app.post('/webhook', async (c) => {
  const check = checkRequiredBindings(c.env);
  if (!check.ok) {
    console.error('[webhook] Missing required bindings:', check.missing.join(', '));
    return c.json(
      {
        ok: false,
        error: `Missing required binding(s): ${check.missing.join(', ')}. Configure them in Cloudflare Dashboard.`,
      },
      503,
    );
  }

  // Only validate secret header when WEBHOOK_SECRET is explicitly set and non-empty
  const configuredSecret = (c.env.WEBHOOK_SECRET || '').trim();
  if (configuredSecret.length > 0) {
    const headerSecret = (c.req.header('X-Telegram-Bot-Api-Secret-Token') || '').trim();
    if (headerSecret !== configuredSecret) {
      return c.json({ ok: false, error: 'Invalid webhook secret token' }, 401);
    }
  }

  try {
    const handler = getCachedWebhookHandler(c.env);
    let waitUntil: ((p: Promise<unknown>) => void) | undefined;
    try {
      const execCtx = c.executionCtx;
      if (execCtx && typeof execCtx.waitUntil === 'function') {
        waitUntil = execCtx.waitUntil.bind(execCtx);
      }
    } catch {
      waitUntil = undefined;
    }
    return await runWithWaitUntil(waitUntil, () => handler(c));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[webhook] Update handling error:', message);
    return c.json({ ok: false, error: message }, 200);
  }
});

// Serve built Vite Device Verification Gate static assets via Cloudflare Workers ASSETS binding
app.all('*', async (c) => {
  if (c.env.ASSETS) {
    return c.env.ASSETS.fetch(c.req.raw);
  }
  return c.text('CASH RC 2027 Worker Online.', 200);
});

export default {
  fetch: app.fetch,

  // Cron Trigger: processes queued broadcast batches (~25 msg/sec),
  // continuously audits bot admin health across active force channels (every 2 min),
  // and ensures the persistent Telegram WebApp Menu Button stays disabled.
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      (async () => {
        const check = checkRequiredBindings(env);
        if (!check.ok) {
          console.error('[cron] Skipping scheduled tick — missing bindings:', check.missing.join(', '));
          return;
        }

        try {
          await processBroadcastQueueTick(env);

          const minute = new Date(controller.scheduledTime).getUTCMinutes();
          if (minute === 0) {
            await removePersistentMenuButton(env);
          }
          if (minute % 2 === 0) {
            const { results } = await env.DB
              .prepare('SELECT * FROM force_channels WHERE is_active = 1')
              .all<ForceChannelRow>();
            for (const ch of results || []) {
              await checkBotAdminInChannel(env, ch);
            }
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error('[cron] Scheduled task error:', message);
        }
      })(),
    );
  },
};
