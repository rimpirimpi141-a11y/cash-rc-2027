// Centralized Telegram Premium custom emoji IDs for Cashredeem (@LCcodeapp).
// Every <tg-emoji emoji-id="ID">...</tg-emoji> uses a valid single Unicode emoji fallback
// (non-emoji text triggers Telegram 400 ENTITY_TEXT_INVALID).
// Source premium IDs are preserved permanently; plain Unicode fallback happens ONLY on
// explicit Telegram 400/403 retry failure.

export const EMOJI_IDS = {
  banner: ['6104686563994638134', '6105094813521025036', '6105114939737773682'] as const,
  verifiedBadge: '6105180055736948581',
  verifiedGreen: '6316669313453397575',
  errorCross: '6318951216692860362',
  warningTriangle: '6318698779990038427',
  alertDouble: '5041992177563993101',
  balance: '6105117521013117800',
  cashAlt: '5039644681583985437',
  bell: '6105151730427631960',
  tap: '6104948299301655699',
  telegram: '5471949924658588235',
  playStorePrimary: '5469931148295547357',
  playStoreAlt: '5041975203853239332',
  gift: '5042341817966658405',
  arrow: '5042101437237036298',
  referChain: '5042297717242463211',
  referLinkBadge: '6318822895954957691',
  shareArrow: '6319108352366352269',
  hundred: '5042003580702164014',
  bolt: '5041852827350074289',
  newBadge: '5039789890133296083',
  fire: '5041888071851705019',
  megaphone: '5039600026809009149',
  wrench: '🔧',
  trash: '🗑️',
} as const;

const EMOJI_FALLBACKS: Record<string, string> = {
  '6104686563994638134': '🎉',
  '6105094813521025036': '✨',
  '6105114939737773682': '🔥',
  [EMOJI_IDS.verifiedBadge]: '✅',
  [EMOJI_IDS.verifiedGreen]: '✅',
  [EMOJI_IDS.errorCross]: '❌',
  [EMOJI_IDS.warningTriangle]: '⚠️',
  [EMOJI_IDS.alertDouble]: '🚨',
  [EMOJI_IDS.balance]: '💰',
  [EMOJI_IDS.cashAlt]: '💸',
  [EMOJI_IDS.bell]: '🔔',
  [EMOJI_IDS.tap]: '👉',
  [EMOJI_IDS.telegram]: '📣',
  [EMOJI_IDS.playStorePrimary]: '🎮',
  [EMOJI_IDS.playStoreAlt]: '💳',
  [EMOJI_IDS.gift]: '🎁',
  [EMOJI_IDS.arrow]: '➡️',
  [EMOJI_IDS.referChain]: '🔗',
  [EMOJI_IDS.referLinkBadge]: '👥',
  [EMOJI_IDS.shareArrow]: '📤',
  [EMOJI_IDS.hundred]: '💯',
  [EMOJI_IDS.bolt]: '⚡',
  [EMOJI_IDS.newBadge]: '🆕',
  [EMOJI_IDS.fire]: '🔥',
  [EMOJI_IDS.megaphone]: '📢',
};

export function isCustomEmojiId(value: string | undefined): value is string {
  return typeof value === 'string' && /^\d{10,}$/.test(value.trim());
}

export function getEmojiFallback(idOrEmoji: string): string {
  const cleaned = String(idOrEmoji || '').trim();
  if (!cleaned) return '✨';
  return EMOJI_FALLBACKS[cleaned] || (isCustomEmojiId(cleaned) ? '✨' : cleaned);
}

export function tgEmoji(idOrEmoji: string): string {
  const cleaned = String(idOrEmoji || '').trim();
  if (!isCustomEmojiId(cleaned)) {
    return cleaned || '✨';
  }
  const fallback = EMOJI_FALLBACKS[cleaned] || '✨';
  return `<tg-emoji emoji-id="${cleaned}">${fallback}</tg-emoji>`;
}

export function tgBanner(): string {
  return EMOJI_IDS.banner.map((id) => tgEmoji(id)).join('');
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
export function tgQuoteLog(title: string, lines: string[], iconId: string = EMOJI_IDS.bell): string {
  const safeLines = lines
    .map((l) => String(l ?? '').trim())
    .filter((l) => l.length > 0)
    .join('\n');
  const body = safeLines || '—';
  return `${tgEmoji(iconId)} <b>${escapeHtml(title)}</b>\n<blockquote>${body}</blockquote>`;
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
 * Strips Telegram HTML tags and <tg-emoji> wrappers (keeping valid Unicode emoji fallbacks)
 * so messages deliver cleanly as plain text if Telegram rejects HTML entities on a 400/403 retry.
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
