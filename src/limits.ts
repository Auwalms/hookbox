import type { Env } from './env';

/**
 * Storage limits, sized for the Cloudflare free plan, where a D1 database
 * can hold at most 500 MB. Worst case per endpoint is
 * maxEventsPerEndpoint × (maxBodyBytes × 4/3 for base64 + text preview):
 * with these defaults about 200 × 350 KB ≈ 70 MB, so roughly seven busy
 * endpoints of maximum-size payloads fit before the database is full.
 * Real webhooks are usually a few KB. Every value can be overridden in
 * wrangler.jsonc `vars`.
 */
export const DEFAULT_LIMITS = {
  maxBodyBytes: 128 * 1024,
  maxEventsPerEndpoint: 200,
  /** Events older than this are deleted by the daily cron. 0 disables it. */
  retentionDays: 7,
  /** Free-plan D1 database size limit; only used for the dashboard gauge. */
  storageLimitBytes: 500 * 1000 * 1000,
} as const;

export type Limits = { -readonly [K in keyof typeof DEFAULT_LIMITS]: number };

function int(raw: string | undefined, fallback: number, min: number): number {
  const n = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

export function readLimits(env: Env): Limits {
  return {
    maxBodyBytes: int(env.MAX_BODY_BYTES, DEFAULT_LIMITS.maxBodyBytes, 1),
    maxEventsPerEndpoint: int(env.MAX_EVENTS_PER_ENDPOINT, DEFAULT_LIMITS.maxEventsPerEndpoint, 1),
    retentionDays: int(env.EVENT_RETENTION_DAYS, DEFAULT_LIMITS.retentionDays, 0),
    storageLimitBytes:
      int(env.STORAGE_LIMIT_MB, DEFAULT_LIMITS.storageLimitBytes / 1_000_000, 1) * 1_000_000,
  };
}
