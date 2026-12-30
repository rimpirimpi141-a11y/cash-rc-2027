import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';

dotenv.config();

const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = process.env.BOT_TOKEN || '';
const BOT_HANDLE = '@cashrc2027app';
const BOT_USERNAME = (process.env.BOT_USERNAME || 'CashRC2027Bot').replace(/^@/, '');
const DEFAULT_MINI_APP_URL = 'https://cashrc2027.ai.studio';
const MINI_APP_URL = (process.env.MINI_APP_URL || process.env.TMA_URL || DEFAULT_MINI_APP_URL).trim().replace(/\/+$/, '');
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
const ADMIN_IDS = new Set(
  (process.env.ADMIN_IDS || '8838351233')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isSafeInteger(n) && n > 0),
);
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

type ForceStage = 'bot_start' | 'app_open';

interface UserRec {
  tg_id: number;
  username: string | null;
  first_name: string | null;
  referrer_id: number | null;
  balance: number;
  pending_penalty: number;
  total_earned: number;
  total_withdrawn: number;
  refer_count: number;
  device_hash: string | null;
  device_verified: number;
  device_verified_at: number | null;
  survey_completed: number;
  is_banned: number;
  joined_at: number;
  updated_at: number;
}

interface ForceChannelRec {
  id: number;
  chat_id: string;
  title: string;
  invite_link: string;
  stage: ForceStage;
  is_active: number;
  bot_is_admin: number;
  last_checked_at: number | null;
  created_at: number;
}

interface ChannelJoinRec {
  id: number;
  tg_id: number;
  chat_id: string;
  joined_at: number;
  left_at: number | null;
  penalty_applied: number;
}

interface DeviceBindingRec {
  device_hash: string;
  primary_tg_id: number;
  flagged: number;
  user_agent_hash: string | null;
  created_at: number;
  last_seen_at: number;
}

interface WithdrawalRec {
  id: number;
  tg_id: number;
  gross_amount: number;
  fee_amount: number;
  net_rc_value: number;
  rc_code: string;
  masked_code: string;
  status: string;
  created_at: number;
}

interface GiftcodeRec {
  code: string;
  reward_amount: number;
  max_claims: number;
  claimed_count: number;
  expires_at: number | null;
  is_active: number;
}

function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function signPreviewToken(tgId: number): string {
  const payload = `${tgId}.${Date.now()}`;
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

function verifyPreviewToken(token: string): number | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const payload = `${parts[0]}.${parts[1]}`;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
  if (parts[2].length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(parts[2]), Buffer.from(expected))) return null;
  const tgId = Number(parts[0]);
  return Number.isSafeInteger(tgId) && tgId > 0 ? tgId : null;
}

function verifyTelegramInitData(
  initData: string,
  token: string,
): { ok: boolean; user?: { id: number; first_name?: string; username?: string }; error?: string } {
  if (!initData || !token) return { ok: false, error: 'Missing initData or BOT_TOKEN' };
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash || !/^[a-fA-F0-9]{64}$/.test(hash)) return { ok: false, error: 'Invalid hash' };
  const pairs: string[] = [];
  params.forEach((v, k) => {
    if (k !== 'hash') pairs.push(`${k}=${v}`);
  });
  pairs.sort();
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  const computed = crypto.createHmac('sha256', secretKey).update(pairs.join('\n')).digest('hex');
  if (!crypto.timingSafeEqual(Buffer.from(computed), Buffer.from(hash.toLowerCase()))) {
    return { ok: false, error: 'HMAC signature mismatch' };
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

// In-memory preview state mirroring D1 schema (migrations/0001_init.sql)
const now0 = Date.now();
const settings = {
  signup_bonus: 3,
  refer_bonus: 4,
  bonus_amount: 1,
  bonus_cooldown_hours: 24,
  min_withdraw: 10,
  withdraw_amount: 10,
  withdraw_fee: 0,
  net_rc_value: 10,
  leave_penalty: 1,
  leave_window_hours: 30,
  device_verify_enabled: true,
  total_funds: 650,
  maintenance_mode: false,
};

const users = new Map<number, UserRec>();
const deviceBindings = new Map<string, DeviceBindingRec>();
const forceChannels: ForceChannelRec[] = [];
const channelJoins: ChannelJoinRec[] = [];
const withdrawals: WithdrawalRec[] = [];
const giftcodes = new Map<string, GiftcodeRec>();
const giftcodeClaims = new Set<string>();
const surveyResponses = new Map<number, { q1: string; q2: string; q3: string; q4: string; q5: string; completed_at: number }>();
const bonusLastClaim = new Map<number, number>();
const signupBonusGranted = new Set<number>();

let nextChId = 1;
let nextJoinId = 1;
let nextWithdrawalId = 1;

function seedPreview() {
  const memberSeeds: Array<[number, string, string, number, number, number, number]> = [
    [8838351233, 'cashrc_member', 'Aarav', 14, 24, 10, 4],
    [701204118, 'arjun_k', 'Arjun', 12, 22, 10, 5],
    [702819442, 'priya_dev', 'Priya', 10, 20, 10, 4],
    [703991205, 'rohan_x', 'Rohan', 8, 18, 10, 3],
    [704112890, 'neha_s', 'Neha', 7, 7, 0, 1],
  ];

  for (const [tg_id, username, first_name, balance, total_earned, total_withdrawn, refer_count] of memberSeeds) {
    users.set(tg_id, {
      tg_id,
      username,
      first_name,
      referrer_id: tg_id === 8838351233 ? null : 8838351233,
      balance,
      pending_penalty: 0,
      total_earned,
      total_withdrawn,
      refer_count,
      device_hash: tg_id === 8838351233 ? null : sha256Hex(`seed-device-${tg_id}`),
      device_verified: tg_id === 8838351233 ? 0 : 1,
      device_verified_at: tg_id === 8838351233 ? null : now0 - 86400 * 1000 * 2,
      survey_completed: tg_id === 8838351233 ? 0 : 1,
      is_banned: 0,
      joined_at: now0 - 86400 * 1000 * 5,
      updated_at: now0,
    });
    signupBonusGranted.add(tg_id);
  }

  forceChannels.push(
    {
      id: nextChId++,
      chat_id: '@cashrc2027_updates',
      title: 'CASH RC 2027 Official',
      invite_link: 'https://t.me/cashrc2027_updates',
      stage: 'app_open',
      is_active: 1,
      bot_is_admin: 1,
      last_checked_at: now0,
      created_at: now0 - 86400 * 1000 * 7,
    },
    {
      id: nextChId++,
      chat_id: '@cashrc2027_drops',
      title: 'Daily Gift Code Drops',
      invite_link: 'https://t.me/cashrc2027_drops',
      stage: 'app_open',
      is_active: 1,
      bot_is_admin: 1,
      last_checked_at: now0,
      created_at: now0 - 86400 * 1000 * 7,
    },
  );

  withdrawals.push({
    id: nextWithdrawalId++,
    tg_id: 8838351233,
    gross_amount: 10,
    fee_amount: 0,
    net_rc_value: 10,
    rc_code: 'PLAY-2027-1A8Z-27828',
    masked_code: '***27828',
    status: 'approved',
    created_at: now0 - 86400 * 1000 * 2,
  });

  giftcodes.set('NEWYEAR2027', {
    code: 'NEWYEAR2027',
    reward_amount: 5,
    max_claims: 100,
    claimed_count: 14,
    expires_at: now0 + 86400 * 1000 * 30,
    is_active: 1,
  });
  giftcodes.set('LAUNCH3', {
    code: 'LAUNCH3',
    reward_amount: 3,
    max_claims: 50,
    claimed_count: 9,
    expires_at: now0 + 86400 * 1000 * 15,
    is_active: 1,
  });
}

seedPreview();

function getMissingAppOpenChannels(tgId: number): ForceChannelRec[] {
  return forceChannels
    .filter((c) => c.stage === 'app_open' && c.is_active === 1 && c.bot_is_admin === 1)
    .filter((ch) => !channelJoins.some((j) => j.tg_id === tgId && j.chat_id === ch.chat_id && j.left_at === null));
}

function getBonusStatus(tgId: number) {
  const last = bonusLastClaim.get(tgId) || 0;
  const nextAvailableAt = last > 0 ? last + settings.bonus_cooldown_hours * 3600 * 1000 : 0;
  return {
    canClaim: Date.now() >= nextAvailableAt,
    amount: settings.bonus_amount,
    cooldownHours: settings.bonus_cooldown_hours,
    nextAvailableAt,
  };
}

function creditWithPenalty(user: UserRec, gross: number) {
  const settled = Math.min(user.pending_penalty, gross);
  const netAdded = gross - settled;
  user.pending_penalty = Math.max(0, user.pending_penalty - settled);
  user.balance += netAdded;
  user.total_earned += netAdded;
  user.updated_at = Date.now();
  return { netAdded, settled };
}

interface AuthedRequest extends Request {
  tgId?: number;
}

const app = express();
app.use(express.json({ limit: '1mb' }));

const api = express.Router();

api.use((req: Request, res: Response, next: NextFunction) => {
  const origin = req.headers.origin;
  if (origin && (ALLOWED_ORIGINS.has(origin) || origin === `http://${req.headers.host}` || origin === `https://${req.headers.host}`)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-Telegram-Init-Data');
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

api.get('/health', (_req, res) => {
  res.json({
    ok: true,
    runtime: 'node-preview-d1-parity',
    bot_handle: BOT_HANDLE,
    mini_app_url: MINI_APP_URL,
  });
});

api.post('/auth/verify', (req: Request, res: Response) => {
  const { initData, deviceFingerprint, previewTgId, previewName } = (req.body || {}) as {
    initData?: string;
    deviceFingerprint?: string;
    previewTgId?: number;
    previewName?: string;
  };

  let tgId: number;
  let firstName = 'Member';
  let username: string | null = null;

  if (initData && BOT_TOKEN) {
    const v = verifyTelegramInitData(initData, BOT_TOKEN);
    if (!v.ok || !v.user) {
      res.status(401).json({ ok: false, error: v.error || 'Invalid Telegram initData' });
      return;
    }
    tgId = v.user.id;
    firstName = v.user.first_name || 'Member';
    username = v.user.username || null;
  } else {
    const candidate = Number(previewTgId || 8838351233);
    tgId = Number.isSafeInteger(candidate) && candidate > 0 ? candidate : 8838351233;
    firstName = previewName?.trim() || (tgId === 8838351233 ? 'Aarav' : `Player ${String(tgId).slice(-4)}`);
    username = tgId === 8838351233 ? 'cashrc_member' : `member_${String(tgId).slice(-4)}`;
  }

  let user = users.get(tgId);
  const now = Date.now();
  if (!user) {
    user = {
      tg_id: tgId,
      username,
      first_name: firstName,
      referrer_id: null,
      balance: 0,
      pending_penalty: 0,
      total_earned: 0,
      total_withdrawn: 0,
      refer_count: 0,
      device_hash: null,
      device_verified: 0,
      device_verified_at: null,
      survey_completed: 0,
      is_banned: 0,
      joined_at: now,
      updated_at: now,
    };
    users.set(tgId, user);
  } else if (user.is_banned) {
    res.status(403).json({ ok: false, error: 'Account is suspended' });
    return;
  }

  const missingChannels = getMissingAppOpenChannels(tgId);
  const channelsPassed = missingChannels.length === 0;

  let deviceStatus: { ok: boolean; status: string; error?: string } = {
    ok: !settings.device_verify_enabled || Boolean(user.device_verified),
    status: user.device_verified ? 'verified' : 'pending',
  };

  if (deviceFingerprint && deviceFingerprint.trim().length >= 8) {
    const hash = sha256Hex(deviceFingerprint.trim());
    const existing = deviceBindings.get(hash);
    if (existing && existing.primary_tg_id !== tgId) {
      existing.flagged = 1;
      existing.last_seen_at = now;
      deviceStatus = { ok: false, status: 'flagged', error: 'This device is already linked to another account.' };
    } else {
      deviceBindings.set(hash, {
        device_hash: hash,
        primary_tg_id: tgId,
        flagged: 0,
        user_agent_hash: sha256Hex(String(req.headers['user-agent'] || 'unknown')),
        created_at: existing?.created_at || now,
        last_seen_at: now,
      });
      user.device_hash = hash;
      user.device_verified = 1;
      user.device_verified_at = now;
      deviceStatus = { ok: true, status: 'verified' };
      if (channelsPassed && !signupBonusGranted.has(user.tg_id)) {
        signupBonusGranted.add(user.tg_id);
        creditWithPenalty(user, settings.signup_bonus);
      }
    }
  }

  res.json({
    ok: true,
    session_token: signPreviewToken(tgId),
    user: {
      tg_id: user.tg_id,
      username: user.username,
      first_name: user.first_name,
      balance: user.balance,
      pending_penalty: user.pending_penalty,
      total_earned: user.total_earned,
      total_withdrawn: user.total_withdrawn,
      refer_count: user.refer_count,
      device_verified: Boolean(user.device_verified),
      survey_completed: Boolean(user.survey_completed),
      refer_link: `https://t.me/${BOT_USERNAME}?start=ref_${user.tg_id}`,
    },
    gate: {
      channels_passed: channelsPassed,
      missing_channels: missingChannels,
      device_verify_enabled: settings.device_verify_enabled,
      device_verified: deviceStatus.ok,
      device_status: deviceStatus.status,
      device_error: deviceStatus.error,
    },
  });
});

api.use((req: AuthedRequest, res: Response, next: NextFunction) => {
  const initData = String(req.headers['x-telegram-init-data'] || '');
  const authHeader = String(req.headers.authorization || '');
  let tgId: number | null = null;
  if (initData && BOT_TOKEN) {
    const v = verifyTelegramInitData(initData, BOT_TOKEN);
    if (v.ok && v.user) tgId = v.user.id;
  } else if (authHeader.startsWith('Bearer ')) {
    tgId = verifyPreviewToken(authHeader.slice(7));
  }
  if (!tgId) {
    res.status(401).json({ ok: false, error: 'Unauthorized session' });
    return;
  }
  const user = users.get(tgId);
  if (!user || user.is_banned) {
    res.status(403).json({ ok: false, error: 'Account unavailable' });
    return;
  }
  req.tgId = tgId;
  next();
});

api.get('/me', (req: AuthedRequest, res: Response) => {
  const user = users.get(req.tgId!)!;
  const missing = getMissingAppOpenChannels(user.tg_id);
  res.json({
    ok: true,
    user: {
      tg_id: user.tg_id,
      username: user.username,
      first_name: user.first_name,
      balance: user.balance,
      pending_penalty: user.pending_penalty,
      total_earned: user.total_earned,
      total_withdrawn: user.total_withdrawn,
      refer_count: user.refer_count,
      device_verified: Boolean(user.device_verified),
      survey_completed: Boolean(user.survey_completed),
      joined_at: user.joined_at,
      refer_link: `https://t.me/${BOT_USERNAME}?start=ref_${user.tg_id}`,
    },
    config: {
      ...settings,
      bot_handle: BOT_HANDLE,
    },
    bonus: getBonusStatus(user.tg_id),
    gate: {
      channels_passed: missing.length === 0,
      missing_channels: missing,
      device_verified: !settings.device_verify_enabled || Boolean(user.device_verified),
    },
    survey: surveyResponses.get(user.tg_id) || null,
    withdrawals: withdrawals.filter((w) => w.tg_id === user.tg_id).sort((a, b) => b.id - a.id),
  });
});

api.post('/channels/verify', (req: AuthedRequest, res: Response) => {
  const tgId = req.tgId!;
  const { joinChatId, confirmAll } = (req.body || {}) as { joinChatId?: string; confirmAll?: boolean };
  const now = Date.now();
  if (confirmAll) {
    for (const ch of forceChannels.filter((c) => c.stage === 'app_open' && c.is_active === 1)) {
      const ex = channelJoins.find((j) => j.tg_id === tgId && j.chat_id === ch.chat_id);
      if (ex) ex.left_at = null;
      else channelJoins.push({ id: nextJoinId++, tg_id: tgId, chat_id: ch.chat_id, joined_at: now, left_at: null, penalty_applied: 0 });
    }
  } else if (joinChatId) {
    const ex = channelJoins.find((j) => j.tg_id === tgId && j.chat_id === joinChatId);
    if (ex) ex.left_at = null;
    else channelJoins.push({ id: nextJoinId++, tg_id: tgId, chat_id: joinChatId, joined_at: now, left_at: null, penalty_applied: 0 });
  }
  const missing = getMissingAppOpenChannels(tgId);
  res.json({ ok: true, passed: missing.length === 0, missing_channels: missing });
});

api.post('/bonus/claim', (req: AuthedRequest, res: Response) => {
  const user = users.get(req.tgId!)!;
  if (settings.device_verify_enabled && !user.device_verified) {
    res.status(400).json({ ok: false, error: 'Complete Device Shield verification first.' });
    return;
  }
  const status = getBonusStatus(user.tg_id);
  if (!status.canClaim) {
    res.status(400).json({ ok: false, error: 'Daily bonus is currently on cooldown.' });
    return;
  }
  const now = Date.now();
  bonusLastClaim.set(user.tg_id, now);
  const { netAdded, settled } = creditWithPenalty(user, settings.bonus_amount);
  res.json({
    ok: true,
    reward: netAdded,
    penaltySettled: settled,
    newBalance: user.balance,
    nextAvailableAt: now + settings.bonus_cooldown_hours * 3600 * 1000,
  });
});

api.post('/survey', (req: AuthedRequest, res: Response) => {
  const tgId = req.tgId!;
  const body = (req.body || {}) as Record<string, string>;
  const clean = (v?: string) => String(v || '').trim().slice(0, 240);
  surveyResponses.set(tgId, {
    q1: clean(body.q1),
    q2: clean(body.q2),
    q3: clean(body.q3),
    q4: clean(body.q4),
    q5: clean(body.q5),
    completed_at: Date.now(),
  });
  const user = users.get(tgId)!;
  user.survey_completed = 1;
  res.json({ ok: true });
});

api.post('/withdraw', (req: AuthedRequest, res: Response) => {
  const user = users.get(req.tgId!)!;
  if (settings.maintenance_mode) {
    res.status(400).json({ ok: false, error: 'Withdrawals are paused for maintenance.' });
    return;
  }
  if (settings.device_verify_enabled && !user.device_verified) {
    res.status(400).json({ ok: false, error: 'Complete Device Shield verification first.' });
    return;
  }
  if (user.balance < settings.min_withdraw || user.balance < settings.withdraw_amount) {
    res.status(400).json({ ok: false, error: `Minimum withdrawal balance is ₹${settings.withdraw_amount}.` });
    return;
  }
  if (settings.total_funds < settings.net_rc_value) {
    res.status(400).json({ ok: false, error: 'Live Funds pool is temporarily low.' });
    return;
  }

  user.balance -= settings.withdraw_amount;
  user.total_withdrawn += settings.withdraw_amount;
  settings.total_funds = Math.max(0, settings.total_funds - settings.net_rc_value);

  const w: WithdrawalRec = {
    id: nextWithdrawalId++,
    tg_id: user.tg_id,
    gross_amount: settings.withdraw_amount,
    fee_amount: settings.withdraw_fee,
    net_rc_value: settings.net_rc_value,
    rc_code: 'PENDING',
    masked_code: 'PENDING',
    status: 'pending',
    created_at: Date.now(),
  };
  withdrawals.push(w);
  res.json({ ok: true, withdrawal: w, newBalance: user.balance, totalFunds: settings.total_funds });
});

api.post('/giftcode/redeem', (req: AuthedRequest, res: Response) => {
  const user = users.get(req.tgId!)!;
  const code = String(req.body?.code || '').trim().toUpperCase();
  const gift = giftcodes.get(code);
  if (!gift || !gift.is_active) {
    res.status(400).json({ ok: false, error: 'Gift code is invalid or inactive' });
    return;
  }
  const key = `${code}:${user.tg_id}`;
  if (giftcodeClaims.has(key)) {
    res.status(400).json({ ok: false, error: 'You already redeemed this gift code' });
    return;
  }
  if (gift.claimed_count >= gift.max_claims) {
    res.status(400).json({ ok: false, error: 'Gift code claim limit reached' });
    return;
  }
  gift.claimed_count += 1;
  giftcodeClaims.add(key);
  const { netAdded, settled } = creditWithPenalty(user, gift.reward_amount);
  res.json({ ok: true, reward: netAdded, penaltySettled: settled, newBalance: user.balance });
});

api.get('/refer', (req: AuthedRequest, res: Response) => {
  const user = users.get(req.tgId!)!;
  res.json({
    ok: true,
    refer_link: `https://t.me/${BOT_USERNAME}?start=ref_${user.tg_id}`,
    refer_count: user.refer_count,
    refer_bonus: settings.refer_bonus,
    leave_penalty: settings.leave_penalty,
    leave_window_hours: settings.leave_window_hours,
    referrals: Array.from(users.values())
      .filter((u) => u.referrer_id === user.tg_id)
      .map((u) => ({
        tg_id: u.tg_id,
        first_name: u.first_name,
        username: u.username,
        joined_at: u.joined_at,
        device_verified: Boolean(u.device_verified),
      })),
  });
});

api.get('/leaderboard', (_req, res: Response) => {
  res.json({
    ok: true,
    leaderboard: Array.from(users.values())
      .filter((u) => !u.is_banned)
      .sort((a, b) => b.refer_count - a.refer_count || b.total_earned - a.total_earned)
      .slice(0, 15)
      .map((u) => ({
        tg_id: u.tg_id,
        first_name: u.first_name,
        username: u.username,
        refer_count: u.refer_count,
        total_earned: u.total_earned,
      })),
  });
});

// Guard unused ADMIN_IDS constant intentionally for parity
void ADMIN_IDS;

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
  app.listen(PORT, '0.0.0.0', () => console.log(`CASH RC 2027 running at http://localhost:${PORT}`));
}

start().catch((err) => {
  console.error('Server boot failed:', err);
  process.exit(1);
});
