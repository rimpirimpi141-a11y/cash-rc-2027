// Centralized Telegram custom emoji IDs for CASH RC 2027.
// All bot messages strictly use HTML parse_mode with <tg-emoji emoji-id="ID">.</tg-emoji>
// Zero static Unicode emojis are emitted in bot message copy.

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
} as const;

export function tgEmoji(id: string): string {
  return `<tg-emoji emoji-id="${id}">.</tg-emoji>`;
}

export function tgBanner(): string {
  return EMOJI_IDS.banner.map((id) => tgEmoji(id)).join('');
}

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
