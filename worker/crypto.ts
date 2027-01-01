// Web Crypto API helpers for Cloudflare Workers (no Node crypto dependency required)

export interface TelegramInitUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
}

export interface VerifiedInitData {
  ok: boolean;
  user?: TelegramInitUser;
  startParam?: string;
  authDate?: number;
  error?: string;
}

const encoder = new TextEncoder();

function toHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function timingSafeEqualText(a: string, b: string): boolean {
  const bytesA = encoder.encode(a);
  const bytesB = encoder.encode(b);
  const len = Math.max(bytesA.length, bytesB.length);
  let diff = bytesA.length ^ bytesB.length;
  for (let i = 0; i < len; i++) {
    diff |= (bytesA[i] ?? 0) ^ (bytesB[i] ?? 0);
  }
  return diff === 0;
}

/**
 * Redacts bot tokens, raw SHA-256 hex hashes, and voucher-like codes from logs and error strings.
 */
export function redactSensitive(input: unknown): string {
  const raw = input instanceof Error ? input.message : String(input ?? '');
  return raw
    .replace(/bot\d{5,}:[A-Za-z0-9_-]{20,}/g, 'bot[REDACTED]')
    .replace(/\b\d{5,}:[A-Za-z0-9_-]{25,}\b/g, '[TOKEN_REDACTED]')
    .replace(/\b[a-fA-F0-9]{64}\b/g, (h) => `***${h.slice(-6)}`)
    .replace(/\b[A-Z0-9]{4}(?:-[A-Z0-9]{4}){2,}\b/g, (code) => `***${code.slice(-4)}`);
}

async function hmacSha256(keyBytes: BufferSource, data: string): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return crypto.subtle.sign('HMAC', key, encoder.encode(data));
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(input));
  return toHex(digest);
}

/**
 * Validates Telegram WebApp initData using HMAC-SHA256 per Telegram Bot API spec:
 * secret_key = HMAC-SHA256("WebAppData", bot_token)
 * calculated_hash = HMAC-SHA256(secret_key, data_check_string)
 */
export async function verifyTelegramInitData(
  initData: string,
  botToken: string,
  maxAgeSeconds = 3600,
): Promise<VerifiedInitData> {
  if (!initData || typeof initData !== 'string') {
    return { ok: false, error: 'Missing initData' };
  }
  const cleanToken = (botToken || '').trim();
  if (!cleanToken) {
    return { ok: false, error: 'BOT_TOKEN is not configured on Worker' };
  }

  const normalized = initData.trim().replace(/^[?#]+/, '');
  const params = new URLSearchParams(normalized);
  const hash = params.get('hash');
  if (!hash || !/^[a-fA-F0-9]{64}$/.test(hash)) {
    return { ok: false, error: 'Invalid or missing initData signature' };
  }

  const pairs: string[] = [];
  params.forEach((value, key) => {
    if (key !== 'hash') {
      pairs.push(`${key}=${value}`);
    }
  });
  pairs.sort();
  const dataCheckString = pairs.join('\n');

  const secretKey = await hmacSha256(encoder.encode('WebAppData'), cleanToken);
  const computed = toHex(await hmacSha256(secretKey, dataCheckString));

  if (!timingSafeEqualHex(computed.toLowerCase(), hash.toLowerCase())) {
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

  const userRaw = params.get('user');
  if (!userRaw) {
    return { ok: false, error: 'Missing user payload in initData' };
  }

  let user: TelegramInitUser;
  try {
    user = JSON.parse(userRaw) as TelegramInitUser;
  } catch {
    return { ok: false, error: 'Malformed user JSON in initData' };
  }

  if (!user || !Number.isSafeInteger(user.id) || user.id <= 0) {
    return { ok: false, error: 'Invalid Telegram user ID' };
  }

  return {
    ok: true,
    user,
    startParam: params.get('start_param') || undefined,
    authDate: authDateRaw,
  };
}

/**
 * Masks Play Store redeem code as "***" + last 5 characters (e.g. ***27828).
 */
export function maskRcCode(code: string): string {
  const cleaned = code.trim();
  if (cleaned.length <= 5) return `***${cleaned}`;
  return `***${cleaned.slice(-5)}`;
}

/**
 * Masks device hash / fingerprint ID as "***" + last 6 characters (e.g. ***9f3a1c).
 */
export function maskDeviceHash(hash: string): string {
  const cleaned = hash.trim();
  if (cleaned.length <= 6) return `***${cleaned}`;
  return `***${cleaned.slice(-6)}`;
}

/**
 * Generates a synthetic valid initData string for the internal self-test check.
 */
export async function signTestInitData(user: TelegramInitUser, botToken: string): Promise<string> {
  const authDate = Math.floor(Date.now() / 1000);
  const params = new URLSearchParams();
  params.set('auth_date', String(authDate));
  params.set('query_id', 'SELF_TEST_QUERY');
  params.set('user', JSON.stringify(user));

  const pairs: string[] = [];
  params.forEach((value, key) => pairs.push(`${key}=${value}`));
  pairs.sort();
  const dataCheckString = pairs.join('\n');

  const secretKey = await hmacSha256(encoder.encode('WebAppData'), botToken);
  const hash = toHex(await hmacSha256(secretKey, dataCheckString));
  params.set('hash', hash);
  return params.toString();
}

export function isSafeExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'tg:';
  } catch {
    return false;
  }
}
