import { AsyncLocalStorage } from 'node:async_hooks';

type WaitUntilFn = (promise: Promise<unknown>) => void;

const waitUntilStore = new AsyncLocalStorage<WaitUntilFn>();

/**
 * Runs a webhook/request handler with Cloudflare's executionCtx.waitUntil bound
 * so non-critical background work (logs, stale message cleanup, admin audits)
 * finishes reliably without delaying the user's /start reply.
 */
export function runWithWaitUntil<T>(waitUntil: WaitUntilFn | undefined, fn: () => Promise<T>): Promise<T> {
  if (!waitUntil) return fn();
  return waitUntilStore.run(waitUntil, fn);
}

/**
 * Schedules non-critical work in the background via waitUntil when available.
 * Never throws and always logs caught errors clearly with label context.
 */
export function runInBackground(task: Promise<unknown>, label: string): void {
  const safeTask = Promise.resolve(task).catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[bg] ${label} failed:`, message);
  });

  const waitUntil = waitUntilStore.getStore();
  if (waitUntil) {
    try {
      waitUntil(safeTask);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[bg] waitUntil failed for ${label}:`, message);
    }
  }
}

/**
 * Fetch wrapper with a short AbortController timeout so a slow Telegram API
 * or channel call can never hang /start or exhaust Worker execution limits.
 */
export async function fetchWithTimeout(
  url: string,
  init?: RequestInit,
  timeoutMs = 2500,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
