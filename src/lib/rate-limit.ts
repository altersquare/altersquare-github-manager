/**
 * In-memory, per-user rate limits (fixed one-minute windows).
 * Counters live in this process, which is fine for a single instance only.
 */
const WINDOW_MS = 60_000;

const LIMITS = {
  /** Every authenticated API call. */
  all: 600,
  /** Changes. Bulk invites and removals send one request per repo, so leave room. */
  write: 200,
  /** Full syncs, which call GitHub once per repo. */
  sync: 5,
};
export type RateLimitTier = keyof typeof LIMITS;

type Window = { count: number; resetAt: number };

// Route bundles can each load their own copy of this module, so share via globalThis
const store = globalThis as typeof globalThis & { __rateLimits?: Map<string, Window> };
const windows = (store.__rateLimits ??= new Map());

/** Count a request. Returns null if allowed, or the seconds to wait if not. */
export function hitRateLimit(tier: RateLimitTier, user: string): number | null {
  const now = Date.now();
  if (windows.size > 1000) {
    for (const [key, w] of windows) if (w.resetAt <= now) windows.delete(key);
  }

  const key = `${tier}:${user}`;
  let current = windows.get(key);
  if (!current || current.resetAt <= now) {
    current = { count: 0, resetAt: now + WINDOW_MS };
    windows.set(key, current);
  }
  current.count++;
  return current.count > LIMITS[tier] ? Math.ceil((current.resetAt - now) / 1000) : null;
}
