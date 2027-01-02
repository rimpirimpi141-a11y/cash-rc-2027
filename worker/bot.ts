import { Bot, type Context } from 'grammy';
import type { InlineKeyboardButton, KeyboardButton } from 'grammy/types';
import { runInBackground } from './bg';
import { redactSensitive, isSafeExternalUrl } from './crypto';
import {
  channelIdsMatch,
  checkBotAdminInChannel,
  claimOneTimeVerifyBonus,
  clearChatState,
  creditVerifiedSignupAndReferral,
  deleteSetting,
  getActiveChannels,
  getAllAdminIds,
  getChannelsWithCounts,
  getChatState,
  getForceChannelDiagnostics,
  getOneTimeBonusStatus,
  getRawSetting,
  getRcStockSummary,
  getSettings,
  getUser,
  handleChannelLeavePenalty,
  isAdminUser,
  isUserDeviceVerified,
  logAudit,
  logNewUserJoined,
  normalizeChannelId,
  performHardReset,
  processBroadcastQueueTick,
  processInstantStockWithdrawal,
  recordJoinRequest,
  redeemGiftcode,
  repairAndNormalizeForceChannels,
  resetAllDeviceVerifications,
  resetForceChannelsHard,
  resetSingleUserDevice,
  resolveAndSaveForceChannel,
  resolveChannelButtonUrl,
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
  getEmojiFallback,
  isCustomEmojiId,
  isTelegramButtonStyleError,
  isTelegramEntityError,
  stripTelegramHtml,
  tgBanner,
  tgEmoji,
  tgQuoteLog,
} from './emojis';
import { checkRateLimit } from './ratelimit';
import {
  APP_NAME,
  BOT_HANDLE,
  PRIMARY_ADMIN_ID,
  getMiniAppUrl,
  getReferralLink,
  type Env,
  type ForceChannelRow,
  type ForceChannelStage,
  type SettingsMap,
  type UserRow,
  type WithdrawalRow,
} from './types';

// Telegram Bot API 9.4 button styling with restored custom emoji IDs.
// Falls back to Unicode emoji + standard buttons ONLY on explicit Telegram 400/403 retry failure.
type ButtonStyle = 'primary' | 'success' | 'danger';
type StyledKeyboardButton = KeyboardButton & { style?: ButtonStyle; icon_custom_emoji_id?: string };
type StyledInlineButton = InlineKeyboardButton & { style?: ButtonStyle; icon_custom_emoji_id?: string };

function withUnicodeIcon(label: string, icon?: string): string {
  const cleanLabel = String(label ?? '').trim();
  const cleanIcon = String(icon ?? '').trim();
  if (!cleanIcon) return cleanLabel;
  if (cleanLabel.startsWith(cleanIcon)) return cleanLabel;
  return `${cleanIcon} ${cleanLabel}`;
}

function buildStyledTextAndIcon(text: string, icon?: string): { text: string; icon_custom_emoji_id?: string } {
  const cleanText = String(text ?? '').trim();
  if (isCustomEmojiId(icon)) {
    return { text: cleanText, icon_custom_emoji_id: icon.trim() };
  }
  return { text: withUnicodeIcon(cleanText, icon) };
}

function replyBtn(text: string, style: ButtonStyle, icon?: string): StyledKeyboardButton {
  return { ...buildStyledTextAndIcon(text, icon), style };
}

function inlineCbBtn(text: string, callback_data: string, style: ButtonStyle, icon?: string): StyledInlineButton {
  return { ...buildStyledTextAndIcon(text, icon), callback_data, style };
}

function inlineUrlBtn(text: string, url: string, style: ButtonStyle, icon?: string): StyledInlineButton {
  return { ...buildStyledTextAndIcon(text, icon), url, style };
}

function inlineWebAppBtn(text: string, url: string, style: ButtonStyle, icon?: string): StyledInlineButton {
  return { ...buildStyledTextAndIcon(text, icon), web_app: { url }, style };
}

function stripMarkupStyles(markup: unknown): unknown {
  if (!markup || typeof markup !== 'object') return markup;
  const clone = { ...(markup as Record<string, unknown>) };
  const cleanBtn = (btn: Record<string, unknown>) => {
    const out = { ...btn };
    const customId = typeof out.icon_custom_emoji_id === 'string' ? out.icon_custom_emoji_id : undefined;
    delete out.style;
    delete out.icon_custom_emoji_id;
    if (customId && typeof out.text === 'string') {
      const fallback = getEmojiFallback(customId);
      if (fallback && !out.text.includes(fallback)) {
        out.text = `${fallback} ${out.text}`.trim();
      }
    }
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

/**
 * Extracts callback-only standard inline_keyboard buttons so "Verify Channels"
 * is never dropped even if Telegram rejects a URL/web_app button.
 */
function callbackOnlyInlineMarkup(markup: unknown): unknown {
  const stripped = stripMarkupStyles(markup);
  if (!stripped || typeof stripped !== 'object') return undefined;
  const clone = { ...(stripped as Record<string, unknown>) };
  if (!Array.isArray(clone.inline_keyboard)) return undefined;
  const nextRows = clone.inline_keyboard
    .map((row) => {
      if (!Array.isArray(row)) return [];
      return row.filter((rawBtn) => {
        if (!rawBtn || typeof rawBtn !== 'object') return false;
        const btn = rawBtn as Record<string, unknown>;
        return typeof btn.callback_data === 'string' && btn.callback_data.length > 0;
      });
    })
    .filter((row) => row.length > 0);
  if (nextRows.length === 0) return undefined;
  return { inline_keyboard: nextRows };
}

/**
 * Strips Bot API 9.4 styling and drops ONLY invalid URL buttons while preserving
 * every valid URL button and every callback_data button (e.g. "Verify Channels").
 */
function sanitizeInlineMarkupForRetry(markup: unknown): unknown {
  const stripped = stripMarkupStyles(markup);
  if (!stripped || typeof stripped !== 'object') return undefined;
  const clone = { ...(stripped as Record<string, unknown>) };
  if (Array.isArray(clone.inline_keyboard)) {
    const nextRows = clone.inline_keyboard
      .map((row) => {
        if (!Array.isArray(row)) return [];
        return row.filter((rawBtn) => {
          if (!rawBtn || typeof rawBtn !== 'object') return false;
          const btn = rawBtn as Record<string, unknown>;
          if (typeof btn.url === 'string') {
            return isSafeExternalUrl(btn.url);
          }
          if (btn.web_app && typeof btn.web_app === 'object') {
            const webAppUrl = (btn.web_app as Record<string, unknown>).url;
            return typeof webAppUrl === 'string' && isSafeExternalUrl(webAppUrl);
          }
          return true;
        });
      })
      .filter((row) => row.length > 0);
    if (nextRows.length === 0) return undefined;
    clone.inline_keyboard = nextRows;
  }
  return clone;
}

function hasInlineButtons(markup: unknown): boolean {
  if (!markup || typeof markup !== 'object') return false;
  const ik = (markup as Record<string, unknown>).inline_keyboard;
  return Array.isArray(ik) && ik.some((row) => Array.isArray(row) && row.length > 0);
}

// Bot-first Main Menu: 6 user buttons + 7th "Admin Panel" button ONLY for admins (8838351233 + DB admins).
export function mainReplyMarkup(isAdmin: boolean) {
  const keyboard: StyledKeyboardButton[][] = [
    [
      replyBtn('My Vault', 'primary', EMOJI_IDS.balance),
      replyBtn('Withdraw', 'success', EMOJI_IDS.playStorePrimary),
    ],
    [
      replyBtn('Link Refer', 'primary', EMOJI_IDS.referLinkBadge),
      replyBtn('Gift Code', 'primary', EMOJI_IDS.gift),
    ],
    [
      replyBtn('Bonus & Rules', 'success', EMOJI_IDS.bolt),
      replyBtn('Live Funds', 'primary', EMOJI_IDS.hundred),
    ],
  ];
  if (isAdmin) {
    keyboard.push([replyBtn('Admin Panel', 'danger', EMOJI_IDS.verifiedBadge)]);
  }
  return { keyboard, resize_keyboard: true, is_persistent: true };
}

// Mandatory numbered Force Channel inline buttons ("Force Channel 1", "Force Channel 2", ...) + final "Verify" button
function forceJoinInlineMarkup(channels: ForceChannelRow[]) {
  const rows: StyledInlineButton[][] = [];
  const valid: Array<{ label: string; url: string }> = [];

  for (let i = 0; i < channels.length; i++) {
    const url = resolveChannelButtonUrl(channels[i]);
    if (url) valid.push({ label: `Force Channel ${i + 1}`, url });
  }

  for (let i = 0; i < valid.length; i += 2) {
    const row: StyledInlineButton[] = [inlineUrlBtn(valid[i].label, valid[i].url, 'primary', EMOJI_IDS.telegram)];
    if (i + 1 < valid.length) {
      row.push(inlineUrlBtn(valid[i + 1].label, valid[i + 1].url, 'primary', EMOJI_IDS.telegram));
    }
    rows.push(row);
  }

  rows.push([inlineCbBtn('Verify', 'verify_bot_start', 'success', EMOJI_IDS.verifiedGreen)]);
  return { inline_keyboard: rows };
}

function formatForceJoinLines(channels: ForceChannelRow[], intro?: string): string[] {
  const lines: string[] = intro ? [intro] : [];
  if (channels.length === 0) {
    lines.push('No extra channels are currently pending. Tap <b>Verify</b> below to continue to Device Verification.');
    return lines;
  }
  if (intro) lines.push('');
  for (let idx = 0; idx < channels.length; idx++) {
    const ch = channels[idx];
    const hasUrl = Boolean(resolveChannelButtonUrl(ch));
    const normId = normalizeChannelId(ch.chat_id);
    if (hasUrl) {
      lines.push(`${idx + 1}. <b>Force Channel ${idx + 1}:</b> ${escapeHtml(ch.title)}`);
    } else {
      lines.push(
        `${idx + 1}. <b>Force Channel ${idx + 1}:</b> ${escapeHtml(ch.title)} (<code>${escapeHtml(normId)}</code> — link unavailable)`,
      );
    }
  }
  return lines;
}

function temporaryVerifyDeviceMarkup(env: Env) {
  const url = getMiniAppUrl(env);
  return {
    inline_keyboard: [[inlineWebAppBtn('Verify Device', url, 'success', EMOJI_IDS.verifiedBadge)]],
  };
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
      inlineCbBtn('Link Users & Ban', 'adm_users:0', 'primary', EMOJI_IDS.referLinkBadge),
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

/**
 * Explicitly disables/removes the persistent Telegram WebApp Menu Button
 * so users do NOT get a permanent "Open App" shortcut in Telegram.
 */
export async function removePersistentMenuButton(env: Env): Promise<{ ok: boolean }> {
  if (!env.BOT_TOKEN) return { ok: false };
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/setChatMenuButton`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ menu_button: { type: 'default' } }),
    });
    return { ok: res.ok };
  } catch {
    return { ok: false };
  }
}

/**
 * Called by POST /api/device/verify immediately after a user completes Device Shield:
 * 1) Deletes the temporary "Verify Device" WebApp button message so it cannot be reopened.
 * 2) Credits verified signup/referral bonus once inside D1.
 * 3) Sends the unlocked Main Bot reply keyboard menu directly into private chat.
 */
export async function unlockUserInBotAfterVerify(env: Env, tgId: number): Promise<void> {
  if (!env.BOT_TOKEN) return;

  // Delete temporary Verify Device message if stored
  const storedMsgId = Number((await getRawSetting(env.DB, `verify_msg_id:${tgId}`)) || '0');
  if (storedMsgId > 0) {
    await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/deleteMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: tgId, message_id: storedMsgId }),
    }).catch(() => undefined);
    await deleteSetting(env.DB, `verify_msg_id:${tgId}`);
  }

  const credited = await creditVerifiedSignupAndReferral(env, tgId);
  const user = await getUser(env.DB, tgId);
  if (!user) return;
  const settings = await getSettings(env.DB);
  const isAdmin = await isAdminUser(env, tgId);

  const html =
    `${tgBanner()} <b>Device Verified — Access Unlocked</b>\n` +
    `<blockquote>` +
    `Member: <b>${escapeHtml(user.first_name || 'Member')}</b>\n` +
    (credited.signupCredited ? `One-Time Bonus Credited: <b>INR ${settings.signup_bonus}</b>\n` : '') +
    `Vault Balance: <b>INR ${user.balance}</b>\n` +
    `Live Funds Pool: <b>INR ${settings.total_funds}</b>\n` +
    `Referrals: <b>${user.refer_count}</b>` +
    `</blockquote>\n` +
    `${tgEmoji(EMOJI_IDS.tap)} Use the menu buttons below to continue in ${BOT_HANDLE}.`;

  const markup = mainReplyMarkup(isAdmin);
  let res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: tgId,
      text: html,
      parse_mode: 'HTML',
      reply_markup: markup,
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    console.warn(`[bot] unlockUserInBotAfterVerify tier-1 failed user_id=${tgId} status=${res.status} error=${errText}`);
    if (res.status === 400) {
      await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: tgId,
          text: stripTelegramHtml(html),
          reply_markup: stripMarkupStyles(markup),
        }),
      }).catch((e) => {
        console.error(`[bot] unlockUserInBotAfterVerify fallback failed user_id=${tgId}:`, e instanceof Error ? e.message : String(e));
      });
    }
  }
}

export function createBot(env: Env): Bot {
  const bot = new Bot(env.BOT_TOKEN);

  // Per-user update throttle prevents spam bursts from draining D1 writes (never throttles channel system events)
  bot.use(async (ctx, next) => {
    const uid = ctx.from?.id;
    if (uid && (ctx.message || ctx.callbackQuery)) {
      const rl = checkRateLimit(`bot_u:${uid}`, 45, 60_000);
      if (!rl.allowed) {
        if (ctx.callbackQuery) {
          await ctx.answerCallbackQuery({ text: 'Slow down a moment.', show_alert: false }).catch(() => undefined);
        }
        return;
      }
    }
    return next();
  });

  // Resilient API transformer: logs exact 400/403 errors with chat_id and preserves buttons on fallback
  bot.api.config.use(async (prev, method, payload, signal) => {
    let currentPayload = payload as Record<string, unknown>;
    const chatIdForLog = currentPayload.chat_id !== undefined ? String(currentPayload.chat_id) : 'n/a';
    let res = await prev(method, currentPayload as typeof payload, signal);

    if (!res.ok && (res.error_code === 400 || res.error_code === 403) && typeof res.description === 'string') {
      const desc = res.description;
      if (!/message is not modified/i.test(desc)) {
        console.warn(
          `[bot] telegram_api_error method=${method} status=${res.error_code} chat_id=${chatIdForLog} error=${redactSensitive(desc)}`,
        );
      }
    }

    if (!res.ok && res.error_code === 400 && typeof res.description === 'string') {
      let modified = false;
      const descLower = res.description.toLowerCase();
      const isMarkupOrUrlErr =
        isTelegramButtonStyleError(res.description) ||
        descLower.includes('button') ||
        descLower.includes('reply_markup') ||
        descLower.includes('inline_keyboard') ||
        descLower.includes('wrong http') ||
        descLower.includes('url host');

      if (isMarkupOrUrlErr && currentPayload.reply_markup) {
        const sanitized = isTelegramButtonStyleError(res.description)
          ? stripMarkupStyles(currentPayload.reply_markup)
          : sanitizeInlineMarkupForRetry(currentPayload.reply_markup);
        console.warn(`[bot] ${method} markup fallback chat_id=${chatIdForLog} error=${redactSensitive(res.description)}`);
        currentPayload = { ...currentPayload };
        if (sanitized) currentPayload.reply_markup = sanitized;
        else delete currentPayload.reply_markup;
        modified = true;
      }
      if (
        (method === 'sendMessage' || method === 'editMessageText') &&
        isTelegramEntityError(res.description)
      ) {
        console.warn(`[bot] ${method} entity fallback chat_id=${chatIdForLog} error=${redactSensitive(res.description)}`);
        currentPayload = { ...currentPayload };
        delete currentPayload.parse_mode;
        if (typeof currentPayload.text === 'string') {
          currentPayload.text = stripTelegramHtml(currentPayload.text);
        }
        modified = true;
      }
      if (modified) {
        res = await prev(method, currentPayload as typeof payload, signal);
      }
      // Final safety retry: never strip reply_markup if valid/callback buttons remain
      if (!res.ok && res.error_code === 400 && (method === 'sendMessage' || method === 'editMessageText')) {
        console.warn(
          `[bot] ${method} plain-text final fallback chat_id=${chatIdForLog} error=${redactSensitive(res.description)}`,
        );
        const safest = { ...currentPayload };
        delete safest.parse_mode;
        if (safest.reply_markup) {
          const safeMarkup = sanitizeInlineMarkupForRetry(safest.reply_markup);
          if (safeMarkup) safest.reply_markup = safeMarkup;
          else delete safest.reply_markup;
        }
        if (typeof safest.text === 'string') safest.text = stripTelegramHtml(safest.text);
        res = await prev(method, safest as typeof payload, signal);
      }
    }
    return res;
  });

  // Multi-tier guaranteed reply helper: NEVER drops reply_markup to empty/undefined for inline keyboards
  async function replyGuaranteed(
    ctx: Context,
    tgId: number,
    step: string,
    html: string,
    replyMarkup?: unknown,
    channelIds?: string[],
  ): Promise<{ message_id?: number } | undefined> {
    const chMeta = channelIds && channelIds.length ? ` channel_ids=${channelIds.join(',')}` : '';
    try {
      return await ctx.reply(html, {
        parse_mode: 'HTML',
        ...(replyMarkup ? { reply_markup: replyMarkup as NonNullable<Parameters<typeof ctx.reply>[1]>['reply_markup'] } : {}),
      });
    } catch (err1) {
      console.warn(`[bot] replyGuaranteed tier-1 failed chat_id=${tgId} step=${step}${chMeta} error=${redactSensitive(err1)}`);
      const plain = stripTelegramHtml(html) || `${APP_NAME} (${BOT_HANDLE}) — Please tap /start to continue.`;
      const cleanMarkup = replyMarkup ? stripMarkupStyles(replyMarkup) : undefined;
      try {
        return await ctx.reply(plain, {
          ...(cleanMarkup ? { reply_markup: cleanMarkup as NonNullable<Parameters<typeof ctx.reply>[1]>['reply_markup'] } : {}),
        });
      } catch (err2) {
        console.warn(`[bot] replyGuaranteed tier-2 failed chat_id=${tgId} step=${step}${chMeta} error=${redactSensitive(err2)}`);
        if (hasInlineButtons(replyMarkup)) {
          const sanitized = sanitizeInlineMarkupForRetry(replyMarkup);
          if (sanitized) {
            try {
              return await ctx.reply(plain, {
                reply_markup: sanitized as NonNullable<Parameters<typeof ctx.reply>[1]>['reply_markup'],
              });
            } catch (err3) {
              console.warn(
                `[bot] replyGuaranteed tier-3 sanitized-buttons failed chat_id=${tgId} step=${step}${chMeta} error=${redactSensitive(err3)}`,
              );
            }
          }
          const cbOnly = callbackOnlyInlineMarkup(replyMarkup);
          if (cbOnly) {
            try {
              return await ctx.reply(plain, {
                reply_markup: cbOnly as NonNullable<Parameters<typeof ctx.reply>[1]>['reply_markup'],
              });
            } catch (err4) {
              console.error(
                `[bot] replyGuaranteed tier-4 callback-buttons failed chat_id=${tgId} step=${step}${chMeta} error=${redactSensitive(err4)}`,
              );
            }
          }
          // Never send a buttonless gate message if the caller provided inline buttons
          console.error(`[bot] replyGuaranteed preserved-markup exhausted chat_id=${tgId} step=${step}${chMeta}`);
          return undefined;
        }
        try {
          return await ctx.reply(plain);
        } catch (err5) {
          console.error(`[bot] replyGuaranteed FAILED chat_id=${tgId} step=${step}${chMeta} error=${redactSensitive(err5)}`);
          return undefined;
        }
      }
    }
  }

  // Helper to format admin-only force-channel diagnostics cleanly
  async function sendForceChannelDiagnostics(ctx: Context, targetUserId: number, edit = false) {
    const diag = await getForceChannelDiagnostics(env, targetUserId);
    const headerLines = [
      `Total Channels: <b>${diag.total_channels}</b> (Active: <b>${diag.active_channels}</b> · Disabled: <b>${diag.disabled_channels}</b>)`,
      `BOT_TOKEN Present: <b>${diag.bot_token_present ? 'YES' : 'NO'}</b> · Bot ID: <code>${diag.bot_id ?? 'n/a'}</code>`,
      `Target User: <code>${diag.target_user_id}</code>`,
      `Repair Run: repaired=${diag.repair.repaired} purged=${diag.repair.purged} deduped=${diag.repair.deduped} joinsMigrated=${diag.repair.migratedJoins}`,
    ];
    const chLines =
      diag.channels.length === 0
        ? ['', '<i>No force channels configured (gate passes open).</i>']
        : diag.channels.flatMap((c, idx) => {
            const botErr = c.bot_error_code ? ` (err ${c.bot_error_code}: ${escapeHtml(c.bot_error_desc || 'err')})` : '';
            const usrErr = c.user_error_code ? ` (err ${c.user_error_code}: ${escapeHtml(c.user_error_desc || 'err')})` : '';
            return [
              '',
              `<b>${idx + 1}. ${escapeHtml(c.title)}</b> [${c.stage}]`,
              `ID: <code>${escapeHtml(c.normalized_chat_id)}</code> (raw: <code>${escapeHtml(c.raw_chat_id)}</code>)`,
              `DB: ${c.is_active ? 'ACTIVE' : 'OFF'} · admin=${c.db_bot_is_admin ? 'YES' : 'NO'} · link=${c.invite_ok ? 'OK' : 'MISSING'}`,
              `Bot Live: <b>${escapeHtml(c.bot_live_status)}</b>${botErr}`,
              `User Live: <b>${escapeHtml(c.user_live_status)}</b>${usrErr}`,
              `Joins: <b>${c.total_joined}</b> · Pending Req: <b>${c.pending_requests}</b> · TargetReq: <b>${c.user_join_request_found ? 'YES' : 'NO'}</b>`,
            ];
          });

    const msg = tgQuoteLog('FORCE CHANNEL DEBUG GATE', [...headerLines, ...chLines], EMOJI_IDS.wrench);
    const kb = {
      inline_keyboard: [
        [
          inlineCbBtn('Refresh Debug', 'adm_ch_debug', 'primary', EMOJI_IDS.wrench),
          inlineCbBtn('Repair DB', 'adm_ch_repair', 'success', EMOJI_IDS.verifiedGreen),
        ],
        [inlineCbBtn('Back to Force Channels', 'adm_channels', 'primary', EMOJI_IDS.arrow)],
      ],
    };
    if (edit) {
      await ctx.editMessageText(msg, { parse_mode: 'HTML', reply_markup: kb }).catch(async () => {
        await replyGuaranteed(ctx, ctx.from?.id ?? PRIMARY_ADMIN_ID, 'debug_gate', msg, kb);
      });
    } else {
      await replyGuaranteed(ctx, ctx.from?.id ?? PRIMARY_ADMIN_ID, 'debug_gate', msg, kb);
    }
  }

  // Track join requests for private / approval-required Force Channels
  bot.on('chat_join_request', async (ctx) => {
    const req = ctx.chatJoinRequest;
    const chatId = String(req.chat.id);
    const tgId = req.from.id;
    const username = req.chat.username ? `@${req.chat.username.toLowerCase()}` : '';

    const active = await getActiveChannels(env.DB);
    const match = active.find(
      (c) => channelIdsMatch(c.chat_id, chatId) || (username && channelIdsMatch(c.chat_id, username)),
    );
    if (!match) return;

    await recordJoinRequest(env.DB, tgId, match.chat_id);
    runInBackground(
      sendLogChannelEvent(
        env,
        tgQuoteLog(
          'JOIN REQUEST RECORDED',
          [`User: <code>${tgId}</code>`, `Channel: <b>${escapeHtml(match.title)}</b>`],
          EMOJI_IDS.telegram,
        ),
      ),
      `join_req_log:${tgId}:${match.chat_id}`,
    );
  });

  // Auto-disable Force Channel immediately if the bot loses admin rights
  bot.on('my_chat_member', async (ctx) => {
    const upd = ctx.myChatMember;
    const chatId = String(upd.chat.id);
    const username = upd.chat.username ? `@${upd.chat.username.toLowerCase()}` : '';
    const nextStatus = upd.new_chat_member.status;
    if (nextStatus === 'administrator' || nextStatus === 'creator') return;

    const active = await getActiveChannels(env.DB);
    const ch = active.find(
      (c) => channelIdsMatch(c.chat_id, chatId) || (username && channelIdsMatch(c.chat_id, username)),
    );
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
    runInBackground(
      sendLogChannelEvent(
        env,
        tgQuoteLog(
          'CHANNEL AUTO-REMOVED',
          [
            `Title: <b>${escapeHtml(ch.title)}</b>`,
            `Chat ID: <code>${escapeHtml(normalizeChannelId(ch.chat_id))}</code>`,
            `Reason: Bot status changed to <b>${escapeHtml(nextStatus)}</b>.`,
          ],
          EMOJI_IDS.warningTriangle,
        ),
      ),
      `ch_autorm_log:${ch.chat_id}`,
    );
  });

  // Track channel joins (per-channel attribution) & strict live leave penalty + quote log
  bot.on('chat_member', async (ctx) => {
    const update = ctx.chatMember;
    const chatId = String(update.chat.id);
    const tgId = update.new_chat_member.user.id;
    const prevStatus = update.old_chat_member.status;
    const nextStatus = update.new_chat_member.status;
    const username = update.chat.username ? `@${update.chat.username.toLowerCase()}` : '';

    const active = await getActiveChannels(env.DB);
    const match = active.find(
      (c) => channelIdsMatch(c.chat_id, chatId) || (username && channelIdsMatch(c.chat_id, username)),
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
      runInBackground(handleChannelLeavePenalty(env, tgId, match.chat_id), `leave_penalty:${tgId}:${match.chat_id}`);
    }
  });

  // Helper to send ONLY the temporary Verify Device WebApp button & save its message ID non-blockingly
  async function promptTemporaryDeviceGate(ctx: Context, tgId: number) {
    // Delete any stale previous verify message in background (never stall user's reply!)
    runInBackground(
      (async () => {
        const oldMsgId = Number((await getRawSetting(env.DB, `verify_msg_id:${tgId}`)) || '0');
        if (oldMsgId > 0) {
          await ctx.api.deleteMessage(tgId, oldMsgId).catch(() => undefined);
        }
      })(),
      `delete_stale_verify_msg:${tgId}`,
    );

    const sent = await replyGuaranteed(
      ctx,
      tgId,
      'prompt_device_gate',
      `${tgBanner()} <b>One-Time Device Verification</b>\n\n` +
        tgQuoteLog(
          'DEVICE SHIELD REQUIRED',
          [
            'Force channels verified!',
            'Tap <b>Verify Device</b> below to run the one-time security scan.',
            'Once verified, this button clears automatically and your full menu unlocks.',
          ],
          EMOJI_IDS.alertDouble,
        ),
      temporaryVerifyDeviceMarkup(env),
    );

    if (sent?.message_id) {
      runInBackground(
        setSetting(env.DB, `verify_msg_id:${tgId}`, String(sent.message_id)),
        `save_verify_msg_id:${tgId}`,
      );
    }
  }

  // Strict live gate on every routine button: Force Channels -> Device Shield Epoch -> Allow
  // Admins (8838351233 + DB admins) always bypass Device Shield so panel access is never locked out.
  async function requireFullGate(ctx: Context, tgId: number): Promise<boolean> {
    const user = await getUser(env.DB, tgId);
    const isAdmin = await isAdminUser(env, tgId);
    if (!user || (!isAdmin && user.is_banned)) {
      await ctx.reply(`${tgEmoji(EMOJI_IDS.errorCross)} Account unavailable. Tap /start to register.`, {
        parse_mode: 'HTML',
      });
      return false;
    }

    if (isAdmin) return true;

    const gate = await verifyUserForceChannels(env, tgId, 'bot_start');
    if (!gate.passed && gate.missing.length > 0) {
      await replyGuaranteed(
        ctx,
        tgId,
        'rejoin_channels',
        tgQuoteLog(
          'RE-JOIN REQUIRED CHANNELS',
          formatForceJoinLines(gate.missing),
          EMOJI_IDS.warningTriangle,
        ),
        forceJoinInlineMarkup(gate.missing),
        gate.missing.map((c) => normalizeChannelId(c.chat_id)),
      );
      return false;
    }

    const settings = await getSettings(env.DB);
    const verified = await isUserDeviceVerified(env.DB, user, settings, false);
    if (!verified) {
      await promptTemporaryDeviceGate(ctx, tgId);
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
        `Live Funds Pool: <b>INR ${settings.total_funds}</b> · Device Epoch: <b>v${settings.device_epoch}</b>`,
        `Shield: <b>${settings.device_verify_enabled ? 'ON' : 'OFF'}</b> · Logs: <code>${escapeHtml(settings.logs_channel_id || 'Unset')}</code>`,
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

  const FALLBACK_SETTINGS: SettingsMap = {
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
    device_epoch: 1,
    logs_channel_id: '',
    total_funds: 0,
    extra_admin_ids: '',
    maintenance_mode: false,
  };

  // Admin-only diagnostic command: /debug-gate [optional_user_id] (also /debug_gate alias for Telegram command parser)
  bot.command(['debug-gate', 'debug_gate'], async (ctx) => {
    const tgId = ctx.from?.id;
    if (!tgId || !(await isAdminUser(env, tgId))) return;
    const rawArg = (ctx.match || '').trim();
    const parsedTarget = /^\d+$/.test(rawArg) ? Number(rawArg) : tgId;
    await sendForceChannelDiagnostics(ctx, parsedTarget, false);
  });

  // Main entry command: /start [ref_<tg_id>]
  // Sub-second, isolated try/catch guards, non-blocking background logs, guaranteed reply for 100% of users.
  bot.command('start', async (ctx) => {
    const from = ctx.from;
    if (!from) return;
    const tgId = from.id;
    let currentStep = 'init';

    try {
      // Clear any stale/stuck session state in background (never blocks /start reply)
      runInBackground(clearChatState(env.DB, tgId), `clear_state:${tgId}`);

      const payload = ctx.match?.trim() || '';
      let referrerId: number | null = null;
      if (payload.startsWith('ref_')) {
        const parsed = Number(payload.slice(4));
        if (Number.isSafeInteger(parsed) && parsed > 0 && parsed !== tgId) {
          referrerId = parsed;
        }
      }

      // Step 1: Upsert user (race-safe + isolated try/catch so a transient D1 blip never drops the reply)
      currentStep = 'upsert_user';
      const now = Date.now();
      let user: UserRow = {
        tg_id: tgId,
        username: from.username ?? null,
        first_name: from.first_name ?? null,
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
      let isNew = false;

      try {
        const upserted = await upsertUserProfile(env.DB, {
          tg_id: tgId,
          username: from.username,
          first_name: from.first_name,
          referrer_id: referrerId,
        });
        user = upserted.user;
        isNew = upserted.isNew;
      } catch (err) {
        console.error(`[start] user_id=${tgId} step=upsert_user error=${err instanceof Error ? err.message : String(err)}`);
      }

      // Fire-and-forget Logs Group event (NEVER awaited before replying!)
      if (isNew) {
        runInBackground(logNewUserJoined(env, user), `new_user_log:${tgId}`);
      }

      if (user.is_banned) {
        await replyGuaranteed(
          ctx,
          tgId,
          'banned',
          `${tgEmoji(EMOJI_IDS.errorCross)} <b>Account Suspended</b>\nAccess to ${BOT_HANDLE} is restricted.`,
        );
        return;
      }

      // Step 2: Run Force Channel check, settings fetch, and admin check CONCURRENTLY
      currentStep = 'concurrent_checks';
      const [gateResult, settingsResult, adminResult] = await Promise.allSettled([
        verifyUserForceChannels(env, tgId, 'bot_start'),
        getSettings(env.DB),
        isAdminUser(env, tgId),
      ]);

      const gate =
        gateResult.status === 'fulfilled'
          ? gateResult.value
          : (() => {
              console.error(`[start] user_id=${tgId} step=force_channels error=${String(gateResult.reason)}`);
              return { passed: true, missing: [] as ForceChannelRow[], disabledCount: 0 };
            })();

      const settings =
        settingsResult.status === 'fulfilled'
          ? settingsResult.value
          : (() => {
              console.error(`[start] user_id=${tgId} step=get_settings error=${String(settingsResult.reason)}`);
              return FALLBACK_SETTINGS;
            })();

      const isAdmin =
        adminResult.status === 'fulfilled'
          ? adminResult.value
          : (() => {
              console.error(`[start] user_id=${tgId} step=is_admin error=${String(adminResult.reason)}`);
              return tgId === PRIMARY_ADMIN_ID;
            })();

      // Stage 1 (MANDATORY ORDER: /start -> Join Channels -> Verify -> Device Verification -> Menu)
      // For non-admin users, ALWAYS show numbered Force Channel inline buttons + final Verify button.
      if (!isAdmin) {
        currentStep = 'reply_force_channels';
        const activeChannels = await getActiveChannels(env.DB, 'bot_start').catch(() => [] as ForceChannelRow[]);
        const channelsToShow = activeChannels.length > 0 ? activeChannels : gate.missing;
        await replyGuaranteed(
          ctx,
          tgId,
          'reply_force_channels',
          `${tgBanner()} <b>${APP_NAME}</b>\n\n` +
            tgQuoteLog(
              'COMPLETE MEMBERSHIP',
              formatForceJoinLines(
                channelsToShow,
                channelsToShow.length > 0
                  ? 'Join all required channels below (join requests count too), then tap <b>Verify</b>.'
                  : 'Membership check ready. Tap <b>Verify</b> below to continue to Device Verification.',
              ),
              EMOJI_IDS.warningTriangle,
            ),
          forceJoinInlineMarkup(channelsToShow),
          channelsToShow.map((c) => normalizeChannelId(c.chat_id)),
        );
        return;
      }

      // Stage 2: Only admins reach this point directly from /start (non-admins pass Verify -> Device Verification first).
      // Primary admin 8838351233 + DB admins always bypass Device Shield so panel access is never locked out.
      currentStep = 'device_check';
      const verified: boolean = isAdmin
        ? true
        : await isUserDeviceVerified(env.DB, user, settings, false).catch((err) => {
            console.error(`[start] user_id=${tgId} step=device_check error=${redactSensitive(err)}`);
            return !settings.device_verify_enabled || Boolean(user.device_verified);
          });

      if (!verified) {
        currentStep = 'reply_device_gate';
        await promptTemporaryDeviceGate(ctx, tgId);
        return;
      }

      // Stage 3: Both checks passed -> credit one-time bonus once & unlock Main Bot menu
      currentStep = 'credit_verified';
      let signupCredited = false;
      let displayUser = user;
      try {
        const credited = await creditVerifiedSignupAndReferral(env, tgId);
        signupCredited = credited.signupCredited;
        if (signupCredited) {
          displayUser = (await getUser(env.DB, tgId)) || user;
        }
      } catch (err) {
        console.error(`[start] user_id=${tgId} step=credit_verified error=${redactSensitive(err)}`);
      }

      currentStep = 'reply_main_menu';
      await replyGuaranteed(
        ctx,
        tgId,
        'reply_main_menu',
        `${tgBanner()} <b>Welcome to ${APP_NAME}</b>\n` +
          `<blockquote>` +
          `Member: <b>${escapeHtml(from.first_name || 'Member')}</b>\n` +
          `Vault Balance: <b>INR ${displayUser.balance}</b>\n` +
          `Live Funds Pool: <b>INR ${settings.total_funds}</b>\n` +
          `Referrals: <b>${displayUser.refer_count}</b>` +
          (signupCredited ? `\nOne-Time Bonus Credited: <b>INR ${settings.signup_bonus}</b>` : '') +
          `</blockquote>\n` +
          `${tgEmoji(EMOJI_IDS.tap)} Use the buttons below to navigate ${BOT_HANDLE}.`,
        mainReplyMarkup(isAdmin),
      );
    } catch (err) {
      console.error(`[start] user_id=${tgId} step=${currentStep} error=${redactSensitive(err)}`);
      await replyGuaranteed(
        ctx,
        tgId,
        'start_fallback',
        `Welcome to ${APP_NAME} (${BOT_HANDLE}). Tap /start again to refresh your menu.`,
        mainReplyMarkup(tgId === PRIMARY_ADMIN_ID),
      );
    }
  });

  bot.callbackQuery('verify_bot_start', async (ctx) => {
    const tgId = ctx.from.id;
    try {
      const gate = await verifyUserForceChannels(env, tgId, 'bot_start');
      if (!gate.passed && gate.missing.length > 0) {
        const missingIds = gate.missing.map((c) => normalizeChannelId(c.chat_id)).join(',');
        await ctx.answerCallbackQuery({
          text: `Join ${gate.missing.length} remaining channel(s) first.`,
          show_alert: true,
        }).catch(() => undefined);
        // Ensure the message keeps actionable side-by-side buttons + Verify Channels
        await ctx.editMessageReplyMarkup({
          reply_markup: forceJoinInlineMarkup(gate.missing) as NonNullable<Parameters<typeof ctx.editMessageReplyMarkup>[0]>['reply_markup'],
        }).catch((editErr) => {
          const msg = redactSensitive(editErr);
          if (!/message is not modified/i.test(msg)) {
            console.warn(`[verify_bot_start] editMessageReplyMarkup failed chat_id=${tgId} channel_ids=${missingIds} error=${msg}`);
          }
        });
        return;
      }

      await ctx.answerCallbackQuery({ text: 'Channels verified!' }).catch(() => undefined);
      runInBackground(ctx.deleteMessage(), `delete_verify_cb:${tgId}`);

      const [userRes, settingsRes, adminRes] = await Promise.allSettled([
        getUser(env.DB, tgId),
        getSettings(env.DB),
        isAdminUser(env, tgId),
      ]);

      const user = userRes.status === 'fulfilled' ? userRes.value : null;
      const settings = settingsRes.status === 'fulfilled' ? settingsRes.value : FALLBACK_SETTINGS;
      const isAdmin = adminRes.status === 'fulfilled' ? adminRes.value : tgId === PRIMARY_ADMIN_ID;

      let verified = isAdmin;
      if (!verified && user) {
        try {
          verified = await isUserDeviceVerified(env.DB, user, settings, isAdmin);
        } catch (err) {
          console.error(`[verify_bot_start] user_id=${tgId} step=device_check error=${redactSensitive(err)}`);
        }
      }

      if (!verified) {
        await promptTemporaryDeviceGate(ctx, tgId);
        return;
      }

      let signupCredited = false;
      let displayUser = user;
      try {
        const credited = await creditVerifiedSignupAndReferral(env, tgId);
        signupCredited = credited.signupCredited;
        if (signupCredited) {
          displayUser = (await getUser(env.DB, tgId)) || user;
        }
      } catch (err) {
        console.error(`[verify_bot_start] user_id=${tgId} step=credit error=${redactSensitive(err)}`);
      }

      await replyGuaranteed(
        ctx,
        tgId,
        'verify_bot_start_menu',
        `${tgBanner()} <b>Membership Verified</b>\n` +
          `<blockquote>` +
          (signupCredited ? `One-Time Bonus: <b>INR ${settings.signup_bonus}</b>\n` : '') +
          `Vault Balance: <b>INR ${displayUser?.balance ?? 0}</b>\n` +
          `Live Funds Pool: <b>INR ${settings.total_funds}</b>` +
          `</blockquote>`,
        mainReplyMarkup(isAdmin),
      );
    } catch (err) {
      console.error(`[verify_bot_start] user_id=${tgId} error=${redactSensitive(err)}`);
      await ctx.answerCallbackQuery({ text: 'Please try again', show_alert: false }).catch(() => undefined);
      await replyGuaranteed(ctx, tgId, 'verify_bot_start_fallback', `Membership checked. Tap /start to continue in ${BOT_HANDLE}.`);
    }
  });

  // ==================== MAIN REPLY KEYBOARD HANDLERS (100% BOT-FIRST) ====================
  bot.hears(/My Vault$/i, async (ctx) => {
    const tgId = ctx.from!.id;
    await clearChatState(env.DB, tgId);
    if (!(await requireFullGate(ctx, tgId))) return;
    const user = (await getUser(env.DB, tgId))!;
    const settings = await getSettings(env.DB);

    await ctx.reply(
      tgQuoteLog(
        'MY VAULT',
        [
          `Balance: <b>INR ${user.balance}</b>`,
          `Total Earned: <b>INR ${user.total_earned}</b>`,
          `Total Withdrawn: <b>INR ${user.total_withdrawn}</b>`,
          `Referrals: <b>${user.refer_count}</b>`,
          `Device Shield: <b>Verified (v${settings.device_epoch})</b>`,
          ...(user.pending_penalty > 0 ? [`Pending Penalty: <b>INR ${user.pending_penalty}</b>`] : []),
          `Live Funds Pool: <b>INR ${settings.total_funds}</b>`,
        ],
        EMOJI_IDS.balance,
      ),
      { parse_mode: 'HTML' },
    );
  });

  async function renderWithdrawMenu(ctx: Context, tgId: number, edit = false) {
    const user = (await getUser(env.DB, tgId))!;
    const settings = await getSettings(env.DB);
    const required = Math.max(settings.min_withdraw, settings.withdraw_amount);

    const text = tgQuoteLog(
      'INSTANT PLAY STORE PAYOUT',
      [
        `Vault Balance: <b>INR ${user.balance}</b>`,
        `Withdrawal Amount: <b>INR ${settings.withdraw_amount}</b> (Min INR ${required})`,
        `Live Funds Pool: <b>INR ${settings.total_funds}</b>`,
        `Delivery: <b>Instant code in private chat</b>`,
      ],
      EMOJI_IDS.playStorePrimary,
    );
    const markup = {
      inline_keyboard: [
        [
          inlineCbBtn('Withdraw Now', 'usr_withdraw_now', 'success', EMOJI_IDS.playStorePrimary),
          inlineCbBtn('Withdraw History', 'usr_wd_history', 'primary', EMOJI_IDS.bell),
        ],
      ],
    };

    if (edit) {
      await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: markup }).catch(async () => {
        await replyGuaranteed(ctx, tgId, 'withdraw_menu', text, markup);
      });
    } else {
      await replyGuaranteed(ctx, tgId, 'withdraw_menu', text, markup);
    }
  }

  bot.hears(/Withdraw$/i, async (ctx) => {
    const tgId = ctx.from!.id;
    await clearChatState(env.DB, tgId);
    if (!(await requireFullGate(ctx, tgId))) return;
    await renderWithdrawMenu(ctx, tgId, false);
  });

  bot.callbackQuery('usr_withdraw_menu', async (ctx) => {
    const tgId = ctx.from.id;
    if (!(await requireFullGate(ctx, tgId))) {
      await ctx.answerCallbackQuery({ text: 'Complete verification first', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery().catch(() => undefined);
    await renderWithdrawMenu(ctx, tgId, true);
  });

  bot.callbackQuery('usr_withdraw_now', async (ctx) => {
    const tgId = ctx.from.id;
    if (!(await requireFullGate(ctx, tgId))) {
      await ctx.answerCallbackQuery({ text: 'Complete verification first', show_alert: true });
      return;
    }
    const user = (await getUser(env.DB, tgId))!;
    const settings = await getSettings(env.DB);
    const required = Math.max(settings.min_withdraw, settings.withdraw_amount);
    const shortfall = Math.max(0, required - user.balance);
    const canClaim =
      !settings.maintenance_mode &&
      user.balance >= required &&
      settings.total_funds >= settings.withdraw_amount;

    const statusLine = settings.maintenance_mode
      ? 'Status: <b>Withdrawals temporarily paused for maintenance</b>'
      : user.balance < required
        ? `Status: <b>Need INR ${shortfall} more balance to withdraw</b>`
        : settings.total_funds < settings.withdraw_amount
          ? 'Status: <b>Live Funds Pool is refilling — try again shortly</b>'
          : 'Status: <b>Ready for instant Play Store delivery</b>';

    const rows: StyledInlineButton[][] = [];
    if (canClaim) {
      rows.push([
        inlineCbBtn(
          `Confirm Withdraw INR ${settings.withdraw_amount}`,
          'usr_withdraw_instant',
          'success',
          EMOJI_IDS.verifiedGreen,
        ),
      ]);
    }
    rows.push([
      inlineCbBtn('Withdraw History', 'usr_wd_history', 'primary', EMOJI_IDS.bell),
      inlineCbBtn('Back', 'usr_withdraw_menu', 'primary', EMOJI_IDS.arrow),
    ]);

    const text = tgQuoteLog(
      'WITHDRAW NOW',
      [
        `Your Balance: <b>INR ${user.balance}</b>`,
        `Payout Size: <b>INR ${settings.withdraw_amount}</b> (Fee INR ${settings.withdraw_fee})`,
        `Play Store RC Value: <b>INR ${settings.net_rc_value}</b>`,
        `Live Funds Pool: <b>INR ${settings.total_funds}</b>`,
        statusLine,
      ],
      EMOJI_IDS.cashAlt,
    );

    await ctx.answerCallbackQuery().catch(() => undefined);
    await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: { inline_keyboard: rows } }).catch(async () => {
      await replyGuaranteed(ctx, tgId, 'withdraw_now', text, { inline_keyboard: rows });
    });
  });

  bot.callbackQuery('usr_withdraw_instant', async (ctx) => {
    const tgId = ctx.from.id;
    if (!(await requireFullGate(ctx, tgId))) {
      await ctx.answerCallbackQuery({ text: 'Complete verification first', show_alert: true });
      return;
    }
    const idemKey = `cb:${ctx.callbackQuery.message?.message_id ?? 0}:${ctx.callbackQuery.id.slice(0, 16)}`;
    const res = await processInstantStockWithdrawal(env, tgId, { sendBotReceipt: false, idempotencyKey: idemKey });
    if (!res.ok || !res.withdrawal) {
      await ctx.answerCallbackQuery({ text: res.error || 'Payout unavailable', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery({ text: 'Code delivered!' });
    const receiptHtml = tgQuoteLog(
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
    );
    const receiptMarkup = {
      inline_keyboard: [
        [
          inlineCbBtn('Withdraw History', 'usr_wd_history', 'primary', EMOJI_IDS.bell),
          inlineCbBtn('Back', 'usr_withdraw_menu', 'primary', EMOJI_IDS.arrow),
        ],
      ],
    };
    await ctx.editMessageText(receiptHtml, { parse_mode: 'HTML', reply_markup: receiptMarkup }).catch(async () => {
      await replyGuaranteed(ctx, tgId, 'withdraw_receipt', receiptHtml, receiptMarkup);
    });
  });

  bot.callbackQuery('usr_wd_history', async (ctx) => {
    const tgId = ctx.from.id;
    const { results } = await env.DB
      .prepare('SELECT id, gross_amount, net_rc_value, masked_code, status FROM withdrawals WHERE tg_id = ? ORDER BY id DESC LIMIT 8')
      .bind(tgId)
      .all<Pick<WithdrawalRow, 'id' | 'gross_amount' | 'net_rc_value' | 'masked_code' | 'status'>>();
    const lines = (results || []).map(
      (w) => `#${w.id} · INR ${w.gross_amount} (RC INR ${w.net_rc_value}) · <code>${escapeHtml(w.masked_code)}</code> · ${escapeHtml(w.status)}`,
    );
    const text = tgQuoteLog('WITHDRAW HISTORY', lines.length ? lines : ['No withdrawals yet.'], EMOJI_IDS.bell);
    const markup = {
      inline_keyboard: [
        [
          inlineCbBtn('Withdraw Now', 'usr_withdraw_now', 'success', EMOJI_IDS.playStorePrimary),
          inlineCbBtn('Back', 'usr_withdraw_menu', 'primary', EMOJI_IDS.arrow),
        ],
      ],
    };
    await ctx.answerCallbackQuery().catch(() => undefined);
    await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: markup }).catch(async () => {
      await replyGuaranteed(ctx, tgId, 'withdraw_history', text, markup);
    });
  });

  bot.hears(/(?:Link )?Refer$/i, async (ctx) => {
    const tgId = ctx.from!.id;
    await clearChatState(env.DB, tgId);
    if (!(await requireFullGate(ctx, tgId))) return;
    const user = (await getUser(env.DB, tgId))!;
    const settings = await getSettings(env.DB);
    const refLink = getReferralLink(tgId, env);
    const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(refLink)}&text=${encodeURIComponent(`Join ${APP_NAME} (${BOT_HANDLE}) and earn rewards!`)}`;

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
    if (!(await requireFullGate(ctx, tgId))) return;
    await setChatState(env.DB, tgId, { action: 'user_giftcode' });
    await ctx.reply(
      tgQuoteLog('REDEEM GIFT CODE', ['Send your gift code directly in chat now.'], EMOJI_IDS.gift),
      { parse_mode: 'HTML', reply_markup: cancelInlineMarkup('usr_cancel_state') },
    );
  });

  bot.hears(/Bonus & Rules$/i, async (ctx) => {
    const tgId = ctx.from!.id;
    await clearChatState(env.DB, tgId);
    if (!(await requireFullGate(ctx, tgId))) return;
    const settings = await getSettings(env.DB);
    const status = await getOneTimeBonusStatus(env, tgId);

    const kb: StyledInlineButton[][] = [];
    if (!status.claimed && status.deviceVerified) {
      kb.push([inlineCbBtn(`Claim One-Time INR ${status.amount} Bonus`, 'usr_bonus_claim', 'success', EMOJI_IDS.bolt)]);
    }

    await ctx.reply(
      tgQuoteLog(
        'BONUS & RULES',
        [
          `One-Time Verify Bonus: <b>INR ${status.amount}</b> (${status.claimed ? 'Already Claimed' : status.deviceVerified ? 'Ready to Claim!' : 'Unlocks after Device Verification'})`,
          `Referral Bonus: <b>INR ${settings.refer_bonus}</b> per verified join (credited once)`,
          `Min Withdrawal: <b>INR ${Math.max(settings.min_withdraw, settings.withdraw_amount)}</b> (Instant code)`,
          `Leave Penalty: <b>INR ${settings.leave_penalty}</b> if leaving within <b>${settings.leave_window_hours}h</b>`,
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
    if (!(await requireFullGate(ctx, ctx.from.id))) {
      await ctx.answerCallbackQuery({ text: 'Complete verification first', show_alert: true });
      return;
    }
    const res = await claimOneTimeVerifyBonus(env, ctx.from.id);
    if (!res.ok) {
      await ctx.answerCallbackQuery({ text: res.error || 'Bonus already claimed', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery({ text: `Claimed INR ${res.reward}!` });
    await ctx.editMessageText(
      tgQuoteLog(
        'ONE-TIME BONUS CLAIMED',
        [
          `Credited: <b>INR ${res.reward}</b>`,
          `New Balance: <b>INR ${res.newBalance}</b>`,
        ],
        EMOJI_IDS.verifiedGreen,
      ),
      { parse_mode: 'HTML' },
    );
  });

  // Replaces permanent "Open App" button: Live Funds Pool & Stats inside chat (never exposes raw stock!)
  bot.hears(/Live Funds$/i, async (ctx) => {
    const tgId = ctx.from!.id;
    await clearChatState(env.DB, tgId);
    if (!(await requireFullGate(ctx, tgId))) return;
    const settings = await getSettings(env.DB);
    const stats = await env.DB
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM users WHERE is_banned = 0) AS active_users,
          (SELECT COUNT(*) FROM withdrawals WHERE status IN ('completed', 'approved')) AS total_payouts`,
      )
      .first<{ active_users: number; total_payouts: number }>();
    const { results: leaders } = await env.DB
      .prepare('SELECT tg_id, first_name, refer_count FROM users WHERE is_banned = 0 ORDER BY refer_count DESC, total_earned DESC LIMIT 5')
      .all<{ tg_id: number; first_name: string | null; refer_count: number }>();

    const capacity = Math.max(0, Math.floor(settings.total_funds / Math.max(1, settings.withdraw_amount)));
    const topLines = (leaders || []).map(
      (u, idx) => `${idx + 1}. <b>${escapeHtml(u.first_name || `User ${u.tg_id}`)}</b> — ${u.refer_count} refs`,
    );

    await ctx.reply(
      tgQuoteLog(
        'LIVE FUNDS & STATS',
        [
          `Live Funds Pool: <b>INR ${settings.total_funds}</b>`,
          `Withdrawal Size: <b>INR ${settings.withdraw_amount}</b> (Capacity: <b>${capacity}</b> payouts)`,
          `Active Members: <b>${stats?.active_users ?? 0}</b> · Payouts Delivered: <b>${stats?.total_payouts ?? 0}</b>`,
          ...(topLines.length ? ['', '<b>Top Referrers:</b>', ...topLines] : []),
        ],
        EMOJI_IDS.hundred,
      ),
      { parse_mode: 'HTML' },
    );
  });

  bot.callbackQuery('usr_cancel_state', async (ctx) => {
    await clearChatState(env.DB, ctx.from.id);
    await ctx.answerCallbackQuery({ text: 'Cancelled' });
    await ctx.deleteMessage().catch(() => undefined);
  });

  // ==================== ADMIN PANEL (STRICT ACCESS CONTROL: 8838351233 + DB ADMINS) ====================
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

  // 1. Instant RC Stock Inventory Manager (Admin ONLY)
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
      tgQuoteLog('CREATE GIFT CODE', ['Send in one line:', '<code>CODE REWARD MAX_CLAIMS</code>'], EMOJI_IDS.gift),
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
          `Device Epoch: <b>v${s.device_epoch}</b>`,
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
      tgQuoteLog('LINK USERS & BAN', ['Tap a user button to toggle Ban/Unban, or lookup by TG ID.'], EMOJI_IDS.referLinkBadge),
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

  // 7. Universal Force Channels
  bot.callbackQuery('adm_channels', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    await repairAndNormalizeForceChannels(env.DB).catch(() => undefined);
    const channels = await getChannelsWithCounts(env.DB);
    const lines = channels.map((c) => {
      const statusTag = !c.is_active ? '[DISABLED]' : !c.bot_is_admin ? '[NOT ADMIN]' : '[ACTIVE]';
      const linkWarn = resolveChannelButtonUrl(c) ? '' : ' [NO LINK]';
      return (
        `${statusTag}${linkWarn} [${c.stage}] <b>${escapeHtml(c.title)}</b> (<code>${escapeHtml(normalizeChannelId(c.chat_id))}</code>) — <b>${c.join_count ?? 0}</b> joined` +
        ((c.pending_request_count ?? 0) > 0 ? ` · <b>${c.pending_request_count}</b> pending req` : '')
      );
    });
    const kb: StyledInlineButton[][] = [
      [
        inlineCbBtn('Add Channel', 'adm_ch_add', 'success', EMOJI_IDS.telegram),
        inlineCbBtn('Sync Admin Health', 'adm_ch_sync', 'primary', EMOJI_IDS.verifiedGreen),
      ],
      [
        inlineCbBtn('Debug Gate', 'adm_ch_debug', 'primary', EMOJI_IDS.wrench),
        inlineCbBtn('Repair DB', 'adm_ch_repair', 'primary', EMOJI_IDS.bolt),
      ],
      ...channels.map((c) => [inlineCbBtn(`Remove ${c.title}`, `adm_ch_del:${c.id}`, 'danger', EMOJI_IDS.errorCross)]),
      ...(channels.length > 0
        ? [[inlineCbBtn('Hard Reset All Channels', 'adm_ch_reset_ask', 'danger', EMOJI_IDS.trash)]]
        : []),
      [inlineCbBtn('Back', 'adm_home', 'primary', EMOJI_IDS.arrow)],
    ];
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(
      tgQuoteLog('FORCE CHANNELS', lines.length ? lines : ['No force channels configured.'], EMOJI_IDS.telegram),
      { parse_mode: 'HTML', reply_markup: { inline_keyboard: kb } },
    );
  });

  bot.callbackQuery('adm_ch_debug', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    await ctx.answerCallbackQuery({ text: 'Running live gate diagnostics...' });
    await sendForceChannelDiagnostics(ctx, ctx.from.id, true);
  });

  bot.callbackQuery('adm_ch_repair', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const summary = await repairAndNormalizeForceChannels(env.DB);
    await ctx.answerCallbackQuery({
      text: `Fixed ${summary.repaired}, purged ${summary.purged}, deduped ${summary.deduped}, joins ${summary.migratedJoins}`,
      show_alert: true,
    });
    await sendForceChannelDiagnostics(ctx, ctx.from.id, true);
  });

  bot.callbackQuery('adm_ch_reset_ask', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(
      tgQuoteLog(
        'HARD RESET FORCE CHANNELS',
        [
          'This removes ALL rows from force_channels and channel_joins.',
          'Users will pass straight to Device Verification until you add fresh channels.',
        ],
        EMOJI_IDS.warningTriangle,
      ),
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [inlineCbBtn('YES, WIPE ALL CHANNELS', 'adm_ch_reset_go', 'danger', EMOJI_IDS.trash)],
            [inlineCbBtn('Cancel', 'adm_channels', 'primary', EMOJI_IDS.errorCross)],
          ],
        },
      },
    );
  });

  bot.callbackQuery('adm_ch_reset_go', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const res = await resetForceChannelsHard(env, ctx.from.id);
    await ctx.answerCallbackQuery({
      text: `Cleared ${res.deletedChannels} channel(s) & ${res.deletedJoins} join record(s).`,
      show_alert: true,
    });
    await renderAdminHome(ctx, true);
  });

  bot.callbackQuery('adm_ch_add', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(
      tgQuoteLog('CHOOSE CHANNEL STAGE', ['Select where this channel should be enforced:'], EMOJI_IDS.telegram),
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [
              inlineCbBtn('Bot Start Gate', 'adm_ch_stage:bot_start', 'success', EMOJI_IDS.bolt),
              inlineCbBtn('Verify Gate', 'adm_ch_stage:app_open', 'primary', EMOJI_IDS.verifiedBadge),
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
        `ADD ${stage === 'bot_start' ? 'BOT START' : 'VERIFY GATE'} CHANNEL`,
        [
          'Send ANY format below:',
          '• Numeric ID: <code>-1001234567890</code>',
          '• Username: <code>@mychannel</code>',
          '• Public link: <code>https://t.me/mychannel</code>',
          '• Private invite: <code>https://t.me/+AbCdEf...</code>',
          '• Or forward any message from that channel.',
        ],
        EMOJI_IDS.telegram,
      ),
      { parse_mode: 'HTML', reply_markup: cancelInlineMarkup('adm_channels') },
    );
  });

  bot.callbackQuery('adm_ch_sync', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    await repairAndNormalizeForceChannels(env.DB).catch(() => undefined);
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
      tgQuoteLog('TEST QUOTE LOG', [`Triggered by admin <code>${ctx.from.id}</code>`, `Bot: ${BOT_HANDLE}`], EMOJI_IDS.verifiedGreen),
    );
    await ctx.answerCallbackQuery({ text: res.sent ? 'Test log sent!' : `Failed: ${res.error || 'check ID'}`, show_alert: true });
  });

  // 9. Device Shield (Single Reset + Global "Re-Verify All Devices" via device_epoch)
  bot.callbackQuery('adm_devices', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const s = await getSettings(env.DB);
    const flagged = (await env.DB.prepare('SELECT COUNT(*) AS c FROM device_bindings WHERE flagged = 1').first<{ c: number }>())?.c ?? 0;
    const bound = (await env.DB.prepare('SELECT COUNT(*) AS c FROM device_bindings').first<{ c: number }>())?.c ?? 0;
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(
      tgQuoteLog(
        'DEVICE SHIELD',
        [
          `Enforcement: <b>${s.device_verify_enabled ? 'ON' : 'OFF'}</b>`,
          `Global Epoch: <b>v${s.device_epoch}</b>`,
          `Bound Devices: <b>${bound}</b> · Flagged Duplicates: <b>${flagged}</b>`,
        ],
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
              inlineCbBtn('Reset Single User', 'adm_dev_reset', 'primary', EMOJI_IDS.referLinkBadge),
            ],
            [inlineCbBtn('Re-Verify All Devices', 'adm_dev_reset_all_ask', 'danger', EMOJI_IDS.warningTriangle)],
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
    await ctx.reply(tgQuoteLog('RESET SINGLE DEVICE', ['Send the numeric Telegram User ID to force re-verification.'], EMOJI_IDS.alertDouble), {
      parse_mode: 'HTML',
      reply_markup: cancelInlineMarkup('adm_devices'),
    });
  });

  bot.callbackQuery('adm_dev_reset_all_ask', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const s = await getSettings(env.DB);
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(
      tgQuoteLog(
        'CONFIRM GLOBAL RE-VERIFY',
        [
          `Current Epoch: <b>v${s.device_epoch}</b> -> Next Epoch: <b>v${s.device_epoch + 1}</b>`,
          'All existing device bindings will be cleared.',
          'Every user will be required to pass the one-time Mini App Device Verification gate again.',
        ],
        EMOJI_IDS.warningTriangle,
      ),
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [inlineCbBtn('YES, RE-VERIFY ALL', 'adm_dev_reset_all_go', 'danger', EMOJI_IDS.warningTriangle)],
            [inlineCbBtn('Cancel', 'adm_devices', 'success', EMOJI_IDS.errorCross)],
          ],
        },
      },
    );
  });

  bot.callbackQuery('adm_dev_reset_all_go', async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const res = await resetAllDeviceVerifications(env, ctx.from.id);
    await ctx.answerCallbackQuery({ text: `Global epoch updated to v${res.newEpoch}`, show_alert: true });
    await renderAdminHome(ctx, true);
  });

  // 10. Rules & Live Funds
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
          `One-Time Verify Bonus: <b>INR ${s.signup_bonus}</b> · Refer: <b>INR ${s.refer_bonus}</b>`,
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
              inlineCbBtn('Verify Bonus', 'adm_set_rule:signup_bonus', 'primary', EMOJI_IDS.gift),
              inlineCbBtn('Refer Reward', 'adm_set_rule:refer_bonus', 'primary', EMOJI_IDS.referLinkBadge),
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

  const ALLOWED_RULE_KEYS = new Set([
    'total_funds',
    'withdraw_amount',
    'signup_bonus',
    'refer_bonus',
    'leave_penalty',
    'leave_window_hours',
  ]);

  bot.callbackQuery(/^adm_set_rule:([a-z_]+)$/, async (ctx) => {
    if (!(await isAdminUser(env, ctx.from.id))) return ctx.answerCallbackQuery({ text: 'Denied', show_alert: true });
    const key = ctx.match[1];
    if (!ALLOWED_RULE_KEYS.has(key)) return ctx.answerCallbackQuery({ text: 'Invalid rule key', show_alert: true });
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
    await removePersistentMenuButton(env);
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
          'Live Funds Pool resets to INR 0 and Device Epoch resets to v1.',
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
    await ctx.answerCallbackQuery({ text: 'Clean wipe complete!', show_alert: true });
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
      if (!(await requireFullGate(ctx, tgId))) return;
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

    if (!(await isAdminUser(env, tgId))) {
      await clearChatState(env.DB, tgId);
      return;
    }

    // Universal Force Channel wizard (supports forwarded messages from private/approval channels)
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

      if (forwardChat?.id) candidateInput = String(forwardChat.id);
      if (!candidateInput) {
        await ctx.reply('Send a channel ID, @username, t.me link, or forward a message from the channel.');
        return;
      }

      const res = await resolveAndSaveForceChannel(env, candidateInput, stage, {
        inviteLinkOverride: inviteOverride,
        titleOverride: forwardChat?.title,
      });

      if (res.needsChatId && res.inviteLink) {
        await setChatState(env.DB, tgId, { action: 'adm_add_channel', data: { stage, inviteLink: res.inviteLink } });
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

      const resolvedUrl = resolveChannelButtonUrl(res.channel);
      await ctx.reply(
        tgQuoteLog(
          'FORCE CHANNEL ADDED',
          [
            `Title: <b>${escapeHtml(res.channel.title)}</b>`,
            `Chat ID: <code>${escapeHtml(normalizeChannelId(res.channel.chat_id))}</code>`,
            `Stage: <b>${res.channel.stage}</b>`,
            ...(resolvedUrl ? [`Link: <code>${escapeHtml(resolvedUrl)}</code>`] : ['Warning: <b>No valid invite link — users may not see a Join button until updated.</b>']),
          ],
          resolvedUrl ? EMOJI_IDS.verifiedGreen : EMOJI_IDS.warningTriangle,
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
        tgQuoteLog(`ADD INR ${denom} RC STOCK`, ['Paste Play Store redeem codes separated by new lines.'], EMOJI_IDS.playStorePrimary),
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
          [`Denomination: <b>INR ${denom}</b>`, `Added: <b>${inserted}</b> unused code(s)`, `Duplicates Skipped: <b>${lines.length - inserted}</b>`],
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
      if (!Number.isSafeInteger(targetId) || targetId <= 0) {
        await ctx.reply('Send a valid numeric Telegram User ID.');
        return;
      }
      await resetSingleUserDevice(env, targetId, tgId);
      await ctx.reply(`Device reset for <code>${targetId}</code>. They must re-verify on next /start.`, { parse_mode: 'HTML' });
    } else if (state.action === 'adm_edit_rule' && typeof state.data?.key === 'string') {
      const key = state.data.key;
      if (!ALLOWED_RULE_KEYS.has(key)) {
        await ctx.reply('Invalid rule setting.');
        return;
      }
      const num = Number(text);
      if (!Number.isFinite(num) || num < 0) {
        await ctx.reply('Send a valid non-negative number.');
        return;
      }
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
