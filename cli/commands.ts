// The `relay` and `replay` commands: process wiring only (argv, exit codes,
// the WebSocket, timers and cloudflared). The logic lives in ./lib.ts, where
// it is unit-tested. Entry points: ./relay.ts (`npm run relay` in a clone)
// and ./hookbox.ts (the hookbox-cli npm package).
import { spawn, type ChildProcess } from 'node:child_process';
import { ENDPOINT_DELETED_CLOSE_CODE, KEEPALIVE_PING } from '../src/types';
import type { HubServerMessage } from '../src/types';
import {
  CliUsageError,
  allowedReplayOrigins,
  authHeaders,
  buildRelaySocketUrl,
  checkEndpoint,
  createSerialQueue,
  extractTunnelUrl,
  fetchEvent,
  handleIncomingEvent,
  handleReplayRequest,
  helpText,
  nextReconnectDelay,
  parseArgs,
  parseReplayArgs,
  replayExitCode,
  replayStoredEvent,
  type CliConfig,
  type Invocation,
  type ReplayConfig,
  type SendToHub,
} from './lib';

function startQuickTunnel(target: string, onUrl: (tunnelUrl: string) => void): ChildProcess {
  console.log(`[tunnel] Starting cloudflared quick tunnel for ${target}...`);
  const proc = spawn('cloudflared', ['tunnel', '--url', target, '--no-autoupdate'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let found = false;
  const inspectChunk = (chunk: Buffer) => {
    if (found) return;
    const url = extractTunnelUrl(chunk.toString('utf8'));
    if (url) {
      found = true;
      console.log(`[tunnel] Browser tunnel ready: ${url}`);
      onUrl(url);
    }
  };
  proc.stdout?.on('data', inspectChunk);
  proc.stderr?.on('data', inspectChunk);

  proc.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') {
      console.warn(
        '[tunnel] cloudflared binary not found. Install it with: brew install cloudflared\n' +
          '[tunnel] Continuing with WebSocket localhost relay only.'
      );
    } else {
      console.warn(`[tunnel] Failed to start cloudflared: ${err.message}`);
    }
  });
  proc.on('exit', (code) => {
    if (code !== null && code !== 0) console.warn(`[tunnel] cloudflared exited with code ${code}`);
  });
  return proc;
}

function loadConfig(argv: string[], inv: Invocation): CliConfig {
  try {
    const parsed = parseArgs(argv, process.env, inv);
    if (parsed === 'help') {
      console.log(helpText(inv));
      process.exit(0);
    }
    return parsed;
  } catch (err) {
    if (!(err instanceof CliUsageError)) throw err;
    console.error(`Error: ${err.message}`);
    if (err.showHelp) console.log(helpText(inv));
    process.exit(1);
  }
}

/** `replay <event-id>` (argv without "replay"): one replay to the local target, then exit. */
export async function runReplay(argv: string[], inv: Invocation): Promise<never> {
  let config: ReplayConfig;
  try {
    const parsed = parseReplayArgs(argv, process.env, inv);
    if (parsed === 'help') {
      console.log(helpText(inv));
      process.exit(0);
    }
    config = parsed;
  } catch (err) {
    if (!(err instanceof CliUsageError)) throw err;
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }

  let event;
  try {
    event = await fetchEvent(config);
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  const result = await replayStoredEvent(event, config);
  if (result.error) {
    console.error(`[replay] ${event.method} ${result.targetUrl} -> ERROR: ${result.error}`);
  } else {
    console.log(`[replay] ${event.method} ${result.targetUrl} -> HTTP ${result.status} (${result.durationMs}ms)`);
    if (result.responseBody) console.log(result.responseBody.slice(0, 2000));
  }
  process.exit(replayExitCode(result));
}

/** The relay (argv without any command word): runs until stopped. */
export async function runRelay(argv: string[], inv: Invocation): Promise<void> {
  const config = loadConfig(argv, inv);
  const clientId = `cli-${Math.random().toString(36).slice(2, 8)}`;
  let currentTunnelUrl: string | null = config.tunnelUrl;
  let activeWs: WebSocket | null = null;
  let tunnelProc: ChildProcess | null = null;
  let shuttingDown = false;
  let reconnectDelayMs = 1000;

  if (config.spawnTunnel) {
    tunnelProc = startQuickTunnel(config.target, (url) => {
      currentTunnelUrl = url;
      if (activeWs && activeWs.readyState === WebSocket.OPEN) {
        activeWs.send(JSON.stringify({ type: 'relay:tunnel_update', tunnelUrl: url }));
      }
    });
  }

  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('\n[relay] Shutting down...');
    if (activeWs) activeWs.close();
    if (tunnelProc && !tunnelProc.killed) tunnelProc.kill('SIGTERM');
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  /** Stop for good: print why, stop cloudflared, exit 1. */
  const fail = (message: string): never => {
    shuttingDown = true;
    console.error(`[relay] ${message}`);
    if (tunnelProc && !tunnelProc.killed) tunnelProc.kill('SIGTERM');
    process.exit(1);
  };

  const fatal = await checkEndpoint(config);
  if (fatal) fail(fatal);

  // Always sends on the current socket, so results of work that finishes
  // after a reconnect still reach the hub.
  const send: SendToHub = (msg) => {
    if (activeWs && activeWs.readyState === WebSocket.OPEN) activeWs.send(JSON.stringify(msg));
  };
  // Live webhooks are forwarded one at a time, in arrival order. Dashboard
  // replays bypass the queue: they're on-demand and the hub waits only 25s.
  const forwardQueue = createSerialQueue((err) => console.error('[forward] Unexpected error:', err));

  const connect = () => {
    if (shuttingDown) return;

    // Send the token as a header, not in the URL, so it never shows up in
    // access logs. Node's built-in WebSocket (undici) accepts `headers`,
    // which browsers do not; the dashboard uses its session cookie instead.
    const ws = new WebSocket(buildRelaySocketUrl(config, clientId, currentTunnelUrl), {
      headers: authHeaders(config),
    } as unknown as string[]);
    activeWs = ws;
    let pingTimer: ReturnType<typeof setInterval> | null = null;

    ws.addEventListener('open', () => {
      reconnectDelayMs = 1000;
      console.log(
        `[relay] Connected to ${config.url}/h/${config.slug} -> ${config.target} (auto-forward: ${
          config.autoForward ? 'ON' : 'OFF'
        })`
      );
      if (currentTunnelUrl) send({ type: 'relay:tunnel_update', tunnelUrl: currentTunnelUrl });
      pingTimer = setInterval(() => {
        // Constant string: the hub answers it in the runtime without waking up.
        if (ws.readyState === WebSocket.OPEN) ws.send(KEEPALIVE_PING);
      }, 25_000);
    });

    ws.addEventListener('message', (evt) => {
      if (typeof evt.data !== 'string') return;
      let msg: HubServerMessage;
      try {
        msg = JSON.parse(evt.data) as HubServerMessage;
      } catch {
        return; // e.g. the bare "pong" keep-alive reply
      }
      if (msg.type === 'event:new') {
        const { event } = msg;
        // Older hubs omit `forward`; treat that as "forward".
        const selected = msg.forward !== false;
        if (forwardQueue.size > 0) {
          console.log(`[queue] ${event.method} ${event.path} waiting behind ${forwardQueue.size} event(s)`);
        }
        void forwardQueue.push(() => handleIncomingEvent(send, event, config, selected));
      } else if (msg.type === 'replay:request') {
        void handleReplayRequest(send, msg, allowedReplayOrigins(config, currentTunnelUrl));
      }
    });

    ws.addEventListener('close', (evt) => {
      if (pingTimer) clearInterval(pingTimer);
      if (shuttingDown) return;
      if (evt.code === ENDPOINT_DELETED_CLOSE_CODE) {
        fail(`Endpoint "${config.slug}" was deleted from the dashboard. Exiting.`);
      }
      const delay = reconnectDelayMs;
      reconnectDelayMs = nextReconnectDelay(reconnectDelayMs);
      console.warn(`[relay] Disconnected (code ${evt.code}). Reconnecting in ${Math.round(delay / 1000)}s...`);
      setTimeout(async () => {
        // A failed upgrade shows only as code 1006, so re-check over HTTP:
        // exit if the endpoint is gone or the token was rotated, instead of
        // retrying forever. An unreachable server just means "keep trying".
        const reason = await checkEndpoint(config);
        if (reason) fail(reason);
        connect();
      }, delay);
    });

    ws.addEventListener('error', () => {
      // The close event handles reconnecting.
    });
  };

  connect();
}
