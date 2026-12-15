// Testable core of the CLI relay. Nothing here exits the process, opens a
// socket or spawns anything; cli/relay.ts wires these into the real world.
import { buildTargetUrl, sanitizeForwardHeaders } from '../src/forwarding';
import type { EventRecord, RelayReplayRequest } from '../src/types';

export interface CliConfig {
  url: string;
  slug: string;
  target: string;
  token?: string;
  autoForward: boolean;
  spawnTunnel: boolean;
  tunnelUrl: string | null;
  /** Extra origins (besides --target and the tunnel) that replays may hit. */
  extraAllowedOrigins: string[];
}

/** Bad command-line input. relay.ts prints `message` and exits 1. */
export class CliUsageError extends Error {
  constructor(message: string, readonly showHelp = false) {
    super(message);
  }
}

/** How the user ran the CLI, so help and errors show commands they can paste. */
export interface Invocation {
  /** Runs the relay: `npm run relay --` in a clone, `hookbox relay` from npm. */
  relay: string;
  /** Runs a one-off replay. */
  replay: string;
  /** Through `npm run`, which swallows flags without `--`. */
  viaNpmRun: boolean;
}

export const REPO_INVOCATION: Invocation = {
  relay: 'npm run relay --',
  replay: 'npm run relay -- replay',
  viaNpmRun: true,
};

export const PACKAGE_INVOCATION: Invocation = {
  relay: 'hookbox relay',
  replay: 'hookbox replay',
  viaNpmRun: false,
};

export function helpText(inv: Invocation): string {
  return `
Hookbox Localhost CLI Relay & Browser Tunnel

Usage:
  ${inv.relay} --url <hookbox-url> --slug <endpoint-slug> [options]

Options:
  --url <url>          Hookbox Worker base URL (default: HOOKBOX_URL or http://127.0.0.1:8787)
  --slug <slug>        Permanent endpoint slug (required, or HOOKBOX_SLUG)
  --target <url>       Localhost target URL (default: http://localhost:3000)
  --token <token>      Admin token if ADMIN_TOKEN is set. Prefer the HOOKBOX_TOKEN env
                       var: command-line flags are visible to other users via \`ps\`
  --no-forward         Do not auto-forward live events; only handle UI-triggered replays
  --tunnel             Launch a Cloudflare Quick Tunnel (cloudflared) for --target and sync URL to UI
  --tunnel-url <url>   Register an existing public/tunnel URL with the UI
  --allow-origin <o>   Comma-separated extra origins that dashboard replays may target.
                       By default only the --target and tunnel origins are allowed.
  -h, --help           Show this help message

Replay one stored event to your local server, then exit:
  ${inv.replay} <event-id> --url <hookbox-url> [--target <url>] [--no-append-path]

  Sends the exact stored bytes and headers, like a dashboard replay. Copy the
  command from the event's "Copy replay command" button. Exits 0 on a 2xx/3xx
  response, 1 otherwise. The result is printed here, not recorded in Hookbox.
`;
}

export const HELP_TEXT = helpText(REPO_INVOCATION);

/**
 * The origin of an http(s) URL, else null. Other schemes are rejected:
 * `new URL('localhost:3000')` parses "localhost:" as a scheme, with the
 * opaque origin "null", which must not pass as a valid target or match
 * another such URL in the replay allowlist.
 */
export function toOrigin(raw: string): string | null {
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null;
  } catch {
    return null;
  }
}

/** Returns 'help' for -h/--help; throws CliUsageError on invalid input. */
export function parseArgs(
  argv: string[],
  env: Record<string, string | undefined> = {},
  inv: Invocation = REPO_INVOCATION
): CliConfig | 'help' {
  const args = new Map<string, string | boolean>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') return 'help';
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args.set(key, true);
      } else {
        args.set(key, next);
        i++;
      }
    }
  }

  const str = (key: string): string | undefined => {
    const v = args.get(key);
    return typeof v === 'string' ? v : undefined;
  };

  const url = (str('url') || env.HOOKBOX_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');
  const slug = (str('slug') || env.HOOKBOX_SLUG || '').trim();
  const target = (str('target') || env.HOOKBOX_TARGET || 'http://localhost:3000').replace(/\/$/, '');
  const token = str('token') || env.HOOKBOX_TOKEN || undefined;
  const autoForward = !args.has('no-forward');
  const spawnTunnel = Boolean(args.get('tunnel'));
  const tunnelUrl = str('tunnel-url') || null;

  const extraAllowedOrigins: string[] = [];
  for (const raw of (str('allow-origin') || '').split(',')) {
    if (!raw.trim()) continue;
    const origin = toOrigin(raw.trim());
    if (!origin) throw new CliUsageError(`--allow-origin value is not a valid URL: ${raw.trim()}`);
    extraAllowedOrigins.push(origin);
  }

  if (!slug) {
    // Values with no flags at all means npm swallowed the flags: the user ran
    // `npm run relay --slug x` without the `--` separator.
    const flagsSwallowed = inv.viaNpmRun && argv.length > 0 && !argv.some((a) => a.startsWith('-'));
    throw new CliUsageError(
      '--slug is required (or set HOOKBOX_SLUG).' +
        (flagsSwallowed
          ? '\nIt looks like npm kept the flags for itself. Put `--` after `relay`:\n' +
            '  npm run relay -- --url https://hookbox.<you>.workers.dev --slug <slug>'
          : ''),
      true
    );
  }
  if (!toOrigin(target)) throw new CliUsageError(`--target is not a valid URL: ${target}`);
  if (!toOrigin(url)) throw new CliUsageError(`--url is not a valid URL: ${url}`);

  return { url, slug, target, token, autoForward, spawnTunnel, tunnelUrl, extraAllowedOrigins };
}

export interface ReplayConfig {
  url: string;
  eventId: string;
  target: string;
  token?: string;
  appendSubpath: boolean;
}

/** Parses `replay <event-id> ...` (argv without the leading "replay"). */
export function parseReplayArgs(
  argv: string[],
  env: Record<string, string | undefined> = {},
  inv: Invocation = REPO_INVOCATION
): ReplayConfig | 'help' {
  let eventId = '';
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') return 'help';
    if (arg.startsWith('--')) {
      const next = argv[i + 1];
      if (arg === '--no-append-path' || !next || next.startsWith('--')) {
        flags.set(arg.slice(2), true);
      } else {
        flags.set(arg.slice(2), next);
        i++;
      }
    } else if (!eventId) {
      eventId = arg.trim();
    } else {
      throw new CliUsageError(`Unexpected argument: ${arg}`);
    }
  }
  const str = (key: string) => {
    const v = flags.get(key);
    return typeof v === 'string' ? v : undefined;
  };

  const url = (str('url') || env.HOOKBOX_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');
  const target = (str('target') || env.HOOKBOX_TARGET || 'http://localhost:3000').replace(/\/$/, '');
  const token = str('token') || env.HOOKBOX_TOKEN || undefined;

  if (!eventId) {
    throw new CliUsageError(
      `replay needs an event ID: ${inv.replay} <event-id> --url <hookbox-url>\n` +
        'Copy it from the event\'s "Copy replay command" button in the dashboard.'
    );
  }
  if (!toOrigin(target)) throw new CliUsageError(`--target is not a valid URL: ${target}`);
  if (!toOrigin(url)) throw new CliUsageError(`--url is not a valid URL: ${url}`);
  return { url, eventId, target, token, appendSubpath: !flags.has('no-append-path') };
}

/** Fetches a stored event. Throws an Error with a readable message on failure. */
export async function fetchEvent(
  config: Pick<ReplayConfig, 'url' | 'eventId' | 'token'>,
  fetchImpl: typeof fetch = fetch
): Promise<EventRecord> {
  let res: Response;
  try {
    res = await fetchImpl(`${config.url}/api/events/${encodeURIComponent(config.eventId)}`, {
      headers: config.token ? { Authorization: `Bearer ${config.token}` } : {},
    });
  } catch (err) {
    throw new Error(`Could not reach ${config.url}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (res.status === 401) throw new Error('Unauthorized: set HOOKBOX_TOKEN (or --token) to the ADMIN_TOKEN.');
  if (res.status === 404) throw new Error(`Event "${config.eventId}" not found. It may have been deleted or expired.`);
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(`Server refused: ${body.error ?? `HTTP ${res.status}`}`);
  }
  return ((await res.json()) as { event: EventRecord }).event;
}

/** Sends a stored event to the target, byte for byte. */
export async function replayStoredEvent(
  event: EventRecord,
  config: Pick<ReplayConfig, 'target' | 'appendSubpath'>
): Promise<ForwardResult & { targetUrl: string }> {
  const targetUrl = buildTargetUrl(config.target, event.path, event.query, config.appendSubpath);
  if (event.body_truncated) {
    return {
      targetUrl,
      ...failure(
        `Body (${event.body_size} B) exceeded MAX_BODY_BYTES and was stored truncated, so it can't be ` +
          'replayed as received. Use "Edit Payload" in the dashboard to send a custom body.'
      ),
    };
  }
  const result = await forwardHttp({
    targetUrl,
    method: event.method,
    headers: JSON.parse(event.headers || '{}') as Record<string, string>,
    bodyBase64: event.body_base64,
  });
  return { targetUrl, ...result };
}

/** Exit code for a replay: 0 when the target answered 2xx or 3xx. */
export function replayExitCode(result: ForwardResult): number {
  return result.status !== null && result.status < 400 ? 0 : 1;
}

/** Origins a dashboard replay may target: --target, the tunnel, and --allow-origin. */
export function allowedReplayOrigins(config: CliConfig, tunnelUrl: string | null): Set<string> {
  const origins = new Set<string>([toOrigin(config.target)!, ...config.extraAllowedOrigins]);
  const tunnelOrigin = tunnelUrl ? toOrigin(tunnelUrl) : null;
  if (tunnelOrigin) origins.add(tunnelOrigin);
  return origins;
}

/** The hub WebSocket URL. The token is deliberately not in it (sent as a header). */
export function buildRelaySocketUrl(
  config: CliConfig,
  clientId: string,
  tunnelUrl: string | null
): string {
  const wsUrl = new URL(config.url);
  wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:';
  wsUrl.pathname = `/ws/${encodeURIComponent(config.slug)}`;
  wsUrl.searchParams.set('role', 'relay');
  wsUrl.searchParams.set('clientId', clientId);
  wsUrl.searchParams.set('target', config.target);
  wsUrl.searchParams.set('autoForward', String(config.autoForward));
  if (tunnelUrl) wsUrl.searchParams.set('tunnelUrl', tunnelUrl);
  return wsUrl.toString();
}

export function authHeaders(config: CliConfig): Record<string, string> {
  return config.token ? { Authorization: `Bearer ${config.token}` } : {};
}

/** Backoff between reconnects: doubles from 1s, capped at 10s. */
export function nextReconnectDelay(currentMs: number): number {
  return Math.min(currentMs * 2, 10_000);
}

/** Finds the public quick-tunnel URL in a chunk of cloudflared output. */
export function extractTunnelUrl(text: string): string | null {
  return text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i)?.[0] ?? null;
}

/**
 * Checks the token and slug over HTTP before connecting. A failed WebSocket
 * upgrade only shows up as close code 1006, so a wrong token or slug would
 * otherwise retry forever, silently using up Worker requests (100k/day on
 * the free plan). Returns a fatal message, or null to go ahead. An
 * unreachable server is not fatal: the reconnect loop keeps trying.
 */
export async function checkEndpoint(
  config: CliConfig,
  fetchImpl: typeof fetch = fetch
): Promise<string | null> {
  let res: Response;
  try {
    res = await fetchImpl(`${config.url}/api/endpoints/${encodeURIComponent(config.slug)}`, {
      headers: authHeaders(config),
    });
  } catch {
    return null;
  }
  if (res.status === 401) return 'Unauthorized: set HOOKBOX_TOKEN (or --token) to the ADMIN_TOKEN.';
  if (res.status === 404) return `Endpoint "${config.slug}" does not exist. Create it in the dashboard first.`;
  if (res.status === 503) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    return `Server refused: ${body.error ?? 'HTTP 503'}`;
  }
  return null;
}

export interface ForwardResult {
  status: number | null;
  durationMs: number;
  responseHeaders: Record<string, string>;
  responseBody: string;
  error: string | null;
}

export async function forwardHttp(params: {
  targetUrl: string;
  method: string;
  headers: Record<string, string>;
  bodyBase64: string;
}): Promise<ForwardResult> {
  const method = params.method.toUpperCase();
  const headers = sanitizeForwardHeaders(params.headers);
  const canHaveBody = method !== 'GET' && method !== 'HEAD';
  const body =
    canHaveBody && params.bodyBase64 ? Buffer.from(params.bodyBase64, 'base64') : undefined;

  const startedAt = Date.now();
  try {
    const res = await fetch(params.targetUrl, { method, headers, body, redirect: 'manual' });
    const durationMs = Date.now() - startedAt;
    const responseBody = (await res.text()).slice(0, 100_000);
    const responseHeaders: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      responseHeaders[k] = v;
    });
    return { status: res.status, durationMs, responseHeaders, responseBody, error: null };
  } catch (err) {
    return {
      status: null,
      durationMs: Date.now() - startedAt,
      responseHeaders: {},
      responseBody: '',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Runs tasks one at a time, in the order they were added. Live webhooks are
 * forwarded through this so localhost sees them in the order they arrived,
 * even when an earlier forward is slow. A failing task doesn't stop the rest.
 */
export function createSerialQueue(onError: (err: unknown) => void = () => {}) {
  let tail: Promise<void> = Promise.resolve();
  let pending = 0;
  return {
    push(task: () => Promise<void>): Promise<void> {
      pending++;
      const run = tail.then(task).catch(onError).finally(() => {
        pending--;
      });
      tail = run;
      return run;
    },
    get size() {
      return pending;
    },
  };
}

/** Sends a message to the hub (relay.ts: JSON over the socket, if open). */
export type SendToHub = (msg: Record<string, unknown>) => void;

const failure = (error: string): ForwardResult => ({
  status: null,
  durationMs: 0,
  responseHeaders: {},
  responseBody: '',
  error,
});

export async function handleIncomingEvent(
  send: SendToHub,
  event: EventRecord,
  config: CliConfig,
  selectedToForward: boolean
): Promise<void> {
  if (!config.autoForward) {
    console.log(`[event] Captured ${event.method} ${event.path} (${event.body_size} B)`);
    return;
  }
  if (!selectedToForward) {
    console.log(
      `[event] Captured ${event.method} ${event.path} (${event.body_size} B), ` +
        'not forwarded: another relay connected more recently and is forwarding'
    );
    return;
  }

  const targetUrl = buildTargetUrl(config.target, event.path, event.query, true);

  if (event.body_truncated) {
    const error =
      `Body (${event.body_size} B) exceeded MAX_BODY_BYTES and was stored truncated; ` +
      'not forwarded. Replay it from the dashboard with an edited payload.';
    console.warn(`[forward] ${event.method} ${targetUrl} -> SKIPPED: ${error}`);
    send({ type: 'relay:forward_result', eventId: event.id, targetUrl, ...failure(error) });
    return;
  }

  const result = await forwardHttp({
    targetUrl,
    method: event.method,
    headers: JSON.parse(event.headers || '{}') as Record<string, string>,
    bodyBase64: event.body_base64,
  });

  if (result.error) {
    console.error(`[forward] ${event.method} ${targetUrl} -> ERROR: ${result.error}`);
  } else {
    console.log(`[forward] ${event.method} ${targetUrl} -> HTTP ${result.status} (${result.durationMs}ms)`);
  }
  send({ type: 'relay:forward_result', eventId: event.id, targetUrl, ...result });
}

export async function handleReplayRequest(
  send: SendToHub,
  req: RelayReplayRequest,
  allowedOrigins: Set<string>
): Promise<void> {
  // The relay runs inside your network. Without this check, anyone holding
  // the dashboard token could make it send requests to any host on your LAN.
  const origin = toOrigin(req.targetUrl);
  if (!origin || !allowedOrigins.has(origin)) {
    const error =
      `Refused: ${origin ?? req.targetUrl} is not an allowed replay target for this relay. ` +
      `Allowed: ${[...allowedOrigins].join(', ')}. ` +
      'Restart the relay with --allow-origin to permit it.';
    console.warn(`[replay] ${req.method} ${req.targetUrl} -> ${error}`);
    send({ type: 'replay:response', replayId: req.replayId, ...failure(error) });
    return;
  }

  const result = await forwardHttp({
    targetUrl: req.targetUrl,
    method: req.method,
    headers: req.headers,
    bodyBase64: req.bodyBase64,
  });

  if (result.error) {
    console.error(`[replay] ${req.method} ${req.targetUrl} -> ERROR: ${result.error}`);
  } else {
    console.log(`[replay] ${req.method} ${req.targetUrl} -> HTTP ${result.status} (${result.durationMs}ms)`);
  }
  send({ type: 'replay:response', replayId: req.replayId, ...result });
}
