import { Bot, InlineKeyboard, Keyboard } from 'grammy';
import { isSafeExternalUrl } from './crypto';
import {
  checkBotAdminInChannel,
  creditVerifiedSignupAndReferral,
  executeAtomicWithdrawal,
  getActiveChannels,
  getSettings,
  getUser,
  handleChannelLeavePenalty,
  logAudit,
  redeemGiftcode,
  runDeepSelfTest,
  sendLogChannelEvent,
  setSetting,
  upsertUserProfile,
  verifyUserForceChannels,
} from './db';
import { EMOJI_IDS, escapeHtml, isTelegramEntityError, stripTelegramHtml, tgBanner, tgEmoji } from './emojis';
import { getMiniAppUrl, isAdminId, type Env, type ForceChannelRow, type ForceChannelStage } from './types';

function userMainReplyKeyboard(env: Env, tgId: number): Keyboard {
  const kb = new Keyboard()
    .text('My Vault')
    .text('Withdrawal')
    .row()
    .text('Refer')
    .text('Giftcode')
    .row()
    .text('Leaderboard')
    .text('Bot Stats');
  if (isAdminId(tgId, env)) {
    kb.row().text('Admin Panel');
  }
  return kb.resized();
}

function buildForceJoinKeyboard(channels: ForceChannelRow[], tmaUrl?: string): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (const ch of channels) {
    if (isSafeExternalUrl(ch.invite_link)) {
      kb.url(`Join ${ch.title}`, ch.invite_link).row();
    }
  }
  kb.text('Verify Membership', 'verify_bot_start');
  if (tmaUrl && isSafeExternalUrl(tmaUrl)) {
    kb.row().webApp('Open CASH RC 2027 App', tmaUrl);
  }
  return kb;
}

function buildMiniAppShortcutKeyboard(env: Env, tgId: number): InlineKeyboard {
  const kb = new InlineKeyboard();
  const miniAppUrl = getMiniAppUrl(env);
  if (isSafeExternalUrl(miniAppUrl)) {
    kb.webApp('Launch CASH RC 2027', miniAppUrl).row();
  }
  kb.text('My Vault', 'panel_vault').text('Refer', 'panel_refer').row();
  kb.text('Withdraw', 'panel_withdraw').text('Leaderboard', 'panel_leaderboard');
  if (isAdminId(tgId, env)) {
    kb.row().text('Admin Panel', 'admin_home');
  }
  return kb;
}

export async function syncMiniAppMenuButton(env: Env): Promise<{ ok: boolean; url: string }> {
  const url = getMiniAppUrl(env);
  if (!env.BOT_TOKEN || !isSafeExternalUrl(url)) return { ok: false, url };
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/setChatMenuButton`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        menu_button: {
          type: 'web_app',
          text: 'CASH RC 2027',
          web_app: { url },
        },
      }),
    });
    return { ok: res.ok, url };
  } catch {
    return { ok: false, url };
  }
}

function buildAdminKeyboard(deviceVerifyEnabled: boolean): InlineKeyboard {
  return new InlineKeyboard()
    .text('Stats Overview', 'admin_stats')
    .text('Sync Channels', 'admin_sync_channels')
    .row()
    .text('Force Channels', 'admin_channels')
    .text(`Device Verify: ${deviceVerifyEnabled ? 'ON' : 'OFF'}`, 'admin_toggle_device')
    .row()
    .text('Stock & Codes', 'admin_stock')
    .text('Test Full Bot', 'admin_selftest')
    .row()
    .text('Broadcast Queue', 'admin_broadcast_info')
    .text('Admin Help', 'admin_help');
}

export function createBot(env: Env): Bot {
  const bot = new Bot(env.BOT_TOKEN);

  // Automatic plain-text fallback if Telegram rejects any HTML / custom-emoji entity
  bot.api.config.use(async (prev, method, payload, signal) => {
    const res = await prev(method, payload, signal);
    if (
      !res.ok &&
      res.error_code === 400 &&
      (method === 'sendMessage' || method === 'editMessageText') &&
      typeof res.description === 'string' &&
      isTelegramEntityError(res.description)
    ) {
      console.warn(`[bot] ${method} entity error (${res.description}); retrying as plain text.`);
      const plainPayload = { ...(payload as Record<string, unknown>) };
      delete plainPayload.parse_mode;
      if (typeof plainPayload.text === 'string') {
        plainPayload.text = stripTelegramHtml(plainPayload.text);
      }
      return prev(method, plainPayload as typeof payload, signal);
    }
    return res;
  });

  // Track real-time channel joins and strict 30-hour referral leave penalties
  bot.on('chat_member', async (ctx) => {
    const update = ctx.chatMember;
    const chatId = String(update.chat.id);
    const tgId = update.new_chat_member.user.id;
    const prevStatus = update.old_chat_member.status;
    const nextStatus = update.new_chat_member.status;

    const active = await getActiveChannels(env.DB);
    const isManaged = active.some(
      (c) => c.chat_id === chatId || (update.chat.username && c.chat_id === `@${update.chat.username}`),
    );
    if (!isManaged) return;

    const canonicalChatId =
      active.find((c) => c.chat_id === chatId || (update.chat.username && c.chat_id === `@${update.chat.username}`))
        ?.chat_id ?? chatId;

    const joinedNow =
      (prevStatus === 'left' || prevStatus === 'kicked') &&
      (nextStatus === 'member' || nextStatus === 'administrator' || nextStatus === 'creator' || nextStatus === 'restricted');

    const leftNow =
      (prevStatus === 'member' || prevStatus === 'administrator' || prevStatus === 'creator' || prevStatus === 'restricted') &&
      (nextStatus === 'left' || nextStatus === 'kicked');

    if (joinedNow) {
      await env.DB
        .prepare(
          `INSERT INTO channel_joins (tg_id, chat_id, joined_at, left_at, penalty_applied)
           VALUES (?, ?, ?, NULL, 0)
           ON CONFLICT(tg_id, chat_id) DO UPDATE SET left_at = NULL`,
        )
        .bind(tgId, canonicalChatId, Date.now())
        .run()
        .catch(() => undefined);
    } else if (leftNow) {
      await handleChannelLeavePenalty(env, tgId, canonicalChatId);
    }
  });

  // /start [ref_<tg_id>]
  bot.command('start', async (ctx) => {
    const from = ctx.from;
    if (!from) return;

    const payload = ctx.match?.trim() || '';
    let referrerId: number | null = null;
    if (payload.startsWith('ref_')) {
      const parsed = Number(payload.slice(4));
      if (Number.isSafeInteger(parsed) && parsed > 0 && parsed !== from.id) {
        referrerId = parsed;
      }
    }

    const { user } = await upsertUserProfile(env.DB, {
      tg_id: from.id,
      username: from.username,
      first_name: from.first_name,
      referrer_id: referrerId,
    });

    if (user.is_banned) {
      await ctx.reply(
        `${tgEmoji(EMOJI_IDS.errorCross)} <b>Account Suspended</b>\n` +
          `Access to CASH RC 2027 is restricted for this account.`,
        { parse_mode: 'HTML' },
      );
      return;
    }

    const gate = await verifyUserForceChannels(env, from.id, 'bot_start');
    if (!gate.passed) {
      const listHtml = gate.missing
        .map((c, idx) => `${idx + 1}. ${tgEmoji(EMOJI_IDS.telegram)} <b>${escapeHtml(c.title)}</b>`)
        .join('\n');

      await ctx.reply(
        `${tgBanner()} <b>CASH RC 2027</b>\n\n` +
          `${tgEmoji(EMOJI_IDS.warningTriangle)} Join the required channels below to unlock your vault and Mini App access:\n\n` +
          `${listHtml}\n\n` +
          `${tgEmoji(EMOJI_IDS.tap)} After joining all channels, press <b>Verify Membership</b>.`,
        {
          parse_mode: 'HTML',
          reply_markup: buildForceJoinKeyboard(gate.missing, getMiniAppUrl(env)),
        },
      );
      return;
    }

    const credited = await creditVerifiedSignupAndReferral(env, from.id);
    const freshUser = (await getUser(env.DB, from.id))!;

    const welcomeExtra = credited.signupCredited
      ? `\n${tgEmoji(EMOJI_IDS.gift)} Welcome signup bonus credited: <b>INR 3</b>`
      : '';

    await ctx.reply(
      `${tgBanner()} <b>Welcome to CASH RC 2027</b>\n` +
        `${tgEmoji(EMOJI_IDS.verifiedGreen)} Channels verified for <b>${escapeHtml(from.first_name || 'Member')}</b>` +
        `${welcomeExtra}\n\n` +
        `${tgEmoji(EMOJI_IDS.balance)} Vault Balance: <b>INR ${freshUser.balance}</b>\n` +
        `${tgEmoji(EMOJI_IDS.referChain)} Referrals: <b>${freshUser.refer_count}</b>\n` +
        `${tgEmoji(EMOJI_IDS.bolt)} Open the Mini App below to complete device verification and access the 2027 dashboard.`,
      {
        parse_mode: 'HTML',
        reply_markup: userMainReplyKeyboard(env, from.id),
      },
    );

    await ctx.reply(
      `${tgEmoji(EMOJI_IDS.fire)} <b>Quick Access</b>`,
      {
        parse_mode: 'HTML',
        reply_markup: buildMiniAppShortcutKeyboard(env, from.id),
      },
    );
  });

  // Callback: verify bot_start channels
  bot.callbackQuery('verify_bot_start', async (ctx) => {
    const from = ctx.from;
    const gate = await verifyUserForceChannels(env, from.id, 'bot_start');
    if (!gate.passed) {
      await ctx.answerCallbackQuery({
        text: `Please join ${gate.missing.length} remaining channel(s) first.`,
        show_alert: true,
      });
      return;
    }

    const credited = await creditVerifiedSignupAndReferral(env, from.id);
    const user = await getUser(env.DB, from.id);
    await ctx.answerCallbackQuery({ text: 'Verified!' });
    await ctx.editMessageText(
      `${tgBanner()} <b>Verification Complete</b>\n` +
        `${tgEmoji(EMOJI_IDS.verifiedGreen)} All required channels confirmed.\n` +
        (credited.signupCredited
          ? `${tgEmoji(EMOJI_IDS.gift)} Signup bonus credited: <b>INR 3</b>\n`
          : '') +
        `${tgEmoji(EMOJI_IDS.balance)} Current Balance: <b>INR ${user?.balance ?? 0}</b>\n\n` +
        `${tgEmoji(EMOJI_IDS.tap)} Launch the Mini App below to complete device verification.`,
      {
        parse_mode: 'HTML',
        reply_markup: buildMiniAppShortcutKeyboard(env, from.id),
      },
    );
  });

  // Shared gate guard for user actions
  async function ensureGate(tgId: number, replyFn: (text: string, markup?: InlineKeyboard) => Promise<unknown>): Promise<boolean> {
    const user = await getUser(env.DB, tgId);
    if (!user || user.is_banned) {
      await replyFn(`${tgEmoji(EMOJI_IDS.errorCross)} Access denied. Send /start first.`);
      return false;
    }
    const gate = await verifyUserForceChannels(env, tgId, 'bot_start');
    if (!gate.passed) {
      await replyFn(
        `${tgEmoji(EMOJI_IDS.warningTriangle)} Join all required channels to continue.`,
        buildForceJoinKeyboard(gate.missing, getMiniAppUrl(env)),
      );
      return false;
    }
    return true;
  }

  async function sendVault(tgId: number, replyFn: (text: string, markup?: InlineKeyboard) => Promise<unknown>) {
    if (!(await ensureGate(tgId, replyFn))) return;
    const user = (await getUser(env.DB, tgId))!;
    const settings = await getSettings(env.DB);
    await replyFn(
      `${tgEmoji(EMOJI_IDS.balance)} <b>My Vault</b>\n\n` +
        `${tgEmoji(EMOJI_IDS.cashAlt)} Balance: <b>INR ${user.balance}</b>\n` +
        `${tgEmoji(EMOJI_IDS.hundred)} Total Earned: <b>INR ${user.total_earned}</b>\n` +
        `${tgEmoji(EMOJI_IDS.playStorePrimary)} Total Withdrawn: <b>INR ${user.total_withdrawn}</b>\n` +
        `${tgEmoji(EMOJI_IDS.referChain)} Referrals: <b>${user.refer_count}</b>\n` +
        `${tgEmoji(user.device_verified ? EMOJI_IDS.verifiedGreen : EMOJI_IDS.warningTriangle)} Device Status: <b>${user.device_verified ? 'Verified' : 'Pending in Mini App'}</b>\n` +
        (user.pending_penalty > 0
          ? `${tgEmoji(EMOJI_IDS.alertDouble)} Pending Retention Adjustment: <b>INR ${user.pending_penalty}</b>\n`
          : '') +
        `\n${tgEmoji(EMOJI_IDS.arrow)} Minimum Withdrawal: <b>INR ${settings.min_withdraw}</b>`,
      buildMiniAppShortcutKeyboard(env, tgId),
    );
  }

  async function sendRefer(tgId: number, replyFn: (text: string, markup?: InlineKeyboard) => Promise<unknown>) {
    if (!(await ensureGate(tgId, replyFn))) return;
    const user = (await getUser(env.DB, tgId))!;
    const settings = await getSettings(env.DB);
    const botUsername = env.BOT_USERNAME || 'CashRC2027Bot';
    const refLink = `https://t.me/${botUsername}?start=ref_${tgId}`;
    const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(refLink)}&text=${encodeURIComponent('Join CASH RC 2027 and unlock New Year rewards!')}`;

    const kb = new InlineKeyboard().url('Share Invite Link', shareUrl);
    const miniAppUrl = getMiniAppUrl(env);
    if (isSafeExternalUrl(miniAppUrl)) {
      kb.row().webApp('Open Refer Tab', miniAppUrl);
    }

    await replyFn(
      `${tgEmoji(EMOJI_IDS.referLinkBadge)} <b>Refer and Earn</b>\n\n` +
        `${tgEmoji(EMOJI_IDS.gift)} Reward per verified referral: <b>INR ${settings.refer_bonus}</b>\n` +
        `${tgEmoji(EMOJI_IDS.referChain)} Total Verified Referrals: <b>${user.refer_count}</b>\n` +
        `${tgEmoji(EMOJI_IDS.warningTriangle)} Retention rule: If a referred member leaves a required channel within ${settings.leave_window_hours}h, INR ${settings.leave_penalty} is adjusted.\n\n` +
        `${tgEmoji(EMOJI_IDS.shareArrow)} Your Invite Link:\n<code>${escapeHtml(refLink)}</code>`,
      kb,
    );
  }

  async function sendWithdrawPrompt(tgId: number, replyFn: (text: string, markup?: InlineKeyboard) => Promise<unknown>) {
    if (!(await ensureGate(tgId, replyFn))) return;
    const user = (await getUser(env.DB, tgId))!;
    const settings = await getSettings(env.DB);

    const kb = new InlineKeyboard();
    if (user.balance >= settings.min_withdraw && user.device_verified) {
      kb.text(`Withdraw INR ${settings.min_withdraw}`, 'confirm_withdraw').row();
    }
    const miniAppUrl = getMiniAppUrl(env);
    if (isSafeExternalUrl(miniAppUrl)) {
      kb.webApp('Open Withdraw Tab', miniAppUrl);
    }

    // Fee/tax breakdown intentionally hidden prior to withdrawal placement
    await replyFn(
      `${tgEmoji(EMOJI_IDS.playStorePrimary)} <b>Play Store Withdrawal</b>\n\n` +
        `${tgEmoji(EMOJI_IDS.balance)} Available Balance: <b>INR ${user.balance}</b>\n` +
        `${tgEmoji(EMOJI_IDS.arrow)} Minimum Request: <b>INR ${settings.min_withdraw}</b>\n` +
        `${tgEmoji(user.device_verified ? EMOJI_IDS.verifiedGreen : EMOJI_IDS.warningTriangle)} Device Check: <b>${user.device_verified ? 'Passed' : 'Required in Mini App'}</b>\n\n` +
        `${tgEmoji(EMOJI_IDS.tap)} Place your request when balance reaches INR ${settings.min_withdraw}.`,
      kb,
    );
  }

  async function sendLeaderboard(replyFn: (text: string) => Promise<unknown>) {
    const { results } = await env.DB
      .prepare('SELECT tg_id, first_name, refer_count, total_earned FROM users WHERE is_banned = 0 ORDER BY refer_count DESC, total_earned DESC LIMIT 10')
      .all<{ tg_id: number; first_name: string | null; refer_count: number; total_earned: number }>();

    const rows = (results || []).map(
      (u, idx) =>
        `${idx + 1}. <b>${escapeHtml(u.first_name || `User ${u.tg_id}`)}</b> — ${u.refer_count} refs · INR ${u.total_earned}`,
    );

    await replyFn(
      `${tgEmoji(EMOJI_IDS.hundred)} <b>Top Leaderboard</b>\n\n` +
        (rows.length ? rows.join('\n') : 'No verified members yet.'),
    );
  }

  async function sendStats(replyFn: (text: string) => Promise<unknown>) {
    const settings = await getSettings(env.DB);
    const counts = await env.DB
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM users) AS total_users,
          (SELECT COUNT(*) FROM withdrawals) AS total_withdrawals,
          (SELECT COALESCE(SUM(gross_amount), 0) FROM withdrawals) AS total_paid_gross`,
      )
      .first<{ total_users: number; total_withdrawals: number; total_paid_gross: number }>();

    await replyFn(
      `${tgEmoji(EMOJI_IDS.bell)} <b>CASH RC 2027 Stats</b>\n\n` +
        `${tgEmoji(EMOJI_IDS.verifiedBadge)} Members: <b>${counts?.total_users ?? 0}</b>\n` +
        `${tgEmoji(EMOJI_IDS.playStoreAlt)} Payouts Issued: <b>${counts?.total_withdrawals ?? 0}</b>\n` +
        `${tgEmoji(EMOJI_IDS.balance)} Total Funds Pool: <b>INR ${settings.total_funds}</b>\n` +
        `${tgEmoji(EMOJI_IDS.fire)} Signup Bonus: <b>INR ${settings.signup_bonus}</b> · Refer: <b>INR ${settings.refer_bonus}</b>`,
    );
  }

  // Reply keyboard & command shortcuts
  bot.hears('My Vault', (ctx) => sendVault(ctx.from!.id, (t, m) => ctx.reply(t, { parse_mode: 'HTML', reply_markup: m })));
  bot.hears('Refer', (ctx) => sendRefer(ctx.from!.id, (t, m) => ctx.reply(t, { parse_mode: 'HTML', reply_markup: m })));
  bot.hears('Withdrawal', (ctx) => sendWithdrawPrompt(ctx.from!.id, (t, m) => ctx.reply(t, { parse_mode: 'HTML', reply_markup: m })));
  bot.hears('Leaderboard', (ctx) => sendLeaderboard((t) => ctx.reply(t, { parse_mode: 'HTML' })));
  bot.hears('Bot Stats', (ctx) => sendStats((t) => ctx.reply(t, { parse_mode: 'HTML' })));
  bot.hears('Giftcode', async (ctx) => {
    await ctx.reply(
      `${tgEmoji(EMOJI_IDS.gift)} <b>Redeem Giftcode</b>\n\n` +
        `${tgEmoji(EMOJI_IDS.tap)} Send <code>/gift CODE</code> to redeem instantly, or open the Giftcode tab in the Mini App.`,
      { parse_mode: 'HTML' },
    );
  });

  bot.command('gift', async (ctx) => {
    const code = ctx.match?.trim() || '';
    const res = await redeemGiftcode(env, ctx.from!.id, code);
    if (!res.ok) {
      await ctx.reply(`${tgEmoji(EMOJI_IDS.errorCross)} ${escapeHtml(res.error || 'Invalid giftcode')}`, {
        parse_mode: 'HTML',
      });
      return;
    }
    await ctx.reply(
      `${tgEmoji(EMOJI_IDS.verifiedGreen)} <b>Giftcode Redeemed</b>\n` +
        `${tgEmoji(EMOJI_IDS.balance)} Credited: <b>INR ${res.reward}</b>\n` +
        (res.penaltySettled ? `${tgEmoji(EMOJI_IDS.warningTriangle)} Penalty settled: INR ${res.penaltySettled}\n` : '') +
        `${tgEmoji(EMOJI_IDS.cashAlt)} New Balance: <b>INR ${res.newBalance}</b>`,
      { parse_mode: 'HTML' },
    );
  });

  bot.callbackQuery('panel_vault', async (ctx) => {
    await ctx.answerCallbackQuery();
    await sendVault(ctx.from.id, (t, m) => ctx.reply(t, { parse_mode: 'HTML', reply_markup: m }));
  });
  bot.callbackQuery('panel_refer', async (ctx) => {
    await ctx.answerCallbackQuery();
    await sendRefer(ctx.from.id, (t, m) => ctx.reply(t, { parse_mode: 'HTML', reply_markup: m }));
  });
  bot.callbackQuery('panel_withdraw', async (ctx) => {
    await ctx.answerCallbackQuery();
    await sendWithdrawPrompt(ctx.from.id, (t, m) => ctx.reply(t, { parse_mode: 'HTML', reply_markup: m }));
  });
  bot.callbackQuery('panel_leaderboard', async (ctx) => {
    await ctx.answerCallbackQuery();
    await sendLeaderboard((t) => ctx.reply(t, { parse_mode: 'HTML' }));
  });

  // Atomic withdrawal execution from inline button (reveals receipt breakdown post-claim)
  bot.callbackQuery('confirm_withdraw', async (ctx) => {
    const res = await executeAtomicWithdrawal(env, ctx.from.id);
    if (!res.ok || !res.withdrawal) {
      await ctx.answerCallbackQuery({ text: res.error || 'Withdrawal failed', show_alert: true });
      return;
    }
    const w = res.withdrawal;
    await ctx.answerCallbackQuery({ text: 'Withdrawal approved!' });
    await ctx.reply(
      `${tgBanner()} <b>WITHDRAWAL RECEIPT</b>\n\n` +
        `${tgEmoji(EMOJI_IDS.verifiedGreen)} Status: <b>Approved</b>\n` +
        `${tgEmoji(EMOJI_IDS.balance)} Requested: <b>INR ${w.gross_amount}</b>\n` +
        `${tgEmoji(EMOJI_IDS.warningTriangle)} Tax / Processing Fee: <b>INR ${w.fee_amount}</b>\n` +
        `${tgEmoji(EMOJI_IDS.playStorePrimary)} Play Store Code Issued: <b>INR ${w.net_rc_value}</b>\n` +
        `${tgEmoji(EMOJI_IDS.gift)} Code: <code>${escapeHtml(w.rc_code)}</code>\n` +
        `${tgEmoji(EMOJI_IDS.verifiedBadge)} Masked Ref: <code>${escapeHtml(w.masked_code)}</code>`,
      { parse_mode: 'HTML' },
    );
  });

  // ==================== ADMIN PANEL (Strictly ADMIN_IDS only) ====================
  async function showAdminHome(tgId: number, replyFn: (t: string, m: InlineKeyboard) => Promise<unknown>) {
    if (!isAdminId(tgId, env)) return;
    const settings = await getSettings(env.DB);
    await replyFn(
      `${tgEmoji(EMOJI_IDS.bolt)} <b>CASH RC 2027 Admin Panel</b>\n\n` +
        `${tgEmoji(EMOJI_IDS.bell)} Logs Channel: <code>${escapeHtml(settings.logs_channel_id || 'Unset')}</code>\n` +
        `${tgEmoji(EMOJI_IDS.verifiedBadge)} Device Verification: <b>${settings.device_verify_enabled ? 'ON' : 'OFF'}</b>\n` +
        `${tgEmoji(EMOJI_IDS.balance)} Total Funds Pool: <b>INR ${settings.total_funds}</b>`,
      buildAdminKeyboard(settings.device_verify_enabled),
    );
  }

  bot.hears('Admin Panel', (ctx) => showAdminHome(ctx.from!.id, (t, m) => ctx.reply(t, { parse_mode: 'HTML', reply_markup: m })));
  bot.command('admin', (ctx) => showAdminHome(ctx.from!.id, (t, m) => ctx.reply(t, { parse_mode: 'HTML', reply_markup: m })));
  bot.callbackQuery('admin_home', async (ctx) => {
    if (!isAdminId(ctx.from.id, env)) return ctx.answerCallbackQuery({ text: 'Unauthorized', show_alert: true });
    await ctx.answerCallbackQuery();
    await showAdminHome(ctx.from.id, (t, m) => ctx.reply(t, { parse_mode: 'HTML', reply_markup: m }));
  });

  bot.callbackQuery('admin_stats', async (ctx) => {
    if (!isAdminId(ctx.from.id, env)) return ctx.answerCallbackQuery({ text: 'Unauthorized', show_alert: true });
    const row = await env.DB
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM users) AS users,
          (SELECT COUNT(*) FROM users WHERE device_verified = 1) AS verified_users,
          (SELECT COUNT(*) FROM rc_stock WHERE status = 'unused') AS stock_unused,
          (SELECT COUNT(*) FROM withdrawals) AS withdrawals,
          (SELECT COUNT(*) FROM broadcast_jobs WHERE status IN ('queued','running')) AS active_jobs`,
      )
      .first<Record<string, number>>();
    await ctx.answerCallbackQuery();
    await ctx.reply(
      `${tgEmoji(EMOJI_IDS.bolt)} <b>Admin Live Stats</b>\n\n` +
        `Users: <b>${row?.users ?? 0}</b> (Device Verified: ${row?.verified_users ?? 0})\n` +
        `Unused RC Stock: <b>${row?.stock_unused ?? 0}</b>\n` +
        `Withdrawals: <b>${row?.withdrawals ?? 0}</b>\n` +
        `Active Broadcasts: <b>${row?.active_jobs ?? 0}</b>`,
      { parse_mode: 'HTML' },
    );
  });

  bot.callbackQuery('admin_toggle_device', async (ctx) => {
    if (!isAdminId(ctx.from.id, env)) return ctx.answerCallbackQuery({ text: 'Unauthorized', show_alert: true });
    const settings = await getSettings(env.DB);
    const next = !settings.device_verify_enabled;
    await setSetting(env.DB, 'device_verify_enabled', next ? '1' : '0');
    await logAudit(env.DB, 'device_verify_toggled', ctx.from.id, { enabled: next });
    await ctx.answerCallbackQuery({ text: `Device verification ${next ? 'ON' : 'OFF'}` });
    await ctx.editMessageReplyMarkup({ reply_markup: buildAdminKeyboard(next) });
  });

  bot.callbackQuery('admin_sync_channels', async (ctx) => {
    if (!isAdminId(ctx.from.id, env)) return ctx.answerCallbackQuery({ text: 'Unauthorized', show_alert: true });
    const { results } = await env.DB.prepare('SELECT * FROM force_channels WHERE is_active = 1').all<ForceChannelRow>();
    let okCount = 0;
    let disabledCount = 0;
    for (const ch of results || []) {
      const check = await checkBotAdminInChannel(env, ch);
      if (check.isAdmin) okCount++;
      else disabledCount++;
    }
    await ctx.answerCallbackQuery({ text: `Healthy: ${okCount}, Removed: ${disabledCount}`, show_alert: true });
  });

  bot.callbackQuery('admin_channels', async (ctx) => {
    if (!isAdminId(ctx.from.id, env)) return ctx.answerCallbackQuery({ text: 'Unauthorized', show_alert: true });
    const { results } = await env.DB.prepare('SELECT * FROM force_channels ORDER BY stage, id').all<ForceChannelRow>();
    const lines = (results || []).map(
      (c) =>
        `${c.is_active && c.bot_is_admin ? tgEmoji(EMOJI_IDS.verifiedGreen) : tgEmoji(EMOJI_IDS.errorCross)} [${c.stage}] <b>${escapeHtml(c.title)}</b> (<code>${escapeHtml(c.chat_id)}</code>)`,
    );
    await ctx.answerCallbackQuery();
    await ctx.reply(
      `${tgEmoji(EMOJI_IDS.telegram)} <b>Force Channels</b>\n\n` +
        (lines.length ? lines.join('\n') : 'No channels configured.') +
        `\n\nAdd: <code>/addch chat_id|Title|https://t.me/...|bot_start</code>\nRemove: <code>/delch chat_id</code>`,
      { parse_mode: 'HTML' },
    );
  });

  bot.callbackQuery('admin_stock', async (ctx) => {
    if (!isAdminId(ctx.from.id, env)) return ctx.answerCallbackQuery({ text: 'Unauthorized', show_alert: true });
    const row = await env.DB
      .prepare(
        `SELECT
          SUM(CASE WHEN status = 'unused' THEN 1 ELSE 0 END) AS unused,
          SUM(CASE WHEN status = 'claimed' THEN 1 ELSE 0 END) AS claimed
         FROM rc_stock`,
      )
      .first<{ unused: number; claimed: number }>();
    await ctx.answerCallbackQuery();
    await ctx.reply(
      `${tgEmoji(EMOJI_IDS.playStorePrimary)} <b>RC Stock</b>\n` +
        `Unused: <b>${row?.unused ?? 0}</b> · Claimed: <b>${row?.claimed ?? 0}</b>\n\n` +
        `Bulk add:\n<code>/addrc\nCODE1\nCODE2</code>`,
      { parse_mode: 'HTML' },
    );
  });

  bot.callbackQuery('admin_selftest', async (ctx) => {
    if (!isAdminId(ctx.from.id, env)) return ctx.answerCallbackQuery({ text: 'Unauthorized', show_alert: true });
    await ctx.answerCallbackQuery({ text: 'Running deep verification...' });
    const res = await runDeepSelfTest(env);
    const lines = res.checks.map(
      (c) => `${c.ok ? tgEmoji(EMOJI_IDS.verifiedGreen) : tgEmoji(EMOJI_IDS.errorCross)} <b>${escapeHtml(c.name)}</b> (${c.durationMs}ms)\n${escapeHtml(c.detail)}`,
    );
    await ctx.reply(
      `${tgEmoji(res.ok ? EMOJI_IDS.verifiedBadge : EMOJI_IDS.warningTriangle)} <b>Full Bot Self-Test</b>\n\n${lines.join('\n\n')}`,
      { parse_mode: 'HTML' },
    );
  });

  bot.callbackQuery('admin_broadcast_info', async (ctx) => {
    if (!isAdminId(ctx.from.id, env)) return ctx.answerCallbackQuery({ text: 'Unauthorized', show_alert: true });
    const { results } = await env.DB
      .prepare('SELECT id, status, sent_count, failed_count, total_users FROM broadcast_jobs ORDER BY id DESC LIMIT 5')
      .all<{ id: number; status: string; sent_count: number; failed_count: number; total_users: number }>();
    const lines = (results || []).map(
      (j) => `#${j.id} [${j.status}] ${j.sent_count}/${j.total_users} (failed ${j.failed_count})`,
    );
    await ctx.answerCallbackQuery();
    await ctx.reply(
      `${tgEmoji(EMOJI_IDS.megaphone)} <b>Broadcast Queue</b>\n\n` +
        (lines.length ? lines.join('\n') : 'No broadcast jobs queued.') +
        `\n\nQueue new: <code>/broadcast HTML message here</code>`,
      { parse_mode: 'HTML' },
    );
  });

  bot.callbackQuery('admin_help', async (ctx) => {
    if (!isAdminId(ctx.from.id, env)) return ctx.answerCallbackQuery({ text: 'Unauthorized', show_alert: true });
    await ctx.answerCallbackQuery();
    await ctx.reply(
      `${tgEmoji(EMOJI_IDS.newBadge)} <b>Admin Commands</b>\n\n` +
        `<code>/setlogs -1001234567890</code>\n` +
        `<code>/setfunds 5000</code>\n` +
        `<code>/addch @channel|Title|https://t.me/channel|bot_start</code>\n` +
        `<code>/delch @channel</code>\n` +
        `<code>/addrc</code> (newline-separated codes)\n` +
        `<code>/newgift CODE REWARD MAX_CLAIMS</code>\n` +
        `<code>/unbind TG_ID</code>\n` +
        `<code>/ban TG_ID</code> · <code>/unban TG_ID</code>\n` +
        `<code>/broadcast HTML_MESSAGE</code>`,
      { parse_mode: 'HTML' },
    );
  });

  // Admin slash commands
  bot.command('setlogs', async (ctx) => {
    if (!isAdminId(ctx.from!.id, env)) return;
    const chatId = ctx.match?.trim() || '';
    await setSetting(env.DB, 'logs_channel_id', chatId);
    await logAudit(env.DB, 'logs_channel_updated', ctx.from!.id, { logs_channel_id: chatId });
    await sendLogChannelEvent(env, `${tgEmoji(EMOJI_IDS.bell)} <b>Logs Channel Connected</b>`);
    await ctx.reply(`${tgEmoji(EMOJI_IDS.verifiedGreen)} Logs channel updated to <code>${escapeHtml(chatId || 'disabled')}</code>`, {
      parse_mode: 'HTML',
    });
  });

  bot.command('setfunds', async (ctx) => {
    if (!isAdminId(ctx.from!.id, env)) return;
    const amount = Number(ctx.match?.trim());
    if (!Number.isFinite(amount) || amount < 0) return;
    await setSetting(env.DB, 'total_funds', String(Math.floor(amount)));
    await ctx.reply(`${tgEmoji(EMOJI_IDS.verifiedGreen)} Total funds updated to <b>INR ${Math.floor(amount)}</b>`, {
      parse_mode: 'HTML',
    });
  });

  bot.command('addch', async (ctx) => {
    if (!isAdminId(ctx.from!.id, env)) return;
    const parts = (ctx.match || '').split('|').map((s) => s.trim());
    if (parts.length < 4) {
      await ctx.reply('Format: /addch chat_id|Title|https://t.me/...|bot_start', { parse_mode: 'HTML' });
      return;
    }
    const [chat_id, title, invite_link, stageRaw] = parts;
    const stage: ForceChannelStage = stageRaw === 'app_open' ? 'app_open' : 'bot_start';
    await env.DB
      .prepare(
        `INSERT INTO force_channels (chat_id, title, invite_link, stage, is_active, bot_is_admin, created_at)
         VALUES (?, ?, ?, ?, 1, 1, ?)
         ON CONFLICT(chat_id) DO UPDATE SET title = excluded.title, invite_link = excluded.invite_link, stage = excluded.stage, is_active = 1, bot_is_admin = 1`,
      )
      .bind(chat_id, title, invite_link, stage, Date.now())
      .run();
    await ctx.reply(`${tgEmoji(EMOJI_IDS.verifiedGreen)} Channel saved: <b>${escapeHtml(title)}</b> [${stage}]`, {
      parse_mode: 'HTML',
    });
  });

  bot.command('delch', async (ctx) => {
    if (!isAdminId(ctx.from!.id, env)) return;
    const chatId = ctx.match?.trim();
    if (!chatId) return;
    await env.DB.prepare('DELETE FROM force_channels WHERE chat_id = ?').bind(chatId).run();
    await ctx.reply(`${tgEmoji(EMOJI_IDS.verifiedGreen)} Removed channel <code>${escapeHtml(chatId)}</code>`, {
      parse_mode: 'HTML',
    });
  });

  bot.command('addrc', async (ctx) => {
    if (!isAdminId(ctx.from!.id, env)) return;
    const lines = (ctx.match || '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 6);
    if (!lines.length) {
      await ctx.reply('Paste codes after /addrc separated by new lines.');
      return;
    }
    const settings = await getSettings(env.DB);
    let inserted = 0;
    for (const code of lines) {
      const r = await env.DB
        .prepare("INSERT OR IGNORE INTO rc_stock (code, denomination, status) VALUES (?, ?, 'unused')")
        .bind(code, settings.net_rc_value)
        .run();
      if ((r.meta.changes ?? 0) > 0) inserted++;
    }
    await ctx.reply(`${tgEmoji(EMOJI_IDS.verifiedGreen)} Added <b>${inserted}</b> new RC codes (${lines.length - inserted} duplicates skipped).`, {
      parse_mode: 'HTML',
    });
  });

  bot.command('newgift', async (ctx) => {
    if (!isAdminId(ctx.from!.id, env)) return;
    const [code, rewardRaw, maxRaw] = (ctx.match || '').trim().split(/\s+/);
    const reward = Number(rewardRaw);
    const maxClaims = Number(maxRaw || '1');
    if (!code || !Number.isFinite(reward) || reward <= 0) {
      await ctx.reply('Format: /newgift CODE REWARD MAX_CLAIMS');
      return;
    }
    await env.DB
      .prepare(
        `INSERT INTO giftcodes (code, reward_amount, max_claims, claimed_count, is_active)
         VALUES (?, ?, ?, 0, 1)
         ON CONFLICT(code) DO UPDATE SET reward_amount = excluded.reward_amount, max_claims = excluded.max_claims, is_active = 1`,
      )
      .bind(code.toUpperCase(), Math.floor(reward), Math.max(1, Math.floor(maxClaims)))
      .run();
    await ctx.reply(`${tgEmoji(EMOJI_IDS.verifiedGreen)} Giftcode <code>${escapeHtml(code.toUpperCase())}</code> saved for INR ${Math.floor(reward)}.`, {
      parse_mode: 'HTML',
    });
  });

  bot.command('unbind', async (ctx) => {
    if (!isAdminId(ctx.from!.id, env)) return;
    const targetId = Number(ctx.match?.trim());
    if (!Number.isSafeInteger(targetId)) return;
    await env.DB.batch([
      env.DB.prepare('DELETE FROM device_bindings WHERE primary_tg_id = ?').bind(targetId),
      env.DB.prepare('UPDATE users SET device_hash = NULL, device_verified = 0, device_verified_at = NULL WHERE tg_id = ?').bind(targetId),
    ]);
    await logAudit(env.DB, 'device_unbound', targetId, { by_admin: ctx.from!.id });
    await ctx.reply(`${tgEmoji(EMOJI_IDS.verifiedGreen)} Device unbound for <code>${targetId}</code>`, {
      parse_mode: 'HTML',
    });
  });

  bot.command('ban', async (ctx) => {
    if (!isAdminId(ctx.from!.id, env)) return;
    const targetId = Number(ctx.match?.trim());
    if (!Number.isSafeInteger(targetId)) return;
    await env.DB.prepare('UPDATE users SET is_banned = 1, updated_at = ? WHERE tg_id = ?').bind(Date.now(), targetId).run();
    await ctx.reply(`${tgEmoji(EMOJI_IDS.errorCross)} Banned user <code>${targetId}</code>`, { parse_mode: 'HTML' });
  });

  bot.command('unban', async (ctx) => {
    if (!isAdminId(ctx.from!.id, env)) return;
    const targetId = Number(ctx.match?.trim());
    if (!Number.isSafeInteger(targetId)) return;
    await env.DB.prepare('UPDATE users SET is_banned = 0, updated_at = ? WHERE tg_id = ?').bind(Date.now(), targetId).run();
    await ctx.reply(`${tgEmoji(EMOJI_IDS.verifiedGreen)} Unbanned user <code>${targetId}</code>`, { parse_mode: 'HTML' });
  });

  bot.command('broadcast', async (ctx) => {
    if (!isAdminId(ctx.from!.id, env)) return;
    const html = ctx.match?.trim();
    if (!html) {
      await ctx.reply('Format: /broadcast HTML message');
      return;
    }
    const cnt = await env.DB.prepare('SELECT COUNT(*) as c FROM users WHERE is_banned = 0').first<{ c: number }>();
    const now = Date.now();
    await env.DB
      .prepare(
        `INSERT INTO broadcast_jobs (created_by, payload_html, status, total_users, sent_count, failed_count, cursor_tg_id, created_at, updated_at)
         VALUES (?, ?, 'queued', ?, 0, 0, 0, ?, ?)`,
      )
      .bind(ctx.from!.id, html, cnt?.c ?? 0, now, now)
      .run();
    await ctx.reply(`${tgEmoji(EMOJI_IDS.megaphone)} Broadcast queued for <b>${cnt?.c ?? 0}</b> users. Cron will dispatch at ~25 msg/sec.`, {
      parse_mode: 'HTML',
    });
  });

  bot.command('syncmenu', async (ctx) => {
    if (!isAdminId(ctx.from!.id, env)) return;
    const res = await syncMiniAppMenuButton(env);
    await ctx.reply(
      `${tgEmoji(res.ok ? EMOJI_IDS.verifiedGreen : EMOJI_IDS.errorCross)} Menu button ${res.ok ? 'updated' : 'update failed'}: <code>${escapeHtml(res.url)}</code>`,
      { parse_mode: 'HTML' },
    );
  });

  return bot;
}
