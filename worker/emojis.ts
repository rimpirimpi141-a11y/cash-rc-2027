// Clean, universally supported standard Unicode emojis for Cashredeem (@LCcodeapp).
// Zero Telegram Premium custom emoji IDs (<tg-emoji> / icon_custom_emoji_id) so every client
// renders crisp icons with ZERO CUSTOM_EMOJI_INVALID / DOCUMENT_INVALID / ENTITY_TEXT_INVALID errors.

export const EMOJI_IDS = {
  banner: ['🎉', '✨', '🔥'] as const,
  verifiedBadge: '🛡️',
  verifiedGreen: '✅',
  errorCross: '❌',
  warningTriangle: '⚠️',
  alertDouble: '🚨',
  balance: '💰',
  cashAlt: '💸',
  bell: '🔔',
  tap: '👇',
  telegram: '📣',
  playStorePrimary: '🎮',
  playStoreAlt: '💳',
  gift: '🎁',
  arrow: '⬅️',
  referChain: '🔗',
  referLinkBadge: '👥',
  shareArrow: '📤',
  hundred: '📊',
  bolt: '⚡',
  newBadge: '🆕',
  fire: '🔥',
  megaphone: '📢',
  wrench: '🔧',
  trash: '🗑️',
} as const;

/**
 * Returns a clean standard Unicode emoji directly (never emits unsupported <tg-emoji> markup).
 */
export function tgEmoji(emoji: string): string {
  const cleaned = String(emoji || '').trim();
  return cleaned || '✨';
}

export function tgBanner(): string {
  return EMOJI_IDS.banner.join('');
}

export function escapeHtml(input: unknown): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Formats an attractive Telegram quote/blockquote log entry with safe HTML escaping.
 */
export function tgQuoteLog(title: string, lines: string[], icon: string = EMOJI_IDS.bell): string {
  const safeLines = lines
    .map((l) => String(l ?? '').trim())
    .filter((l) => l.length > 0)
    .join('\n');
  const body = safeLines || '—';
  return `${tgEmoji(icon)} <b>${escapeHtml(title)}</b>\n<blockquote>${body}</blockquote>`;
}

export function isTelegramEntityError(description: string): boolean {
  return /ENTITY_TEXT_INVALID|CUSTOM_EMOJI_INVALID|DOCUMENT_INVALID|can't parse entities|parse entities|can't find end of the entity|unsupported start tag|unexpected end tag|ENTITY_/i.test(
    description,
  );
}

export function isTelegramButtonStyleError(description: string): boolean {
  return /BUTTON_CUSTOM_EMOJI_INVALID|BUTTON_STYLE_INVALID|BUTTON_TYPE_INVALID|STYLE_INVALID|CUSTOM_EMOJI|icon_custom_emoji_id|wrong type of the web page content|Bad Request: can't parse reply keyboard|reply_markup|KEYBOARD_|INLINE_KEYBOARD/i.test(
    description,
  );
}

/**
 * Strips Telegram HTML tags and any legacy <tg-emoji> wrappers (keeping clean Unicode fallbacks)
 * so messages deliver reliably as plain text if Telegram ever rejects HTML entities.
 */
export function stripTelegramHtml(html: string): string {
  return String(html ?? '')
    .replace(/<tg-emoji\b[^>]*>([\s\S]*?)<\/tg-emoji>/gi, '$1')
    .replace(/<\/?blockquote[^>]*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
