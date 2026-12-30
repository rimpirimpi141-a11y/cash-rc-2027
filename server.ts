import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';

dotenv.config();

const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = (process.env.BOT_TOKEN || '').trim();
const BOT_HANDLE = '@cashrc2027app';
const REFERRAL_BOT_USERNAME = 'CashRC2027Bot';
const DEFAULT_MINI_APP_URL = 'https://cashrc2027.ai.studio';
const MINI_APP_URL = (process.env.MINI_APP_URL || process.env.TMA_URL || DEFAULT_MINI_APP_URL)
  .trim()
  .replace(/\/+$/, '');

function getBotUsername(): string {
  const cleaned = (process.env.BOT_USERNAME || '')
    .trim()
    .replace(/^https?:\/\/(t\.me|telegram\.me)\//i, '')
    .replace(/^@/, '')
    .replace(/[/?#].*$/, '')
    .trim();
  if (
    cleaned &&
    /^[a-zA-Z0-9_]{5,32}$/.test(cleaned) &&
    cleaned.toLowerCase() !== 'cashrc2027app'
  ) {
    return cleaned;
  }
  return REFERRAL_BOT_USERNAME;
}

const BOT_LINK = `https://t.me/${getBotUsername()}`;

const ALLOWED_ORIGINS = new Set<string>([
  'https://cashrc2027.ai.studio',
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

// Ephemeral in-memory state strictly for local preview parity (zero balances, zero wallet endpoints)
const DEVICE_SALT = crypto.randomBytes(32).toString('hex');
let globalDeviceEpoch = 1;
const previewUsers = new Map<number, PreviewUserRec>();
const deviceBindings = new Map<string, DeviceBindingRec>();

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

  if (signals.webdriver === true) {
    return 'Automated browser / webdriver detected';
  }
  if (signals.emulatorHint === true) {
    return 'Emulator environment heuristic triggered';
  }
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

function verifyTelegramInitData(
  initData: string,
  token: string,
  maxAgeSeconds = 86400,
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

function authenticateTelegramRequest(initData: string): {
  ok: boolean;
  httpStatus?: number;
  statusCode?: 'missing_init_data' | 'missing_bot_token' | 'invalid_init_data';
  user?: { id: number; first_name: string; username: string | null };
  error?: string;
} {
  if (!initData) {
    return {
      ok: false,
      httpStatus: 401,
      statusCode: 'missing_init_data',
      error: `Open this verification gate from ${BOT_HANDLE} in Telegram.`,
    };
  }

  if (!BOT_TOKEN) {
    return {
      ok: false,
      httpStatus: 503,
      statusCode: 'missing_bot_token',
      error: 'Verification service is missing BOT_TOKEN in server settings.',
    };
  }

  const verified = verifyTelegramInitData(initData, BOT_TOKEN);
  if (!verified.ok || !verified.user) {
    return {
      ok: false,
      httpStatus: 401,
      statusCode: 'invalid_init_data',
      error: verified.error || 'Telegram session could not be verified. Reopen from the bot.',
    };
  }

  return {
    ok: true,
    user: {
      id: verified.user.id,
      first_name: verified.user.first_name || 'Member',
      username: verified.user.username || null,
    },
  };
}

const app = express();
app.use(express.json({ limit: '256kb' }));

const api = express.Router();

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
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,X-Telegram-Init-Data');
  }
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

api.get('/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    mode: 'device-verification-only',
    bot_handle: BOT_HANDLE,
    bot_username: getBotUsername(),
    bot_link: BOT_LINK,
    referral_base: `${BOT_LINK}?start=ref_`,
    mini_app_url: MINI_APP_URL,
  });
});

api.post('/device/status', (req: Request, res: Response) => {
  const body = (req.body || {}) as { initData?: string };
  const initData = extractInitData(req, body.initData);
  const auth = authenticateTelegramRequest(initData);
  if (!auth.ok || !auth.user) {
    res.status(auth.httpStatus || 401).json({
      ok: false,
      status: auth.statusCode || 'invalid_init_data',
      bot_handle: BOT_HANDLE,
      bot_link: BOT_LINK,
      error: auth.error || 'Unauthorized',
    });
    return;
  }

  let user = previewUsers.get(auth.user.id);
  if (!user) {
    user = {
      tg_id: auth.user.id,
      first_name: auth.user.first_name,
      username: auth.user.username,
      device_verified: false,
      device_epoch: 0,
      device_hash: null,
    };
    previewUsers.set(user.tg_id, user);
  }

  res.json({
    ok: true,
    channels_passed: true,
    already_verified: user.device_verified && user.device_epoch === globalDeviceEpoch,
    device_epoch: globalDeviceEpoch,
    bot_handle: BOT_HANDLE,
    bot_link: BOT_LINK,
    first_name: user.first_name,
  });
});

api.post('/device/verify', (req: Request, res: Response) => {
  const body = (req.body || {}) as { initData?: string } & DeviceSignals;
  const initData = extractInitData(req, body.initData);
  const auth = authenticateTelegramRequest(initData);
  if (!auth.ok || !auth.user) {
    res.status(auth.httpStatus || 401).json({
      ok: false,
      status: auth.statusCode || 'invalid_init_data',
      bot_handle: BOT_HANDLE,
      bot_link: BOT_LINK,
      error: auth.error || 'Invalid Telegram authentication.',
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
    deviceBindings.set(saltedDeviceHash, {
      device_hash: saltedDeviceHash,
      primary_tg_id: auth.user.id,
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

  const existing = deviceBindings.get(saltedDeviceHash);
  if (existing && existing.primary_tg_id !== auth.user.id) {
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

  deviceBindings.set(saltedDeviceHash, {
    device_hash: saltedDeviceHash,
    primary_tg_id: auth.user.id,
    flagged: 0,
    user_agent_hash: uaHash,
    created_at: existing?.created_at || now,
    last_seen_at: now,
  });

  const user = previewUsers.get(auth.user.id) || {
    tg_id: auth.user.id,
    first_name: auth.user.first_name,
    username: auth.user.username,
    device_verified: false,
    device_epoch: 0,
    device_hash: null,
  };
  user.device_verified = true;
  user.device_epoch = globalDeviceEpoch;
  user.device_hash = saltedDeviceHash;
  previewUsers.set(user.tg_id, user);

  res.json({
    ok: true,
    status: 'verified',
    masked_device: maskedDevice,
    device_epoch: globalDeviceEpoch,
    bot_handle: BOT_HANDLE,
    bot_link: BOT_LINK,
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
  app.listen(PORT, '0.0.0.0', () => console.log(`CASH RC 2027 Device Gate listening on port ${PORT}`));
}

start().catch((err) => {
  console.error('Server boot failed:', err);
  process.exit(1);
});
