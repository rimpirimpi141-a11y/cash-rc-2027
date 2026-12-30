// API client with in-memory Bearer token and Telegram WebApp initData support.
// Session tokens stay strictly in memory (never written to localStorage/sessionStorage).

export const DEFAULT_MINI_APP_URL = 'https://cashrc2027.ai.studio';
export const MINI_APP_URL =
  ((import.meta.env?.VITE_MINI_APP_URL as string | undefined) || '').trim().replace(/\/+$/, '') ||
  DEFAULT_MINI_APP_URL;

let inMemorySessionToken = '';

export function setSessionToken(token: string) {
  inMemorySessionToken = token;
}

export function getTelegramInitData(): string {
  const tg = (window as unknown as { Telegram?: { WebApp?: { initData?: string; ready?: () => void; expand?: () => void } } }).Telegram?.WebApp;
  return tg?.initData || '';
}

export function initTelegramWebApp() {
  const tg = (window as unknown as { Telegram?: { WebApp?: { ready?: () => void; expand?: () => void; setHeaderColor?: (c: string) => void; setBackgroundColor?: (c: string) => void } } }).Telegram?.WebApp;
  if (tg) {
    tg.ready?.();
    tg.expand?.();
    tg.setHeaderColor?.('#f6f8fc');
    tg.setBackgroundColor?.('#f6f8fc');
  }
}

export async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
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

  const initData = getTelegramInitData();
  if (initData) {
    headers['X-Telegram-Init-Data'] = initData;
  }
  if (inMemorySessionToken) {
    headers['Authorization'] = `Bearer ${inMemorySessionToken}`;
  }

  const res = await fetch(targetUrl, {
    ...options,
    cache: 'no-store',
    headers,
  });

  const data = (await res.json().catch(() => ({ ok: false, error: 'Invalid server response' }))) as T & {
    ok?: boolean;
    error?: string;
  };

  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

/**
 * Generates a stable client-side device fingerprint hash input
 * (sent to backend where SHA-256 is computed and checked in device_bindings).
 */
export function buildDeviceFingerprint(): string {
  const parts = [
    navigator.userAgent || 'ua',
    navigator.language || 'en',
    `${window.screen.width}x${window.screen.height}x${window.screen.colorDepth}`,
    String(navigator.hardwareConcurrency || 4),
    Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    String(navigator.maxTouchPoints || 0),
  ];
  return parts.join('|');
}
