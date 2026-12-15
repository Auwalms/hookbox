// Worker bindings. Kept out of types.ts so the Node CLI never needs Workers types.
// Limit vars are strings from wrangler.jsonc; see src/limits.ts for defaults.
export interface Env {
  DB: D1Database;
  ENDPOINT_HUB: DurableObjectNamespace;
  ADMIN_TOKEN?: string;
  MAX_EVENTS_PER_ENDPOINT?: string;
  MAX_BODY_BYTES?: string;
  EVENT_RETENTION_DAYS?: string;
  STORAGE_LIMIT_MB?: string;
}
