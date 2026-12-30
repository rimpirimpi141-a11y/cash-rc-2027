import type { DeviceSignals } from '../types';

export const BOT_HANDLE = '@cashrc2027app';
export const REFERRAL_BOT_USERNAME = 'CashRC2027Bot';
export const BOT_LINK = `https://t.me/${REFERRAL_BOT_USERNAME}`;

export function getReferralLink(tgId: number): string {
  return `${BOT_LINK}?start=ref_${tgId}`;
}

export const DEFAULT_MINI_APP_URL = 'https://cashrc2027.ai.studio';
export const MINI_APP_URL =
  ((import.meta.env?.VITE_MINI_APP_URL as string | undefined) || '').trim().replace(/\/+$/, '') ||
  DEFAULT_MINI_APP_URL;

interface TelegramWebAppUser {
  id?: number;
  first_name?: string;
  username?: string;
}

interface TelegramWebApp {
  initData?: string;
  initDataUnsafe?: { user?: TelegramWebAppUser };
  platform?: string;
  version?: string;
  ready?: () => void;
  expand?: () => void;
  close?: () => void;
  setHeaderColor?: (c: string) => void;
  setBackgroundColor?: (c: string) => void;
}

export interface TelegramContext {
  sdkLoaded: boolean;
  insideTelegram: boolean;
  platform: string;
  initData: string;
  unsafeUserId?: number;
  unsafeFirstName?: string;
}

function getWebApp(): TelegramWebApp | undefined {
  return (window as unknown as { Telegram?: { WebApp?: TelegramWebApp } }).Telegram?.WebApp;
}

function extractTgWebAppDataFromUrl(): string {
  try {
    const hashRaw = window.location.hash.replace(/^#/, '');
    if (hashRaw) {
      const hashParams = new URLSearchParams(hashRaw);
      const fromHash = hashParams.get('tgWebAppData');
      if (fromHash && fromHash.trim().length > 0) return fromHash.trim();
    }
    const searchParams = new URLSearchParams(window.location.search);
    const fromSearch = searchParams.get('tgWebAppData');
    if (fromSearch && fromSearch.trim().length > 0) return fromSearch.trim();
  } catch {
    // Ignore URL parsing errors
  }
  return '';
}

export function readTelegramContext(): TelegramContext {
  const tg = getWebApp();
  const sdkInitData = (tg?.initData || '').trim();
  const urlInitData = extractTgWebAppDataFromUrl();
  const initData = sdkInitData || urlInitData;
  const platform = (tg?.platform || '').trim();
  const unsafeUser = tg?.initDataUnsafe?.user;
  const unsafeUserId =
    unsafeUser && typeof unsafeUser.id === 'number' && unsafeUser.id > 0 ? unsafeUser.id : undefined;

  // Strictly true only when real Telegram WebApp context is present
  const hasRealPlatform = Boolean(platform && platform !== 'unknown');
  const insideTelegram = initData.length > 0 || (hasRealPlatform && Boolean(unsafeUserId));

  return {
    sdkLoaded: Boolean(tg),
    insideTelegram,
    platform: platform || 'unknown',
    initData,
    unsafeUserId,
    unsafeFirstName: unsafeUser?.first_name,
  };
}

/**
 * Waits briefly for Telegram's WebApp SDK (window.Telegram.WebApp) to initialize
 * before deciding whether the page was opened inside Telegram or externally.
 */
export async function waitForTelegramContext(timeoutMs = 1500): Promise<TelegramContext> {
  const started = Date.now();
  let ctx = readTelegramContext();
  if (ctx.initData.length > 0) return ctx;

  while (Date.now() - started < timeoutMs) {
    await new Promise<void>((resolve) => window.setTimeout(resolve, 60));
    ctx = readTelegramContext();
    if (ctx.initData.length > 0) return ctx;
    // If SDK is loaded with a real platform and user ID, give it one short extra cycle for initData
    if (ctx.sdkLoaded && ctx.platform !== 'unknown' && ctx.unsafeUserId && Date.now() - started > 500) {
      return ctx;
    }
  }
  return ctx;
}

export function getTelegramInitData(): string {
  return readTelegramContext().initData;
}

export function initTelegramWebApp() {
  const tg = getWebApp();
  if (tg) {
    tg.ready?.();
    tg.expand?.();
    tg.setHeaderColor?.('#f6f8fc');
    tg.setBackgroundColor?.('#f6f8fc');
  }
}

export function closeTelegramWebApp(): boolean {
  const tg = getWebApp();
  const ctx = readTelegramContext();
  if (tg?.close && ctx.insideTelegram) {
    tg.close();
    return true;
  }
  return false;
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
  explicitInitData?: string,
): Promise<{ ok: boolean; status: number; data: T }> {
  const apiBase = ((import.meta.env?.VITE_API_BASE_URL as string | undefined) || '').trim().replace(/\/+$/, '');
  const method = (options.method || 'GET').toUpperCase();
  let targetUrl = path.startsWith('http://') || path.startsWith('https://') ? path : `${apiBase}${path}`;
  if (method === 'GET') {
    const sep = targetUrl.includes('?') ? '&' : '?';
    targetUrl = `${targetUrl}${sep}_t=${Date.now()}`;
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-cache',
    ...((options.headers as Record<string, string>) || {}),
  };

  const initData = (explicitInitData ?? getTelegramInitData()).trim();
  if (initData) {
    headers['X-Telegram-Init-Data'] = initData;
  }

  const res = await fetch(targetUrl, {
    ...options,
    cache: 'no-store',
    headers,
  });

  const data = (await res.json().catch(() => ({ ok: false, error: 'Invalid server response' }))) as T;
  return { ok: res.ok, status: res.status, data };
}

function getWebGLRenderer(): string {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (!gl) return 'no-webgl';
    const webgl = gl as WebGLRenderingContext;
    const ext = webgl.getExtension('WEBGL_debug_renderer_info');
    if (ext) {
      const unmasked = String(webgl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
      if (unmasked) return unmasked.slice(0, 120);
    }
    return String(webgl.getParameter(webgl.RENDERER) || 'generic').slice(0, 120);
  } catch {
    return 'unavailable';
  }
}

/**
 * Collects client-side device & integrity signals sent to the backend where a salted
 * SHA-256 hash is computed and validated against D1 device_bindings.
 */
export function collectDeviceSignals(): DeviceSignals {
  const nav = navigator as Navigator & { webdriver?: boolean; deviceMemory?: number };
  const ua = (nav.userAgent || '').toLowerCase();
  const timezone = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  })();
  const renderer = getWebGLRenderer();
  const languagesCount = Array.isArray(nav.languages) ? nav.languages.length : 1;
  const touchPoints = Number(nav.maxTouchPoints || 0);
  const webdriver = Boolean(nav.webdriver);

  const emulatorHint =
    /bluestacks|noxplayer|genymotion|memu|ldplayer|android sdk built for x86|vbox86|emulator/.test(ua) ||
    /swiftshader|llvmpipe|software rasterizer|virtualbox|vmware/.test(renderer.toLowerCase());

  const parts = [
    nav.userAgent || 'ua',
    nav.language || 'en',
    `${window.screen.width}x${window.screen.height}x${window.screen.colorDepth}`,
    String(nav.hardwareConcurrency || 4),
    String(nav.deviceMemory || 0),
    timezone,
    String(touchPoints),
    renderer,
  ];

  return {
    fingerprint: parts.join('|'),
    webdriver,
    renderer,
    timezone,
    languagesCount,
    touchPoints,
    emulatorHint,
  };
}

/**
 * Computes a short client preview hash label strictly for the animated scanner display.
 * The authoritative salted hash is always computed server-side.
 */
export async function computeDisplayHashPreview(input: string): Promise<string> {
  try {
    const encoded = new TextEncoder().encode(input);
    const digest = await crypto.subtle.digest('SHA-256', encoded);
    const hex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return `***${hex.slice(-6)}`;
  } catch {
    return '***------';
  }
}
