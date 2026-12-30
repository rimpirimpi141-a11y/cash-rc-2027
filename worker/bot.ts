import { Bot, type Context } from 'grammy';
import type { InlineKeyboardButton, KeyboardButton } from 'grammy/types';
import { isSafeExternalUrl } from './crypto';
import {
  checkBotAdminInChannel,
  claimDailyBonus,
  clearChatState,
  creditVerifiedSignupAndReferral,
  getActiveChannels,
  getAllAdminIds,
  getBonusStatus,
  getChannelsWithCounts,
  getChatState,
  getRawSetting,
  getRcStockSummary,
  getSettings,
  getUser,
  handleChannelLeavePenalty,
  isAdminUser,
  logAudit,
  performHardReset,
  processBroadcastQueueTick,
  processInstantStockWithdrawal,
  recordJoinRequest,
  redeemGiftcode,
  resolveAndSaveForceChannel,
  runDeepSelfTest,
  sendLogChannelEvent,
  setChatState,
  setSetting,
  upsertUserProfile,
  verifyUserForceChannels,
} from './db';
import {
  EMOJI_IDS,
  escapeHtml,
  isTelegramButtonStyleError,
  isTelegramEntityError,
  stripTelegramHtml,
  tgBanner,
  tgEmoji,
  tgQuoteLog,
} from './emojis';
import {
  BOT_HANDLE,
  PRIMARY_ADMIN_ID,
  getMiniAppUrl,
  getReferralLink,
  type Env,
  type ForceChannelRow,
  type ForceChannelStage,
  type WithdrawalRow,
} from './types';

// Telegram Bot API 9.4 button styling extensions
type ButtonStyle = 'primary' | 'success' | 'danger';
type StyledKeyboardButton = KeyboardButton & { style?: ButtonStyle; icon_custom_emoji_id?: string };
type StyledInlineButton = InlineKeyboardButton & { style?: ButtonStyle; icon_custom_emoji_id?: string };

// Strict SINGLE premium emoji per button: clean text only (no duplicate static Unicode emoji prefixes!)
function replyBtn(text: string, style: ButtonStyle, iconId: string): StyledKeyboardButton {
  return { text, style, icon_custom_emoji_id: iconId };
}

function replyWebAppBtn(text: string, url: string, style: ButtonStyle, iconId: string): StyledKeyboardButton {
  return { text, web_app: { url }, style, icon_custom_emoji_id: iconId };
}

function inlineCbBtn(text: string, callback_data: string, style: ButtonStyle, iconId?: string): StyledInlineButton {
  return iconId ? { text, callback_data, style, icon_custom_emoji_id: iconId } : { text, callback_data, style };
}

function inlineUrlBtn(text: string, url: string, style: ButtonStyle, iconId?: string): StyledInlineButton {
  return iconId ? { text, url, style, icon_custom_emoji_id: iconId } : { text, url, style };
}

function inlineWebAppBtn(text: string, url: string, style: ButtonStyle, iconId?: string): StyledInlineButton {
  return iconId ? { text, web_app: { url }, style, icon_custom_emoji_id: iconId } : { text, web_app: { url }, style };
}

function stripMarkupStyles(markup: unknown): unknown {
  if (!markup || typeof markup !== 'object') return markup;
  const clone = { ...(markup as Record<string, unknown>) };
  const cleanBtn = (btn: Record<string, unknown>) => {
    const out = { ...btn };
    delete out.style;
    delete out.icon_custom_emoji_id;
    return out;
  };
  if (Array.isArray(clone.keyboard)) {
    clone.keyboard = clone.keyboard.map((row) => (Array.isArray(row) ? row.map(cleanBtn) : row));
  }
  if (Array.isArray(clone.inline_keyboard)) {
    clone.inline_keyboard = clone.inline_keyboard.map((row) => (Array.isArray(row) ? row.map(cleanBtn) : row));
  }
  return clone;
}

function mainReplyMarkup(env: Env, isAdmin: boolean) {
  const miniAppUrl = getMiniAppUrl(env);
  const keyboard: StyledKeyboardButton[][] = [
    [
      replyBtn('My Vault', 'primary', EMOJI_IDS.balance),
      replyBtn('Withdraw', 'success', EMOJI_IDS.playStorePrimary),
    ],
    [
      replyBtn('Refer', 'primary', EMOJI_IDS.referLinkBadge),
      replyBtn('Gift Code', 'primary', EMOJI_IDS.gift),
    ],
    [
      replyBtn('Leaderboard', 'primary', EMOJI_IDS.hundred),
      replyBtn('Bonus', 'success', EMOJI_IDS.bolt),
    ],
  ];
  if (isSafeExternalUrl(miniAppUrl)) {
    keyboard.push([replyWebAppBtn('Open App', miniAppUrl, 'success', EMOJI_IDS.fire)]);
  }
  if (isAdmin) {
    keyboard.push([replyBtn('Admin Panel', 'danger', EMOJI_IDS.verifiedBadge)]);
  }
  return { keyboard, resize_keyboard: true, is_persistent: true };
}

function forceJoinInlineMarkup(channels: ForceChannelRow[]) {
  const rows: StyledInlineButton[][] = [];
  for (const ch of channels) {
    if (isSafeExternalUrl(ch.invite_link)) {
      rows.push([inlineUrlBtn(`Join ${ch.title}`, ch.invite_link, 'primary', EMOJI_IDS.telegram)]);
    }
  }
  rows.push([inlineCbBtn('Verify Membership', 'verify_bot_start', 'success', EMOJI_IDS.verifiedGreen)]);
  return { inline_keyboard: rows };
}

function adminHomeInlineMarkup(unusedStock: number) {
  const rows: StyledInlineButton[][] = [
    [
      inlineCbBtn(`RC Stock (${unusedStock})`, 'adm_stock', 'success', EMOJI_IDS.playStorePrimary),
      inlineCbBtn('Gift Codes', 'adm_gifts', 'primary', EMOJI_IDS.gift),
    ],
    [
      inlineCbBtn('Broadcast', 'adm_broadcast', 'primary', EMOJI_IDS.megaphone),
      inlineCbBtn('Detailed Stats', 'adm_stats', 'primary', EMOJI_IDS.hundred),
    ],
    [
      inlineCbBtn('Users & Ban', 'adm_users:0', 'primary', EMOJI_IDS.referLinkBadge),
      inlineCbBtn('Manage Admin', 'adm_admins', 'danger', EMOJI_IDS.verifiedBadge),
    ],
    [
      inlineCbBtn('Force Channels', 'adm_channels', 'primary', EMOJI_IDS.telegram),
      inlineCbBtn('Logs Manage', 'adm_logs', 'primary', EMOJI_IDS.bell),
    ],
    [
      inlineCbBtn('Device Shield', 'adm_devices', 'primary', EMOJI_IDS.alertDouble),
      inlineCbBtn('Rules & Funds', 'adm_rules', 'success', EMOJI_IDS.bolt),
    ],
    [
      inlineCbBtn('Test Full Bot', 'adm_selftest', 'primary', EMOJI_IDS.verifiedGreen),
      inlineCbBtn('Hard Reset', 'adm_reset_ask', 'danger', EMOJI_IDS.warningTriangle),
    ],
    [inlineCbBtn('Close Panel', 'adm_close', 'danger', EMOJI_IDS.errorCross)],
  ];
  return { inline_keyboard: rows };
}

function cancelInlineMarkup(backCb = 'adm_home') {
  return {
    inline_keyboard: [[inlineCbBtn('Cancel', backCb, 'danger', EMOJI_IDS.errorCross)]],
  };
}

function backInlineMarkup(backCb = 'adm_home') {
  return {
    inline_keyboard: [[inlineCbBtn('Back', backCb, 'primary', EMOJI_IDS.arrow)]],
  };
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

export function createBot(env: Env): Bot {
  const bot = new Bot(env.BOT_TOKEN);

  // Resilient API transformer: falls back cleanly if Telegram rejects HTML entities or Bot API 9.4 button styles
  bot.api.config.use(async (prev, method, payload, signal) => {
    let currentPayload = payload as Record<string, unknown>;
    let res = await prev(method, currentPayload as typeof payload, signal);

    if (!res.ok && res.error_code === 400 && typeof res.description === 'string') {
      let modified = false;
      if (isTelegramButtonStyleError(res.description) && currentPayload.reply_markup) {
        console.warn(`[bot] ${method} button style fallback (${res.description})`);
        currentPayload = { ...currentPayload, reply_markup: stripMarkupStyles(currentPayload.reply_markup) };
        modified = true;
      }
      if (
        (method === 'sendMessage' || method === 'editMessageText') &&
        isTelegramEntityError(res.description)
      ) {
        console.warn(`[bot] ${method} entity fallback (${res.description})`);
        currentPayload = { ...currentPayload };
        delete currentPayload.parse_mode;
        if (typeof currentPayload.text === 'string') {
          currentPayload.text = stripTelegramHtml(currentPayload.text);
        }
        modified = true;
      }
      if (modified) {
        res = await prev(method, currentPayload as typeof payload, signal);
        if (!res.ok && res.error_code === 400 && typeof res.description === 'string') {
          const safest = { ...currentPayload };
          delete safest.parse_mode;
          if (safest.reply_markup) safest.reply_markup = stripMarkupStyles(safest.reply_markup);
          if (typeof safest.text === 'string') safest.text = stripTelegramHtml(safest.text);
          res = await prev(method, safest as typeof payload, signal);
        }
      }
    }
    return res;
  });

  // Track join requests for private / approval-required Force Channels
  bot.on('chat_join_request', async (ctx) => {
    const req = ctx.chatJoinRequest;
    const chatId = String(req.chat.id);
    const tgId = req.from.id;
    const username = req.chat.username ? `@${req.chat.username}` : '';

    const active = await getActiveChannels(env.DB);
    const match = active.find((c) => c.chat_id === chatId || (username && c.chat_id === username));
    if (!match) return;

    await recordJoinRequest(env.DB, tgId, match.chat_id);
  });

  // Auto-disable Force Channel immediately if the bot loses admin rights
  bot.on('my_chat_member', async (ctx) => {
    const upd = ctx.myChatMember;
    const chatId = String(upd.chat.id);
    const nextStatus = upd.new_chat_member.status;
    if (nextStatus === 'administrator' || nextStatus === 'creator') return;

    const ch = await env.DB
      .prepare('SELECT * FROM force_channels WHERE chat_id = ? AND is_active = 1')
      .bind(chatId)
      .first<ForceChannelRow>();
    if (!ch) return;

    await env.DB
      .prepare('UPDATE force_channels SET is_active = 0, bot_is_admin = 0, last_checked_at = ? WHERE id = ?')
      .bind(Date.now(), ch.id)
      .run();
    await logAudit(env.DB, 'channel_auto_disabled', null, {
      chat_id: ch.chat_id,
      title: ch.title,
      reason: `my_chat_member:${nextStatus}`,
    });
    await sendLogChannelEvent(
      env,
      tgQuoteLog(
        'CHANNEL AUTO-REMOVED',
        [
          `Title: <b>${escapeHtml(ch.title)}</b>`,
          `Chat ID: <code>${escapeHtml(ch.chat_id)}</code>`,
          `Reason: Bot status changed to <b>${escapeHtml(nextStatus)}</b>.`,
        ],
        EMOJI_IDS.warningTriangle,
      ),
    );
  });

  // Track channel joins (per-channel attribution) & strict live leave penalty
  bot.on('chat_member', async (ctx) => {
    const update = ctx.chatMember;
    const chatId = String(update.chat.id);
    const tgId = update.new_chat_member.user.id;
    const prevStatus = update.old_chat_member.status;
    const nextStatus = update.new_chat_member.status;

    const active = await getActiveChannels(env.DB);
    const match = active.find(
      (c) => c.chat_id === chatId || (update.chat.username && c.chat_id === `@${update.chat.username}`),
    );
    if (!match) return;

    const joinedNow =
      ['left', 'kicked', 'restricted'].includes(prevStatus) &&
      ['member', 'administrator', 'creator'].includes(nextStatus);
    const leftNow =
      ['member', 'administrator', 'creator', 'restricted'].includes(prevStatus) &&
      (nextStatus === 'left' || nextStatus === 'kicked');

    if (joinedNow) {
      await env.DB
        .prepare(
          `INSERT INTO channel_joins (tg_id, chat_id, joined_at, left_at, penalty_applied)
           VALUES (?, ?, ?, NULL, 0)
           ON CONFLICT(tg_id, chat_id) DO UPDATE SET left_at = NULL`,
        )
        .bind(tgId, match.chat_id, Date.now())
        .run()
        .catch(() => undefined);
    } else if (leftNow) {
      await handleChannelLeavePenalty(env, tgId, match.chat_id);
    }
  });

  // Live gate enforced on every routine bot action (catches channel leaves immediately!)
  async function requireGate(ctx: Context, tgId: number): Promise<boolean> {
    const user = await getUser(env.DB, tgId);
    if (!user || user.is_banned) {
      await ctx.reply(`${tgEmoji(EMOJI_IDS.errorCross)} Account unavailable. Tap /start to register.`, {
        parse_mode: 'HTML',
      });
      return false;
    }
    const gate = await verifyUserForceChannels(env, tgId, 'bot_start');
    if (!gate.passed) {
      await ctx.reply(
        tgQuoteLog(
          'JOIN REQUIRED CHANNELS',
          gate.missing.map((c, idx) => `${idx + 1}. <b>${escapeHtml(c.title)}</b>`),
          EMOJI_IDS.warningTriangle,
        ),
        {
          parse_mode: 'HTML',
          reply_markup: forceJoinInlineMarkup(gate.missing),
        },
      );
      return false;
    }
    return true;
  }

  async function renderAdminHome(ctx: Context, edit = false) {
    const tgId = ctx.from?.id;
    if (!tgId || !(await isAdminUser(env, tgId))) return;
    const settings = await getSettings(env.DB);
    const stock = await getRcStockSummary(env.DB);
    const usersRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM users').first<{ cnt: number }>();

    const text = tgQuoteLog(
      `ADMIN CONTROL · ${BOT_HANDLE}`,
      [
        `Users: <b>${usersRow?.cnt ?? 0}</b> · Unused RC Stock: <b>${stock.totalUnused}</b>`,
        `Live Funds Pool: <b>INR ${settings.total_funds}</b>`,
        `Device Shield: <b>${settings.device_verify_enabled ? 'ON' : 'OFF'}</b> · Logs: <code>${escapeHtml(settings.logs_channel_id || 'Unset')}</code>`,
      ],
      EMOJI_IDS.verifiedBadge,
    );
    const markup = adminHomeInlineMarkup(stock.totalUnused);
    if (edit) {
      await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: markup }).catch(async () => {
        await ctx.reply(text, { parse_mode: 'HTML', reply_markup: markup });
      });
    } else {
      await ctx.reply(text, { parse_mode: 'HTML', reply_markup: markup });
    }
  }

  // ONLY slash command kept: /start [ref_<tg_id>]
  bot.command('start', async (ctx) => {
    const from = ctx.from;
    if (!from) return;
    await clearChatState(env.DB, from.id);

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
        `${tgEmoji(EMOJI_IDS.errorCross)} <b>Account Suspended</b>\nAccess to ${BOT_HANDLE} is restricted.`,
        { parse_mode: 'HTML' },
      );
      return;
    }

    const gate = await verifyUserForceChannels(env, from.id, 'bot_start');
    if (!gate.passed) {
      await ctx.reply(
        `${tgBanner()} <b>CASH RC 2027</b>\n\n` +
          tgQuoteLog(
            'COMPLETE MEMBERSHIP',
            [
              ...gate.missing.map((c, idx) => `${idx + 1}. <b>${escapeHtml(c.title)}</b>`),
              '',
              'Join all channels above (join requests count too), then tap <b>Verify Membership</b>.',
            ],
            EMOJI_IDS.warningTriangle,
          ),
        {
          parse_mode: 'HTML',
          reply_markup: forceJoinInlineMarkup(gate.missing),
        },
      );
      return;
    }

    const credited = await creditVerifiedSignupAndReferral(env, from.id);
    const freshUser = (await getUser(env.DB, from.id))!;
    const settings = await getSettings(env.DB);
    const isAdmin = await isAdminUser(env, from.id);
    const needsDevice = settings.device_verify_enabled && !freshUser.device_verified;

    await ctx.reply(
      `${tgBanner()} <b>Welcome to CASH RC 2027</b>\n` +
        `<blockquote>` +
        `Member: <b>${escapeHtml(from.first_name || 'Member')}</b>\n` +
        `Vault Balance: <b>INR ${freshUser.balance}</b>\n` +
        `Live Funds Pool: <b>INR ${settings.total_funds}</b>\n` +
        `Referrals: <b>${freshUser.refer_count}</b>` +
        (credited.signupCredited ? `\nSignup Bonus Credited: <b>INR ${settings.signup_bonus}</b>` : '') +
        (needsDevice ? `\nDevice Shield: <b>Pending — tap Open App to unlock bonuses &amp; payouts</b>` : '') +
        `</blockquote>\n` +
        `${tgEmoji(EMOJI_IDS.tap)} Use the buttons below to navigate ${BOT_HANDLE}.`,
      {
        parse_mode: 'HTML',
        reply_markup: mainReplyMarkup(env, isAdmin),
      },
    );
  });

  bot.callbackQuery('verify_bot_start', async (ctx) => {
    const gate = await verifyUserForceChannels(env, ctx.from.id, 'bot_start');
    if (!gate.passed) {
      await ctx.answerCallbackQuery({
        text: `Join ${gate.missing.length} remaining channel(s) first.`,
        show_alert: true,
      });
      return;
    }
    const credited = await creditVerifiedSignupAndReferral(env, ctx.from.id);
    const user = (await getUser(env.DB, ctx.from.id))!;
    const settings = await getSettings(env.DB);
    const isAdmin = await isAdminUser(env, ctx.from.id);
    const needsDevice = settings.device_verify_enabled && !user.device_verified;

    await ctx.answerCallbackQuery({ text: 'Verified!' });
    await ctx.deleteMessage().catch(() => undefined);
    await ctx.reply(
      `${tgBanner()} <b>Membership Verified</b>\n` +
        `<blockquote>` +
        (credited.signupCredited ? `Signup Bonus: <b>INR ${settings.signup_bonus}</b>\n` : '') +
        `Vault Balance: <b>INR ${user.balance}</b>\n` +
        (needsDevice
          ? `Next step: Tap <b>Open App</b> to run your Device Shield scan.`
          : `All checks passed! Use the menu buttons below.`) +
        `</blockquote>`,
      {
        parse_mode: 'HTML',
        reply_markup: mainReplyMarkup(env, isAdmin),
      },
    );
  });

  // ==================== MAIN REPLY KEYBOARD HANDLERS (CHAT-FIRST) ====================
  bot.hears(/My Vault$/i, async (ctx) => {
    const tgId = ctx.from!.id;
    await clearChatState(env.DB, tgId);
    if (!(await requireGate(ctx, tgId))) return;
    const user = (await getUser(env.DB, tgId))!;
    const settings = await getSettings(env.DB);
    const needsDevice = settings.device_verify_enabled && !user.device_verified;

    await ctx.reply(
      tgQuoteLog(
        'MY VAULT',
        [
          `Balance: <b>INR ${user.balance}</b>`,
          `Total Earned: <b>INR ${user.total_earned}</b>`,
          `Total Withdrawn: <b>INR ${user.total_withdrawn}</b>`,
          `Referrals: <b>${user.refer_count}</b>`,
          `Device Shield: <b>${user.device_verified ? 'Verified' : 'Pending in App'}</b>`,
          ...(user.pending_penalty > 0 ? [`Pending Penalty: <b>INR ${user.pending_penalty}</b>`] : []),
          `Live Funds Pool: <b>INR ${settings.total_funds}</b>`,
        ],
        EMOJI_IDS.balance,
      ),
      {
        parse_mode: 'HTML',
        ...(needsDevice
          ? {
              reply_markup: {
                inline_keyboard: [[inlineWebAppBtn('Verify Device in App', getMiniAppUrl(env), 'success', EMOJI_IDS.fire)]],
              },
            }
          : {}),
      },
    );
  });

  bot.hears(/Withdraw$/i, async (ctx) => {
    const tgId = ctx.from!.id;
    await clearChatState(env.DB, tgId);
    if (!(await requireGate(ctx, tgId))) return;
    const user = (await getUser(env.DB, tgId))!;
    const settings = await getSettings(env.DB);
    const required = Math.max(settings.min_withdraw, settings.withdraw_amount);
    const needsDevice = settings.device_verify_enabled && !user.device_verified;
    const canClaim = !settings.maintenance_mode && !needsDevice && user.balance >= required && settings.total_funds >= settings.withdraw_amount;

    const rows: StyledInlineButton[][] = [];
    if (canClaim) {
      rows.push([
        inlineCbBtn(
          `Redeem INR ${settings.withdraw_amount} Now`,
          'usr_withdraw_instant',
          'success',
          EMOJI_IDS.playStorePrimary,
        ),
      ]);
    } else if (needsDevice) {
      rows.push([inlineWebAppBtn('Verify Device First', getMiniAppUrl(env), 'primary', EMOJI_IDS.fire)]);
    }

    await ctx.reply(
      tgQuoteLog(
        'INSTANT PLAY STORE PAYOUT',
        [
          `Vault Balance: <b>INR ${user.balance}</b>`,
          `Withdrawal Amount: <b>INR ${settings.withdraw_amount}</b> (Min INR ${required})`,
          `Live Funds Pool: <b>INR ${settings.total_funds}</b>`,
          `Device Shield: <b>${needsDevice ? 'Required in App' : 'Verified'}</b>`,
          `Delivery: <b>Instant code in chat &amp; receipt history</b>`,
        ],
        EMOJI_IDS.playStorePrimary,
      ),
      {
        parse_mode: 'HTML',
        ...(rows.length ? { reply_markup: { inline_keyboard: rows } } : {}),
      },
    );
  });

  bot.callbackQuery('usr_withdraw_instant', async (ctx) => {
    const res = await processInstantStockWithdrawal(env, ctx.from.id, { sendBotReceipt: false });
    if (!res.ok || !res.withdrawal) {
      await ctx.answerCallbackQuery({ text: res.error || 'Payout unavailable', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery({ text: 'Code delivered!' });
    await ctx.editMessageText(
      tgQuoteLog(
        'INSTANT PAYOUT DELIVERED',
        [
          `Receipt: <code>#${res.withdrawal.id}</code>`,
          `Deducted: <b>INR ${res.withdrawal.gross_amount}</b>` +
            (res.withdrawal.fee_amount > 0 ? ` (Fee INR ${res.withdrawal.fee_amount})` : ''),
          `Play Store RC Value: <b>INR ${res.withdrawal.net_rc_value}</b>`,
          `Code: <code>${escapeHtml(res.withdrawal.rc_code)}</code>`,
          `Remaining Balance: <b>INR ${res.newBalance}</b>`,
        ],
        EMOJI_IDS.verifiedGreen,
      ),
      { parse_mode: 'HTML' },
    );
  });

  bot.hears(/Refer$/i, async (ctx) => {
    const tgId = ctx.from!.id;
    await clearChatState(env.DB, tgId);
    if (!(await requireGate(ctx, tgId))) return;
    const user = (await getUser(env.DB, tgId))!;
    const settings = await getSettings(env.DB);
    const refLink = getReferralLink(tgId, env);
    const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(refLink)}&text=${encodeURIComponent('Join CASH RC 2027 and earn rewards!')}`;

    await ctx.reply(
      tgQuoteLog(
        'REFER & EARN',
        [
          `Reward per Verified Join: <b>INR ${settings.refer_bonus}</b>`,
          `Your Referrals: <b>${user.refer_count}</b>`,
          `Rule: Leaving within <b>${settings.leave_window_hours}h</b> deducts <b>INR ${settings.leave_penalty}</b>.`,
          '',
          `Link: <code>${escapeHtml(refLink)}</code>`,
        ],
        EMOJI_IDS.referLinkBadge,
      ),
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[inlineUrlBtn('Share Referral Link', shareUrl, 'success', EMOJI_IDS.shareArrow)]],
        },
      },
    );
  });

  bot.hears(/Gift Code$/i, async (ctx) => {
    const tgId = ctx.from!.id;
    if (!(await requireGate(ctx, tgId))) return;
    await setChatState(env.DB, tgId, { action: 'user_giftcode' });
    await ctx.reply(
      tgQuoteLog('REDEEM GIFT CODE', ['Send your gift code directly in chat now.'], EMOJI_IDS.gift),
      {
        parse_mode: 'HTML',
        reply_markup: cancelInlineMarkup('usr_cancel_state'),
      },
    );
  });

  bot.hears(/Bonus$/i, async (ctx) => {
    const tgId = ctx.from!.id;
    await clearChatState(env.DB, tgId);
    if (!(await requireGate(ctx, tgId))) return;
    const user = (await getUser(env.DB, tgId))!;
    const settings = await getSettings(env.DB);
    const status = await getBonusStatus(env, tgId);
    const needsDevice = settings.device_verify_enabled && !user.device_verified;

    const kb: StyledInlineButton[][] = [];
    if (needsDevice) {
      kb.push([inlineWebAppBtn('Verify Device First', getMiniAppUrl(env), 'primary', EMOJI_IDS.fire)]);
    } else if (status.canClaim) {
      kb.push([inlineCbBtn(`Claim INR ${status.amount} Bonus`, 'usr_bonus_claim', 'success', EMOJI_IDS.bolt)]);
    }

    await ctx.reply(
      tgQuoteLog(
        'DAILY BONUS',
        [
          `Reward: <b>INR ${status.amount}</b> every <b>${status.cooldownHours}h</b>`,
          `Status: <b>${needsDevice ? 'Verify Device in App first' : status.canClaim ? 'Ready to claim!' : 'On cooldown'}</b>`,
        ],
        EMOJI_IDS.bolt,
      ),
      {
        parse_mode: 'HTML',
        ...(kb.length ? { reply_markup: { inline_keyboard: kb } } : {}),
      },
    );
  });

  bot.callbackQuery('usr_bonus_claim', async (ctx) => {
    const res = await claimDailyBonus(env, ctx.from.id);
    if (!res.ok) {
      await ctx.answerCallbackQuery({ text: res.error || 'Bonus unavailable', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery({ text: `Claimed INR ${res.reward}!` });
    await ctx.editMessageText(
      tgQuoteLog(
        'BONUS CLAIMED',
        [
          `Credited: <b>INR ${res.reward}</b>`,
          ...(res.penaltySettled ? [`Penalty Settled: <b>INR ${res.penaltySettled}</b>`] : []),
          `New Balance: <b>INR ${res.newBalance}</b>`,
        ],
        EMOJI_IDS.verifiedGreen,
      ),
      { parse_mode: 'HTML' },
    );
  });

  bot.hears(/Leaderboard$/i, async (ctx) => {
    await clearChatState(env.DB, ctx.from!.id);
    const { results } = await env.DB
      .prepare('SELECT tg_id, first_name, refer_count, total_earned FROM users WHERE is_banned = 0 ORDER BY refer_count DESC, total_earned DESC LIMIT 10')
      .all<{ tg_id: number; first_name: string | null; refer_count: number; total_earned: number }>();

    const lines = (results || []).map(
      (u, idx) => `${idx + 1}. <b>${escapeHtml(u.first_name || `User ${u.tg_id}`)}</b> — ${u.refer_count} refs · INR ${u.total_earned}`,
    );
    await ctx.reply(
      tgQuoteLog('TOP LEADERBOARD', lines.length ? lines : ['No verified members yet.'], EMOJI_IDS.hundred),
      { parse_mode: 'HTML' },
    );
  });

  bot.callbackQuery('usr_cancel_state', async (ctx) => {
    await clearChatState(env.DB, ctx.from.id);
    await ctx.answerCallbackQuery({ text: 'Cancelled' });
    await ctx.deleteMessage().catch(() => undefined);
  });

  // ==================== ADMIN PANEL (STRICT ACCESS CONTROL) ====================
  bot.hears(/Admin Panel$/i, async (ctx) => {
    const tgId = ctx.from!.id;
    await clearChatState(env.DB, tgId);
    if (!(await isAdminUser(env, tgId))) return;
    await renderAdminHome(ctx, false);
  });

  bot.callbackQuery('adm_home', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    await clearChatState(env.DB, ctx.from.id);
    await ctx.answerCallbackQuery();
    await renderAdminHome(ctx, true);
  });

  bot.callbackQuery('adm_close', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    await clearChatState(env.DB, ctx.from.id);
    await ctx.answerCallbackQuery({ text: 'Closed' });
    await ctx.deleteMessage().catch(() => undefined);
  });

  // 1. Instant RC Stock Inventory Manager (Admin ONLY — users never see raw stock counts)
  bot.callbackQuery('adm_stock', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const stock = await getRcStockSummary(env.DB);
    const settings = await getSettings(env.DB);
    const recent = (await env.DB
      .prepare('SELECT id, tg_id, gross_amount, masked_code FROM withdrawals ORDER BY id DESC LIMIT 5')
      .all<Pick<WithdrawalRow, 'id' | 'tg_id' | 'gross_amount' | 'masked_code'>>()).results || [];

    const denomLines = stock.byDenom.length
      ? stock.byDenom.map((d) => `INR ${d.denomination}: <b>${d.unused} unused</b> · ${d.claimed} claimed`)
      : ['No codes stocked yet.'];
    const payoutLines = recent.length
      ? ['', '<b>Recent Instant Payouts:</b>', ...recent.map((r) => `#${r.id} · User ${r.tg_id} · INR ${r.gross_amount} · <code>${escapeHtml(r.masked_code)}</code>`)]
      : [];

    await ctx.answerCallbackQuery();
    await ctx.editMessageText(
      tgQuoteLog(
        'RC STOCK INVENTORY',
        [
          `Default Denomination: <b>INR ${settings.net_rc_value}</b>`,
          `Total Unused: <b>${stock.totalUnused}</b> · Claimed: <b>${stock.totalClaimed}</b>`,
          `Live Funds Pool: <b>INR ${settings.total_funds}</b>`,
          '',
          ...denomLines,
          ...payoutLines,
        ],
        EMOJI_IDS.playStorePrimary,
      ),
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [
              inlineCbBtn('Add INR 10 Codes', 'adm_rc_add:10', 'success', EMOJI_IDS.playStorePrimary),
              inlineCbBtn('Custom Denom', 'adm_rc_denom', 'primary', EMOJI_IDS.bolt),
            ],
            [inlineCbBtn('Back', 'adm_home', 'primary', EMOJI_IDS.arrow)],
          ],
        },
      },
    );
  });

  bot.callbackQuery(/^adm_rc_add:(\d+)$/, async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const denom = Math.max(1, Number(ctx.match[1]));
    await setChatState(env.DB, ctx.from.id, { action: 'adm_add_rc', data: { denomination: denom } });
    await ctx.answerCallbackQuery();
    await ctx.reply(
      tgQuoteLog(
        `ADD INR ${denom} RC STOCK`,
        ['Paste Play Store redeem codes separated by new lines.', 'Duplicates are skipped automatically.'],
        EMOJI_IDS.playStorePrimary,
      ),
      { parse_mode: 'HTML', reply_markup: cancelInlineMarkup('adm_stock') },
    );
  });

  bot.callbackQuery('adm_rc_denom', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    await setChatState(env.DB, ctx.from.id, { action: 'adm_rc_set_denom' });
    await ctx.answerCallbackQuery();
    await ctx.reply(
      tgQuoteLog('STOCK DENOMINATION', ['Send the numeric rupee value (e.g. 10, 20, 50).'], EMOJI_IDS.bolt),
      { parse_mode: 'HTML', reply_markup: cancelInlineMarkup('adm_stock') },
    );
  });

  // 2. Gift Codes
  bot.callbackQuery('adm_gifts', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const rows = (await env.DB.prepare('SELECT * FROM giftcodes ORDER BY code ASC LIMIT 12').all<{
      code: string; reward_amount: number; claimed_count: number; max_claims: number;
    }>()).results || [];
    const lines = rows.map((g) => `<code>${escapeHtml(g.code)}</code> · INR ${g.reward_amount} · ${g.claimed_count}/${g.max_claims}`);
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(
      tgQuoteLog('GIFT CODES', lines.length ? lines : ['No gift codes created yet.'], EMOJI_IDS.gift),
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [inlineCbBtn('Create Gift Code', 'adm_gift_new', 'success', EMOJI_IDS.gift)],
            [inlineCbBtn('Back', 'adm_home', 'primary', EMOJI_IDS.arrow)],
          ],
        },
      },
    );
  });

  bot.callbackQuery('adm_gift_new', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    await setChatState(env.DB, ctx.from.id, { action: 'adm_create_gift' });
    await ctx.answerCallbackQuery();
    await ctx.reply(
      tgQuoteLog('CREATE GIFT CODE', ['Send in one line:', '<code>CODE REWARD MAX_CLAIMS</code>', 'Example: <code>NEWYEAR2027 5 50</code>'], EMOJI_IDS.gift),
      { parse_mode: 'HTML', reply_markup: cancelInlineMarkup('adm_gifts') },
    );
  });

  // 3. Broadcast
  bot.callbackQuery('adm_broadcast', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const rows = (await env.DB.prepare('SELECT id, status, sent_count, total_users FROM broadcast_jobs ORDER BY id DESC LIMIT 5').all<{
      id: number; status: string; sent_count: number; total_users: number;
    }>()).results || [];
    const lines = rows.map((j) => `#${j.id} [${j.status}] ${j.sent_count}/${j.total_users}`);
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(
      tgQuoteLog('BROADCAST QUEUE', lines.length ? lines : ['No broadcasts queued.'], EMOJI_IDS.megaphone),
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [
              inlineCbBtn('New Broadcast', 'adm_bc_new', 'success', EMOJI_IDS.megaphone),
              inlineCbBtn('Run Batch Tick', 'adm_bc_tick', 'primary', EMOJI_IDS.bolt),
            ],
            [inlineCbBtn('Back', 'adm_home', 'primary', EMOJI_IDS.arrow)],
          ],
        },
      },
    );
  });

  bot.callbackQuery('adm_bc_new', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    await setChatState(env.DB, ctx.from.id, { action: 'adm_broadcast_msg' });
    await ctx.answerCallbackQuery();
    await ctx.reply(
      tgQuoteLog('NEW BROADCAST', ['Send the HTML message to queue for all active users.'], EMOJI_IDS.megaphone),
      { parse_mode: 'HTML', reply_markup: cancelInlineMarkup('adm_broadcast') },
    );
  });

  bot.callbackQuery('adm_bc_tick', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const res = await processBroadcastQueueTick(env);
    await ctx.answerCallbackQuery({ text: `Processed ${res.processed} message(s)`, show_alert: true });
  });

  // 4. Detailed Stats
  bot.callbackQuery('adm_stats', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const s = await getSettings(env.DB);
    const stock = await getRcStockSummary(env.DB);
    const m = await env.DB
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM users) AS total_users,
          (SELECT COUNT(*) FROM users WHERE device_verified = 1) AS verified_users,
          (SELECT COUNT(*) FROM withdrawals WHERE status IN ('completed', 'approved')) AS completed_wd,
          (SELECT COUNT(*) FROM device_bindings WHERE flagged = 1) AS flagged_dev`,
      )
      .first<Record<string, number>>();
    const channels = await getChannelsWithCounts(env.DB);
    const chLines = channels.map(
      (c) =>
        `• ${escapeHtml(c.title)} (${c.stage}): <b>${c.join_count ?? 0}</b> joined` +
        ((c.pending_request_count ?? 0) > 0 ? ` · ${c.pending_request_count} pending req` : ''),
    );

    await ctx.answerCallbackQuery();
    await ctx.editMessageText(
      tgQuoteLog(
        'DETAILED STATS',
        [
          `Users: <b>${m?.total_users ?? 0}</b> (Verified: ${m?.verified_users ?? 0})`,
          `RC Stock: <b>${stock.totalUnused} unused</b> · ${stock.totalClaimed} claimed`,
          `Instant Payouts Delivered: <b>${m?.completed_wd ?? 0}</b>`,
          `Live Funds Pool: <b>INR ${s.total_funds}</b>`,
          `Flagged Devices: <b>${m?.flagged_dev ?? 0}</b>`,
          ...(chLines.length ? ['', '<b>Channel Attribution:</b>', ...chLines] : []),
        ],
        EMOJI_IDS.hundred,
      ),
      { parse_mode: 'HTML', reply_markup: backInlineMarkup('adm_home') },
    );
  });

  // 5. Users & Ban
  bot.callbackQuery(/^adm_users:(\d+)$/, async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const page = Number(ctx.match[1]);
    const list = (await env.DB.prepare('SELECT tg_id, first_name, balance, refer_count, is_banned FROM users ORDER BY joined_at DESC LIMIT 6 OFFSET ?').bind(page * 6).all<{
      tg_id: number; first_name: string | null; balance: number; refer_count: number; is_banned: number;
    }>()).results || [];

    const kb: StyledInlineButton[][] = list.map((u) => [
      inlineCbBtn(
        `${u.is_banned ? '[BANNED] ' : ''}${u.first_name || u.tg_id} · INR ${u.balance}`,
        `adm_usr_toggle:${u.tg_id}:${page}`,
        u.is_banned ? 'danger' : 'primary',
        u.is_banned ? EMOJI_IDS.errorCross : EMOJI_IDS.referLinkBadge,
      ),
    ]);
    kb.push([inlineCbBtn('Lookup by TG ID', 'adm_usr_find', 'success', EMOJI_IDS.tap)]);
    const nav: StyledInlineButton[] = [];
    if (page > 0) nav.push(inlineCbBtn('Prev', `adm_users:${page - 1}`, 'primary'));
    if (list.length === 6) nav.push(inlineCbBtn('Next', `adm_users:${page + 1}`, 'primary'));
    if (nav.length) kb.push(nav);
    kb.push([inlineCbBtn('Back', 'adm_home', 'primary', EMOJI_IDS.arrow)]);

    await ctx.answerCallbackQuery();
    await ctx.editMessageText(
      tgQuoteLog('USERS & BAN', ['Tap a user button to toggle Ban/Unban, or lookup by TG ID.'], EMOJI_IDS.referLinkBadge),
      { parse_mode: 'HTML', reply_markup: { inline_keyboard: kb } },
    );
  });

  bot.callbackQuery(/^adm_usr_toggle:(\d+):(\d+)$/, async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const targetId = Number(ctx.match[1]);
    if (targetId === PRIMARY_ADMIN_ID) return ctx.answerCallbackQuery({ text: 'Primary admin cannot be banned', show_alert: true });
    const u = await getUser(env.DB, targetId);
    if (!u) return ctx.answerCallbackQuery({ text: 'Not found', show_alert: true });
    const nextBanned = u.is_banned ? 0 : 1;
    await env.DB.prepare('UPDATE users SET is_banned = ?, updated_at = ? WHERE tg_id = ?').bind(nextBanned, Date.now(), targetId).run();
    await ctx.answerCallbackQuery({ text: nextBanned ? 'User banned' : 'User unbanned' });
    await renderAdminHome(ctx, true);
  });

  bot.callbackQuery('adm_usr_find', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    await setChatState(env.DB, ctx.from.id, { action: 'adm_lookup_user' });
    await ctx.answerCallbackQuery();
    await ctx.reply(tgQuoteLog('LOOKUP USER', ['Send the numeric Telegram User ID.'], EMOJI_IDS.referLinkBadge), {
      parse_mode: 'HTML',
      reply_markup: cancelInlineMarkup('adm_users:0'),
    });
  });

  // 6. Manage Admin (8838351233 protected)
  bot.callbackQuery('adm_admins', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const ids = await getAllAdminIds(env);
    const kb: StyledInlineButton[][] = ids.map((id) => [
      inlineCbBtn(
        id === PRIMARY_ADMIN_ID ? `${id} (Primary)` : `Remove ${id}`,
        id === PRIMARY_ADMIN_ID ? 'adm_noop' : `adm_rm_admin:${id}`,
        id === PRIMARY_ADMIN_ID ? 'success' : 'danger',
        id === PRIMARY_ADMIN_ID ? EMOJI_IDS.verifiedBadge : EMOJI_IDS.errorCross,
      ),
    ]);
    kb.push([inlineCbBtn('Add Secondary Admin', 'adm_add_admin', 'success', EMOJI_IDS.verifiedGreen)]);
    kb.push([inlineCbBtn('Back', 'adm_home', 'primary', EMOJI_IDS.arrow)]);
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(
      tgQuoteLog('MANAGE ADMINS', [`Primary Admin <code>${PRIMARY_ADMIN_ID}</code> is always protected.`], EMOJI_IDS.verifiedBadge),
      { parse_mode: 'HTML', reply_markup: { inline_keyboard: kb } },
    );
  });

  bot.callbackQuery('adm_add_admin', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    await setChatState(env.DB, ctx.from.id, { action: 'adm_add_admin' });
    await ctx.answerCallbackQuery();
    await ctx.reply(tgQuoteLog('ADD ADMIN', ['Send the Telegram User ID to grant admin access.'], EMOJI_IDS.verifiedBadge), {
      parse_mode: 'HTML',
      reply_markup: cancelInlineMarkup('adm_admins'),
    });
  });

  bot.callbackQuery(/^adm_rm_admin:(\d+)$/, async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const targetId = Number(ctx.match[1]);
    if (targetId === PRIMARY_ADMIN_ID) return ctx.answerCallbackQuery({ text: 'Protected', show_alert: true });
    const current = ((await getRawSetting(env.DB, 'extra_admin_ids')) || '')
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isSafeInteger(n) && n > 0 && n !== targetId);
    await setSetting(env.DB, 'extra_admin_ids', current.join(','));
    await ctx.answerCallbackQuery({ text: `Removed ${targetId}` });
    await renderAdminHome(ctx, true);
  });

  // 7. Universal Force Channels (auto-resolve + join-request tracking + health sync)
  bot.callbackQuery('adm_channels', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const channels = await getChannelsWithCounts(env.DB);
    const lines = channels.map(
      (c) =>
        `${c.is_active && c.bot_is_admin ? '[ACTIVE]' : '[DISABLED]'} [${c.stage}] <b>${escapeHtml(c.title)}</b> — <b>${c.join_count ?? 0}</b> joined` +
        ((c.pending_request_count ?? 0) > 0 ? ` · <b>${c.pending_request_count}</b> pending req` : ''),
    );
    const kb: StyledInlineButton[][] = [
      [
        inlineCbBtn('Add Channel', 'adm_ch_add', 'success', EMOJI_IDS.telegram),
        inlineCbBtn('Sync Admin Health', 'adm_ch_sync', 'primary', EMOJI_IDS.verifiedGreen),
      ],
      ...channels.map((c) => [inlineCbBtn(`Remove ${c.title}`, `adm_ch_del:${c.id}`, 'danger', EMOJI_IDS.errorCross)]),
      [inlineCbBtn('Back', 'adm_home', 'primary', EMOJI_IDS.arrow)],
    ];
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(
      tgQuoteLog('FORCE CHANNELS', lines.length ? lines : ['No force channels configured.'], EMOJI_IDS.telegram),
      { parse_mode: 'HTML', reply_markup: { inline_keyboard: kb } },
    );
  });

  bot.callbackQuery('adm_ch_add', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(
      tgQuoteLog(
        'CHOOSE CHANNEL GATE STAGE',
        ['Select where this channel should be enforced:'],
        EMOJI_IDS.telegram,
      ),
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [
              inlineCbBtn('Bot Start Gate', 'adm_ch_stage:bot_start', 'success', EMOJI_IDS.bolt),
              inlineCbBtn('Mini App Gate', 'adm_ch_stage:app_open', 'primary', EMOJI_IDS.fire),
            ],
            [inlineCbBtn('Back', 'adm_channels', 'danger', EMOJI_IDS.errorCross)],
          ],
        },
      },
    );
  });

  bot.callbackQuery(/^adm_ch_stage:(bot_start|app_open)$/, async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const stage = ctx.match[1] as ForceChannelStage;
    await setChatState(env.DB, ctx.from.id, { action: 'adm_add_channel', data: { stage } });
    await ctx.answerCallbackQuery();
    await ctx.reply(
      tgQuoteLog(
        `ADD ${stage === 'bot_start' ? 'BOT START' : 'MINI APP'} CHANNEL`,
        [
          'Send ANY format below (no rigid syntax needed):',
          '• Numeric ID: <code>-1001234567890</code>',
          '• Username: <code>@mychannel</code>',
          '• Public link: <code>https://t.me/mychannel</code>',
          '• Private invite: <code>https://t.me/+AbCdEf...</code>',
          '• Or simply forward any message from that channel.',
          '',
          'Make sure the bot is already Admin there (join-request channels supported).',
        ],
        EMOJI_IDS.telegram,
      ),
      { parse_mode: 'HTML', reply_markup: cancelInlineMarkup('adm_channels') },
    );
  });

  bot.callbackQuery('adm_ch_sync', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const rows = (await env.DB.prepare('SELECT * FROM force_channels WHERE is_active = 1').all<ForceChannelRow>()).results || [];
    let ok = 0;
    let disabled = 0;
    for (const ch of rows) {
      if ((await checkBotAdminInChannel(env, ch)).isAdmin) ok++;
      else disabled++;
    }
    await ctx.answerCallbackQuery({ text: `Healthy: ${ok}, Auto-removed: ${disabled}`, show_alert: true });
  });

  bot.callbackQuery(/^adm_ch_del:(\d+)$/, async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    await env.DB.prepare('DELETE FROM force_channels WHERE id = ?').bind(Number(ctx.match[1])).run();
    await ctx.answerCallbackQuery({ text: 'Channel removed' });
    await renderAdminHome(ctx, true);
  });

  // 8. Logs Manage
  bot.callbackQuery('adm_logs', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const s = await getSettings(env.DB);
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(
      tgQuoteLog('LOGS MANAGE', [`Current Logs Group: <code>${escapeHtml(s.logs_channel_id || 'Unset')}</code>`], EMOJI_IDS.bell),
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [
              inlineCbBtn('Set Logs Group ID', 'adm_logs_set', 'success', EMOJI_IDS.bell),
              inlineCbBtn('Send Test Log', 'adm_logs_test', 'primary', EMOJI_IDS.verifiedGreen),
            ],
            [inlineCbBtn('Back', 'adm_home', 'primary', EMOJI_IDS.arrow)],
          ],
        },
      },
    );
  });

  bot.callbackQuery('adm_logs_set', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    await setChatState(env.DB, ctx.from.id, { action: 'adm_set_logs' });
    await ctx.answerCallbackQuery();
    await ctx.reply(tgQuoteLog('SET LOGS GROUP', ['Send the Logs Channel/Group ID (e.g. <code>-1001234567890</code>).'], EMOJI_IDS.bell), {
      parse_mode: 'HTML',
      reply_markup: cancelInlineMarkup('adm_logs'),
    });
  });

  bot.callbackQuery('adm_logs_test', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const res = await sendLogChannelEvent(
      env,
      tgQuoteLog('TEST QUOTE LOG', [`Triggered by admin <code>${ctx.from.id}</code>`, `Mini App: ${escapeHtml(getMiniAppUrl(env))}`], EMOJI_IDS.verifiedGreen),
    );
    await ctx.answerCallbackQuery({ text: res.sent ? 'Test log sent!' : `Failed: ${res.error || 'check ID'}`, show_alert: true });
  });

  // 9. Device Shield
  bot.callbackQuery('adm_devices', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const s = await getSettings(env.DB);
    const flagged = (await env.DB.prepare('SELECT COUNT(*) AS c FROM device_bindings WHERE flagged = 1').first<{ c: number }>())?.c ?? 0;
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(
      tgQuoteLog(
        'DEVICE SHIELD',
        [`Enforcement: <b>${s.device_verify_enabled ? 'ON' : 'OFF'}</b>`, `Flagged Duplicate Devices: <b>${flagged}</b>`],
        EMOJI_IDS.alertDouble,
      ),
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [
              inlineCbBtn(
                s.device_verify_enabled ? 'Turn Shield OFF' : 'Turn Shield ON',
                'adm_dev_toggle',
                s.device_verify_enabled ? 'danger' : 'success',
                EMOJI_IDS.alertDouble,
              ),
              inlineCbBtn('Reset User Device', 'adm_dev_reset', 'primary', EMOJI_IDS.verifiedBadge),
            ],
            [inlineCbBtn('Back', 'adm_home', 'primary', EMOJI_IDS.arrow)],
          ],
        },
      },
    );
  });

  bot.callbackQuery('adm_dev_toggle', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const s = await getSettings(env.DB);
    await setSetting(env.DB, 'device_verify_enabled', s.device_verify_enabled ? '0' : '1');
    await ctx.answerCallbackQuery({ text: `Device Shield ${s.device_verify_enabled ? 'OFF' : 'ON'}` });
    await renderAdminHome(ctx, true);
  });

  bot.callbackQuery('adm_dev_reset', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    await setChatState(env.DB, ctx.from.id, { action: 'adm_unbind_device' });
    await ctx.answerCallbackQuery();
    await ctx.reply(tgQuoteLog('RESET DEVICE', ['Send the Telegram User ID to unbind their device.'], EMOJI_IDS.alertDouble), {
      parse_mode: 'HTML',
      reply_markup: cancelInlineMarkup('adm_devices'),
    });
  });

  // 10. Payout, Bonus, Referral & Signup Rules + Live Funds
  bot.callbackQuery('adm_rules', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const s = await getSettings(env.DB);
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(
      tgQuoteLog(
        'RULES & LIVE FUNDS',
        [
          `Live Funds Pool: <b>INR ${s.total_funds}</b>`,
          `Withdraw: <b>INR ${s.withdraw_amount}</b> (Min INR ${s.min_withdraw}, Fee INR ${s.withdraw_fee}, Net RC INR ${s.net_rc_value})`,
          `Bonus: <b>INR ${s.bonus_amount}</b> every <b>${s.bonus_cooldown_hours}h</b>`,
          `Signup: <b>INR ${s.signup_bonus}</b> · Refer: <b>INR ${s.refer_bonus}</b>`,
          `Leave Penalty: <b>INR ${s.leave_penalty}</b> within <b>${s.leave_window_hours}h</b>`,
          `Maintenance: <b>${s.maintenance_mode ? 'ON' : 'OFF'}</b>`,
        ],
        EMOJI_IDS.bolt,
      ),
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [
              inlineCbBtn('Live Funds', 'adm_set_rule:total_funds', 'success', EMOJI_IDS.balance),
              inlineCbBtn('Withdraw Amt', 'adm_set_rule:withdraw_amount', 'primary', EMOJI_IDS.playStorePrimary),
            ],
            [
              inlineCbBtn('Bonus Amt', 'adm_set_rule:bonus_amount', 'primary', EMOJI_IDS.bolt),
              inlineCbBtn('Bonus Hours', 'adm_set_rule:bonus_cooldown_hours', 'primary', EMOJI_IDS.bell),
            ],
            [
              inlineCbBtn('Refer Reward', 'adm_set_rule:refer_bonus', 'primary', EMOJI_IDS.referLinkBadge),
              inlineCbBtn('Signup Bonus', 'adm_set_rule:signup_bonus', 'primary', EMOJI_IDS.gift),
            ],
            [
              inlineCbBtn('Leave Penalty', 'adm_set_rule:leave_penalty', 'danger', EMOJI_IDS.warningTriangle),
              inlineCbBtn('Leave Window', 'adm_set_rule:leave_window_hours', 'primary', EMOJI_IDS.bell),
            ],
            [
              inlineCbBtn(
                `Maintenance: ${s.maintenance_mode ? 'ON' : 'OFF'}`,
                'adm_toggle_maint',
                s.maintenance_mode ? 'danger' : 'success',
                EMOJI_IDS.bolt,
              ),
            ],
            [inlineCbBtn('Back', 'adm_home', 'primary', EMOJI_IDS.arrow)],
          ],
        },
      },
    );
  });

  bot.callbackQuery(/^adm_set_rule:([a-z_]+)$/, async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const key = ctx.match[1];
    await setChatState(env.DB, ctx.from.id, { action: 'adm_edit_rule', data: { key } });
    await ctx.answerCallbackQuery();
    await ctx.reply(
      tgQuoteLog('UPDATE RULE', [`Send the new numeric value for <code>${escapeHtml(key)}</code>.`], EMOJI_IDS.bolt),
      { parse_mode: 'HTML', reply_markup: cancelInlineMarkup('adm_rules') },
    );
  });

  bot.callbackQuery('adm_toggle_maint', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const s = await getSettings(env.DB);
    await setSetting(env.DB, 'maintenance_mode', s.maintenance_mode ? '0' : '1');
    await ctx.answerCallbackQuery({ text: `Maintenance ${s.maintenance_mode ? 'OFF' : 'ON'}` });
    await renderAdminHome(ctx, true);
  });

  // 11. Test Full Bot
  bot.callbackQuery('adm_selftest', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    await ctx.answerCallbackQuery({ text: 'Running checks...' });
    await syncMiniAppMenuButton(env);
    const res = await runDeepSelfTest(env);
    const lines = res.checks.map((c) => `${c.ok ? '[PASS]' : '[WARN]'} <b>${escapeHtml(c.name)}</b> — ${escapeHtml(c.detail)}`);
    await ctx.reply(
      tgQuoteLog(res.ok ? 'ALL CHECKS PASSED' : 'SELF-TEST ATTENTION', lines, res.ok ? EMOJI_IDS.verifiedGreen : EMOJI_IDS.warningTriangle),
      { parse_mode: 'HTML' },
    );
  });

  // 12. Full Clean Hard Reset (two-step confirmation)
  bot.callbackQuery('adm_reset_ask', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(
      tgQuoteLog(
        'HARD RESET CONFIRMATION',
        [
          'This cleanly wipes ALL users, balances, referrals, withdrawals, gift codes, RC stock, force channels, device bindings, and logs.',
          'All 12 database tables remain intact.',
          'Live Funds Pool resets to INR 0.',
        ],
        EMOJI_IDS.warningTriangle,
      ),
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [inlineCbBtn('YES, CLEAN WIPE ALL DATA', 'adm_reset_confirm', 'danger', EMOJI_IDS.warningTriangle)],
            [inlineCbBtn('Cancel', 'adm_home', 'success', EMOJI_IDS.errorCross)],
          ],
        },
      },
    );
  });

  bot.callbackQuery('adm_reset_confirm', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    await performHardReset(env, ctx.from.id);
    await ctx.answerCallbackQuery({ text: 'Clean wipe complete! All balances & channels reset.', show_alert: true });
    await renderAdminHome(ctx, true);
  });

  bot.callbackQuery('adm_noop', (ctx) => ctx.answerCallbackQuery());

  // ==================== BUTTON-DRIVEN MESSAGE ROUTER (ZERO SLASH + FORWARDED CHANNELS) ====================
  bot.on('message', async (ctx) => {
    const tgId = ctx.from?.id;
    const msg = ctx.message;
    if (!tgId || !msg) return;

    const text = (msg.text || msg.caption || '').trim();
    if (text.startsWith('/')) return;

    const state = await getChatState(env.DB, tgId);
    if (!state) return;

    // User Gift Code prompt
    if (state.action === 'user_giftcode') {
      if (!text) return;
      await clearChatState(env.DB, tgId);
      const res = await redeemGiftcode(env, tgId, text);
      if (!res.ok) {
        await ctx.reply(`${tgEmoji(EMOJI_IDS.errorCross)} ${escapeHtml(res.error || 'Invalid gift code')}`, {
          parse_mode: 'HTML',
        });
        return;
      }
      await ctx.reply(
        tgQuoteLog(
          'GIFT CODE REDEEMED',
          [`Credited: <b>INR ${res.reward}</b>`, `New Balance: <b>INR ${res.newBalance}</b>`],
          EMOJI_IDS.verifiedGreen,
        ),
        { parse_mode: 'HTML' },
      );
      return;
    }

    // All remaining states strictly require Admin privileges
    if (!(await isAdminUser(env, tgId))) {
      await clearChatState(env.DB, tgId);
      return;
    }

    // Universal Force Channel wizard supports forwarded messages from private/approval channels!
    if (state.action === 'adm_add_channel') {
      const stage: ForceChannelStage = state.data?.stage === 'app_open' ? 'app_open' : 'bot_start';
      const inviteOverride = typeof state.data?.inviteLink === 'string' ? state.data.inviteLink : undefined;

      let candidateInput = text;
      const forwardOrigin = (msg as unknown as {
        forward_origin?: { type?: string; chat?: { id?: number; title?: string } };
        forward_from_chat?: { id?: number; title?: string };
      }).forward_origin;
      const forwardChat =
        forwardOrigin?.type === 'channel'
          ? forwardOrigin.chat
          : (msg as unknown as { forward_from_chat?: { id?: number; title?: string } }).forward_from_chat;

      if (forwardChat?.id) {
        candidateInput = String(forwardChat.id);
      }

      if (!candidateInput) {
        await ctx.reply('Send a channel ID, @username, t.me link, or forward a message from the channel.');
        return;
      }

      const res = await resolveAndSaveForceChannel(env, candidateInput, stage, {
        inviteLinkOverride: inviteOverride,
        titleOverride: forwardChat?.title,
      });

      if (res.needsChatId && res.inviteLink) {
        await setChatState(env.DB, tgId, {
          action: 'adm_add_channel',
          data: { stage, inviteLink: res.inviteLink },
        });
        await ctx.reply(
          tgQuoteLog('ONE MORE STEP', [escapeHtml(res.error || 'Now send -100... chat ID or forward a channel message.')], EMOJI_IDS.telegram),
          { parse_mode: 'HTML', reply_markup: cancelInlineMarkup('adm_channels') },
        );
        return;
      }

      await clearChatState(env.DB, tgId);
      if (!res.ok || !res.channel) {
        await ctx.reply(
          tgQuoteLog('CHANNEL ADD FAILED', [escapeHtml(res.error || 'Could not add channel.')], EMOJI_IDS.errorCross),
          { parse_mode: 'HTML', reply_markup: backInlineMarkup('adm_channels') },
        );
        return;
      }

      await ctx.reply(
        tgQuoteLog(
          'FORCE CHANNEL ADDED',
          [
            `Title: <b>${escapeHtml(res.channel.title)}</b>`,
            `Chat ID: <code>${escapeHtml(res.channel.chat_id)}</code>`,
            `Stage: <b>${res.channel.stage}</b>`,
            `Bot Admin Verified: <b>YES</b>`,
          ],
          EMOJI_IDS.verifiedGreen,
        ),
        { parse_mode: 'HTML', reply_markup: backInlineMarkup('adm_channels') },
      );
      return;
    }

    if (!text) return;
    await clearChatState(env.DB, tgId);

    if (state.action === 'adm_create_gift') {
      const [code, rewardRaw, maxRaw] = text.split(/\s+/);
      const reward = Math.floor(Number(rewardRaw));
      const maxClaims = Math.max(1, Math.floor(Number(maxRaw || '1')));
      if (!code || !Number.isFinite(reward) || reward <= 0) {
        await ctx.reply('Invalid format. Use: CODE REWARD MAX_CLAIMS');
        return;
      }
      await env.DB
        .prepare(
          `INSERT INTO giftcodes (code, reward_amount, max_claims, claimed_count, is_active)
           VALUES (?, ?, ?, 0, 1)
           ON CONFLICT(code) DO UPDATE SET reward_amount=excluded.reward_amount, max_claims=excluded.max_claims, is_active=1`,
        )
        .bind(code.toUpperCase(), reward, maxClaims)
        .run();
      await ctx.reply(`Gift code <b>${escapeHtml(code.toUpperCase())}</b> saved (INR ${reward}, ${maxClaims} claims).`, {
        parse_mode: 'HTML',
      });
    } else if (state.action === 'adm_rc_set_denom') {
      const denom = Math.floor(Number(text));
      if (!Number.isFinite(denom) || denom <= 0) {
        await ctx.reply('Send a positive numeric denomination (e.g. 10, 20, 50).');
        return;
      }
      await setChatState(env.DB, tgId, { action: 'adm_add_rc', data: { denomination: denom } });
      await ctx.reply(
        tgQuoteLog(
          `ADD INR ${denom} RC STOCK`,
          ['Paste Play Store redeem codes separated by new lines.'],
          EMOJI_IDS.playStorePrimary,
        ),
        { parse_mode: 'HTML', reply_markup: cancelInlineMarkup('adm_stock') },
      );
    } else if (state.action === 'adm_add_rc') {
      const lines = text.split(/\r?\n/).map((s) => s.trim()).filter((s) => s.length >= 6);
      const settings = await getSettings(env.DB);
      const denom = Math.max(1, Number(state.data?.denomination || settings.net_rc_value || 10));
      let inserted = 0;
      for (const code of lines) {
        const r = await env.DB
          .prepare("INSERT OR IGNORE INTO rc_stock (code, denomination, status) VALUES (?, ?, 'unused')")
          .bind(code, denom)
          .run();
        if ((r.meta.changes ?? 0) > 0) inserted++;
      }
      await ctx.reply(
        tgQuoteLog(
          'RC STOCK UPDATED',
          [
            `Denomination: <b>INR ${denom}</b>`,
            `Added: <b>${inserted}</b> unused code(s)`,
            `Duplicates Skipped: <b>${lines.length - inserted}</b>`,
          ],
          EMOJI_IDS.verifiedGreen,
        ),
        { parse_mode: 'HTML', reply_markup: backInlineMarkup('adm_stock') },
      );
    } else if (state.action === 'adm_broadcast_msg') {
      const cnt = (await env.DB.prepare('SELECT COUNT(*) AS c FROM users WHERE is_banned = 0').first<{ c: number }>())?.c ?? 0;
      const now = Date.now();
      await env.DB
        .prepare(
          `INSERT INTO broadcast_jobs (created_by, payload_html, status, total_users, sent_count, failed_count, cursor_tg_id, created_at, updated_at)
           VALUES (?, ?, 'queued', ?, 0, 0, 0, ?, ?)`,
        )
        .bind(tgId, text, cnt, now, now)
        .run();
      await ctx.reply(`Broadcast queued for <b>${cnt}</b> users.`, { parse_mode: 'HTML' });
    } else if (state.action === 'adm_lookup_user') {
      const targetId = Number(text);
      const u = Number.isSafeInteger(targetId) ? await getUser(env.DB, targetId) : null;
      if (!u) {
        await ctx.reply('User not found.');
        return;
      }
      await ctx.reply(
        tgQuoteLog(
          `USER ${u.tg_id}`,
          [
            `Name: <b>${escapeHtml(u.first_name || 'Member')}</b>`,
            `Balance: <b>INR ${u.balance}</b> · Referrals: <b>${u.refer_count}</b>`,
            `Device: <b>${u.device_verified ? 'Verified' : 'Pending'}</b> · Status: <b>${u.is_banned ? 'Banned' : 'Active'}</b>`,
          ],
          EMOJI_IDS.referLinkBadge,
        ),
        {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [
              [
                inlineCbBtn(u.is_banned ? 'Unban' : 'Ban', `adm_usr_toggle:${u.tg_id}:0`, u.is_banned ? 'success' : 'danger', u.is_banned ? EMOJI_IDS.verifiedGreen : EMOJI_IDS.errorCross),
                inlineCbBtn('Back', 'adm_home', 'primary', EMOJI_IDS.arrow),
              ],
            ],
          },
        },
      );
    } else if (state.action === 'adm_add_admin') {
      const newId = Number(text);
      if (!Number.isSafeInteger(newId) || newId <= 0) {
        await ctx.reply('Send a valid numeric Telegram ID.');
        return;
      }
      const existing = ((await getRawSetting(env.DB, 'extra_admin_ids')) || '')
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isSafeInteger(n) && n > 0);
      if (!existing.includes(newId) && newId !== PRIMARY_ADMIN_ID) existing.push(newId);
      await setSetting(env.DB, 'extra_admin_ids', existing.join(','));
      await ctx.reply(`Added secondary admin <code>${newId}</code>.`, { parse_mode: 'HTML' });
    } else if (state.action === 'adm_set_logs') {
      await setSetting(env.DB, 'logs_channel_id', text);
      await ctx.reply(`Logs Group updated to <code>${escapeHtml(text)}</code>.`, { parse_mode: 'HTML' });
    } else if (state.action === 'adm_unbind_device') {
      const targetId = Number(text);
      if (!Number.isSafeInteger(targetId)) return;
      await env.DB.batch([
        env.DB.prepare('DELETE FROM device_bindings WHERE primary_tg_id = ?').bind(targetId),
        env.DB.prepare('UPDATE users SET device_hash = NULL, device_verified = 0, device_verified_at = NULL WHERE tg_id = ?').bind(targetId),
      ]);
      await logAudit(env.DB, 'device_unbound', targetId, { by_admin: tgId });
      await ctx.reply(`Device unbound for <code>${targetId}</code>.`, { parse_mode: 'HTML' });
    } else if (state.action === 'adm_edit_rule' && typeof state.data?.key === 'string') {
      const num = Number(text);
      if (!Number.isFinite(num) || num < 0) {
        await ctx.reply('Send a valid non-negative number.');
        return;
      }
      const key = state.data.key;
      const val = String(Math.floor(num));
      await setSetting(env.DB, key, val);
      if (key === 'withdraw_amount') {
        await setSetting(env.DB, 'min_withdraw', val);
        const s = await getSettings(env.DB);
        await setSetting(env.DB, 'net_rc_value', String(Math.max(1, Number(val) - s.withdraw_fee)));
      }
      await ctx.reply(`Updated <code>${escapeHtml(key)}</code> to <b>${val}</b>.`, { parse_mode: 'HTML' });
    }
  });

  return bot;
}
