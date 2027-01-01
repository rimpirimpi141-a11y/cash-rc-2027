import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';

dotenv.config();

const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = (process.env.BOT_TOKEN || '').trim();
const PRIMARY_ADMIN_ID = 8838351233;
const APP_NAME = 'Cashredeem';
const BOT_HANDLE = '@LCcodeapp';
const REFERRAL_BOT_USERNAME = 'LCcodeapp';
const DEFAULT_MINI_APP_URL = 'https://cashrc2027.ai.studio';
const DEFAULT_WORKER_API_BASE = 'https://cash-rc-2027.rimpirimpi141.workers.dev';

const ADMIN_IDS = new Set<number>([PRIMARY_ADMIN_ID]);
for (const part of (process.env.ADMIN_IDS || '').split(',')) {
  const n = Number(part.trim());
  if (Number.isSafeInteger(n) && n > 0) ADMIN_IDS.add(n);
}

const MINI_APP_URL = (process.env.MINI_APP_URL || process.env.TMA_URL || DEFAULT_MINI_APP_URL)
  .trim()
  .replace(/\/+$/, '');

const WORKER_API_BASE = (
  process.env.WORKER_API_URL ||
  process.env.VITE_API_BASE_URL ||
  DEFAULT_WORKER_API_BASE
)
  .trim()
  .replace(/\/+$/, '')
  .replace(/\/api$/i, '');

function getBotUsername(): string {
  return REFERRAL_BOT_USERNAME;
}

const BOT_LINK = `https://t.me/${getBotUsername()}`;

const ALLOWED_ORIGINS = new Set<string>([
  'https://cashrc2027.ai.studio',
  DEFAULT_WORKER_API_BASE,
  'https://web.telegram.org',
  'https://telegram.org',
  ...(() => {
    try {
      return [new URL(MINI_APP_URL).origin];
    } catch {
      return [];
    }
  })(),
]);

interface DeviceSignals {
  fingerprint?: string;
  webdriver?: boolean;
  renderer?: string;
  timezone?: string;
  languagesCount?: number;
  touchPoints?: number;
  emulatorHint?: boolean;
}

interface DeviceBindingRec {
  device_hash: string;
  primary_tg_id: number;
  flagged: number;
  user_agent_hash: string;
  created_at: number;
  last_seen_at: number;
}

interface PreviewUserRec {
  tg_id: number;
  first_name: string;
  username: string | null;
  device_verified: boolean;
  device_epoch: number;
  device_hash: string | null;
}

// Local fallback state only if WORKER_API_BASE is unreachable AND BOT_TOKEN is set locally
const DEVICE_SALT = crypto.randomBytes(32).toString('hex');
let globalDeviceEpoch = 1;
const fallbackUsers = new Map<number, PreviewUserRec>();
const fallbackBindings = new Map<string, DeviceBindingRec>();

function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function maskDeviceHash(hash: string): string {
  const clean = hash.replace(/[^a-fA-F0-9]/g, '').toLowerCase();
  if (clean.length <= 6) return `***${clean}`;
  return `***${clean.slice(-6)}`;
}

function evaluateDeviceRisk(userAgent: string, signals: DeviceSignals): string | undefined {
  const ua = userAgent.toLowerCase();
  const renderer = (signals.renderer || '').toLowerCase();

  if (signals.webdriver === true) return 'Automated browser / webdriver detected';
  if (signals.emulatorHint === true) return 'Emulator environment heuristic triggered';
  if (/bluestacks|noxplayer|genymotion|memu|ldplayer|android sdk built for x86|vbox86/.test(ua)) {
    return 'Emulator signature detected in User-Agent';
  }
  if (/swiftshader|llvmpipe|software rasterizer|bluestacks|vmware|virtualbox/.test(renderer)) {
    return 'Virtual/emulator graphics driver detected';
  }
  if (/headlesschrome|phantomjs|puppeteer|playwright/.test(ua)) {
    return 'Headless clone environment detected';
  }
  return undefined;
}

function extractInitData(req: Request, bodyInitData?: string): string {
  const raw = (bodyInitData || String(req.headers['x-telegram-init-data'] || '')).trim();
  return raw.replace(/^[?#]+/, '');
}

function verifyTelegramInitDataLocal(
  initData: string,
  token: string,
  maxAgeSeconds = 3600,
): { ok: boolean; user?: { id: number; first_name?: string; username?: string }; error?: string } {
  if (!initData || !token) return { ok: false, error: 'Missing initData or BOT_TOKEN' };
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash || !/^[a-fA-F0-9]{64}$/.test(hash)) return { ok: false, error: 'Invalid or missing initData signature' };
  const pairs: string[] = [];
  params.forEach((v, k) => {
    if (k !== 'hash') pairs.push(`${k}=${v}`);
  });
  pairs.sort();
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  const computed = crypto.createHmac('sha256', secretKey).update(pairs.join('\n')).digest('hex');
  if (!crypto.timingSafeEqual(Buffer.from(computed), Buffer.from(hash.toLowerCase()))) {
    return { ok: false, error: 'initData HMAC signature mismatch' };
  }
  const authDateRaw = Number(params.get('auth_date') || '0');
  if (!Number.isFinite(authDateRaw) || authDateRaw <= 0) {
    return { ok: false, error: 'Missing auth_date' };
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (authDateRaw > nowSec + 60) {
    return { ok: false, error: 'Invalid initData timestamp; reopen Mini App from Telegram' };
  }
  if (maxAgeSeconds > 0 && nowSec - authDateRaw > maxAgeSeconds) {
    return { ok: false, error: 'initData expired; reopen Mini App from Telegram' };
  }
  const rawUser = params.get('user');
  if (!rawUser) return { ok: false, error: 'Missing user field' };
  try {
    const user = JSON.parse(rawUser) as { id: number; first_name?: string; username?: string };
    return user?.id ? { ok: true, user } : { ok: false, error: 'Invalid user ID' };
  } catch {
    return { ok: false, error: 'Invalid user JSON' };
  }
}

/**
 * Proxies Device Verification requests directly to the Cloudflare Worker API
 * where BOT_TOKEN and D1 database (cash_rc_2027_db) are bound.
 */
async function proxyToWorker(
  workerPath: '/api/device/status' | '/api/device/verify',
  req: Request,
  initData: string,
  payload: Record<string, unknown>,
): Promise<{ reached: boolean; status?: number; body?: Record<string, unknown> }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(`${WORKER_API_BASE}${workerPath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Init-Data': initData,
        'User-Agent': String(req.headers['user-agent'] || 'TelegramWebApp'),
        ...(req.headers.origin ? { Origin: String(req.headers.origin) } : {}),
      },
      body: JSON.stringify({ ...payload, initData }),
      signal: controller.signal,
    });
    const body = (await res.json().catch(() => ({
      ok: false,
      error: 'Invalid response from verification worker.',
    }))) as Record<string, unknown>;
    return { reached: true, status: res.status, body };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[proxy] Worker ${workerPath} unreachable:`, message);
    return { reached: false };
  } finally {
    clearTimeout(timer);
  }
}

const app = express();
app.use(express.json({ limit: '256kb' }));

const api = express.Router();

const localRateMap = new Map<string, { count: number; resetAt: number }>();

api.use((req: Request, res: Response, next: NextFunction) => {
  const origin = req.headers.origin;
  if (
    origin &&
    (ALLOWED_ORIGINS.has(origin) ||
      origin === `http://${req.headers.host}` ||
      origin === `https://${req.headers.host}`)
  ) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,X-Telegram-Init-Data,Cache-Control,Pragma');
  }
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  const ip = String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
  const now = Date.now();
  const bucket = localRateMap.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    localRateMap.set(ip, { count: 1, resetAt: now + 60_000 });
  } else if (bucket.count >= 60) {
    res.setHeader('Retry-After', String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))));
    res.status(429).json({ ok: false, status: 'rate_limited', error: 'Too many requests. Please slow down.' });
    return;
  } else {
    bucket.count += 1;
  }
  next();
});

api.get('/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    mode: 'device-verification-only-proxy',
    bot_handle: BOT_HANDLE,
    bot_username: getBotUsername(),
    bot_link: BOT_LINK,
    referral_base: `${BOT_LINK}?start=ref_`,
    mini_app_url: MINI_APP_URL,
    worker_api_url: `${WORKER_API_BASE}/api`,
  });
});

api.post('/device/status', async (req: Request, res: Response) => {
  const body = (req.body || {}) as Record<string, unknown> & { initData?: string };
  const initData = extractInitData(req, body.initData);

  if (!initData) {
    res.status(401).json({
      ok: false,
      status: 'missing_init_data',
      bot_handle: BOT_HANDLE,
      bot_link: BOT_LINK,
      error: `Open this verification gate from ${BOT_HANDLE} in Telegram.`,
    });
    return;
  }

  // Primary path: validate & check D1 directly on Cloudflare Worker (no BOT_TOKEN needed here)
  const proxied = await proxyToWorker('/api/device/status', req, initData, body);
  if (proxied.reached && proxied.status && proxied.body) {
    res.status(proxied.status).json(proxied.body);
    return;
  }

  // Fallback only if Worker is unreachable AND BOT_TOKEN is configured locally
  if (BOT_TOKEN) {
    const verified = verifyTelegramInitDataLocal(initData, BOT_TOKEN);
    if (!verified.ok || !verified.user) {
      res.status(401).json({
        ok: false,
        status: 'invalid_init_data',
        bot_handle: BOT_HANDLE,
        bot_link: BOT_LINK,
        error: verified.error || 'Telegram session could not be verified.',
      });
      return;
    }
    let user = fallbackUsers.get(verified.user.id);
    if (!user) {
      user = {
        tg_id: verified.user.id,
        first_name: verified.user.first_name || 'Member',
        username: verified.user.username || null,
        device_verified: false,
        device_epoch: 0,
        device_hash: null,
      };
      fallbackUsers.set(user.tg_id, user);
    }
    const isAdmin = ADMIN_IDS.has(verified.user.id);
    res.json({
      ok: true,
      channels_passed: true,
      already_verified: isAdmin || (user.device_verified && user.device_epoch === globalDeviceEpoch),
      admin_bypass: isAdmin,
      device_epoch: globalDeviceEpoch,
      bot_handle: BOT_HANDLE,
      bot_link: BOT_LINK,
      first_name: user.first_name,
    });
    return;
  }

  res.status(502).json({
    ok: false,
    status: 'worker_unreachable',
    bot_handle: BOT_HANDLE,
    bot_link: BOT_LINK,
    error: 'Could not reach the Cloudflare verification Worker. Please retry in a moment.',
  });
});

api.post('/device/verify', async (req: Request, res: Response) => {
  const body = (req.body || {}) as Record<string, unknown> & { initData?: string } & DeviceSignals;
  const initData = extractInitData(req, body.initData);

  if (!initData) {
    res.status(401).json({
      ok: false,
      status: 'missing_init_data',
      bot_handle: BOT_HANDLE,
      bot_link: BOT_LINK,
      error: `Open this verification gate from ${BOT_HANDLE} in Telegram.`,
    });
    return;
  }

  // Primary path: bind device in D1 & unlock bot directly via Cloudflare Worker
  const proxied = await proxyToWorker('/api/device/verify', req, initData, body);
  if (proxied.reached && proxied.status && proxied.body) {
    res.status(proxied.status).json(proxied.body);
    return;
  }

  if (BOT_TOKEN) {
    const verified = verifyTelegramInitDataLocal(initData, BOT_TOKEN);
    if (!verified.ok || !verified.user) {
      res.status(401).json({
        ok: false,
        status: 'invalid_init_data',
        bot_handle: BOT_HANDLE,
        bot_link: BOT_LINK,
        error: verified.error || 'Invalid Telegram authentication.',
      });
      return;
    }

    if (ADMIN_IDS.has(verified.user.id)) {
      res.json({
        ok: true,
        status: 'bypassed',
        admin_bypass: true,
        device_epoch: globalDeviceEpoch,
        bot_handle: BOT_HANDLE,
        bot_link: BOT_LINK,
      });
      return;
    }

    const rawFp = String(body.fingerprint || '').trim();
    if (rawFp.length < 10) {
      res.status(400).json({ ok: false, error: 'Missing device hardware signals.' });
      return;
    }

    const userAgent = String(req.headers['user-agent'] || 'unknown');
    const saltedDeviceHash = sha256Hex(`${DEVICE_SALT}|${rawFp}`);
    const uaHash = sha256Hex(`${DEVICE_SALT}|${userAgent}`);
    const maskedDevice = maskDeviceHash(saltedDeviceHash);
    const now = Date.now();

    const flaggedReason = evaluateDeviceRisk(userAgent, body);
    if (flaggedReason) {
      fallbackBindings.set(saltedDeviceHash, {
        device_hash: saltedDeviceHash,
        primary_tg_id: verified.user.id,
        flagged: 1,
        user_agent_hash: uaHash,
        created_at: now,
        last_seen_at: now,
      });
      res.status(403).json({
        ok: false,
        status: 'flagged',
        bot_handle: BOT_HANDLE,
        bot_link: BOT_LINK,
        masked_device: maskedDevice,
        error: `${flaggedReason}. Please verify from a real mobile device.`,
      });
      return;
    }

    const existing = fallbackBindings.get(saltedDeviceHash);
    if (existing && existing.primary_tg_id !== verified.user.id) {
      existing.flagged = 1;
      existing.last_seen_at = now;
      res.status(403).json({
        ok: false,
        status: 'duplicate',
        bot_handle: BOT_HANDLE,
        bot_link: BOT_LINK,
        masked_device: maskedDevice,
        error: 'This device is already bound to another account.',
      });
      return;
    }

    fallbackBindings.set(saltedDeviceHash, {
      device_hash: saltedDeviceHash,
      primary_tg_id: verified.user.id,
      flagged: 0,
      user_agent_hash: uaHash,
      created_at: existing?.created_at || now,
      last_seen_at: now,
    });

    const user = fallbackUsers.get(verified.user.id) || {
      tg_id: verified.user.id,
      first_name: verified.user.first_name || 'Member',
      username: verified.user.username || null,
      device_verified: false,
      device_epoch: 0,
      device_hash: null,
    };
    user.device_verified = true;
    user.device_epoch = globalDeviceEpoch;
    user.device_hash = saltedDeviceHash;
    fallbackUsers.set(user.tg_id, user);

    res.json({
      ok: true,
      status: 'verified',
      masked_device: maskedDevice,
      device_epoch: globalDeviceEpoch,
      bot_handle: BOT_HANDLE,
      bot_link: BOT_LINK,
    });
    return;
  }

  res.status(502).json({
    ok: false,
    status: 'worker_unreachable',
    bot_handle: BOT_HANDLE,
    bot_link: BOT_LINK,
    error: 'Could not reach the Cloudflare verification Worker. Please retry in a moment.',
  });
});

// Block ALL non-verification routes strictly
api.all('*', (_req: Request, res: Response) => {
  res.status(403).json({
    ok: false,
    bot_handle: BOT_HANDLE,
    bot_link: BOT_LINK,
    error: `This Mini App is strictly a one-time Device Verification gate. Use ${BOT_HANDLE} in Telegram for all actions.`,
  });
});

app.use('/api', api);

async function start() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({ server: { middlewareMode: true }, appType: 'spa' });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) res.sendFile(indexFile);
      else res.status(404).send('Build not found.');
    });
  }
  app.listen(PORT, '0.0.0.0', () => console.log(`${APP_NAME} (${BOT_HANDLE}) Device Gate listening on port ${PORT}`));
}

start().catch((err) => {
  console.error('Server boot failed:', err);
  process.exit(1);
});
