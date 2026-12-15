#!/usr/bin/env node
// Process wiring only: argv, exit codes, the WebSocket, timers and cloudflared.
// The logic lives in ./lib.ts, where it is unit-tested.
import { spawn, type ChildProcess } from 'node:child_process';
import { KEEPALIVE_PING } from '../src/types';
import type { HubServerMessage } from '../src/types';
import {
  CliUsageError,
  HELP_TEXT,
  allowedReplayOrigins,
  authHeaders,
  buildRelaySocketUrl,
  checkEndpoint,
  extractTunnelUrl,
  handleIncomingEvent,
  handleReplayRequest,
  nextReconnectDelay,
  parseArgs,
  type CliConfig,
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

function loadConfig(): CliConfig {
  try {
    const parsed = parseArgs(process.argv.slice(2), process.env);
    if (parsed === 'help') {
      console.log(HELP_TEXT);
      process.exit(0);
    }
    return parsed;
  } catch (err) {
    if (!(err instanceof CliUsageError)) throw err;
    console.error(`Error: ${err.message}`);
    if (err.showHelp) console.log(HELP_TEXT);
    process.exit(1);
  }
}

async function main(): Promise<void> {
  const config = loadConfig();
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

  const fatal = await checkEndpoint(config);
  if (fatal) {
    console.error(`[relay] ${fatal}`);
    process.exit(1);
  }

  const connect = () => {
    if (shuttingDown) return;

    // Send the token as a header, not in the URL, so it never shows up in
    // access logs. Node's built-in WebSocket (undici) accepts `headers`,
    // which browsers do not; the dashboard uses its session cookie instead.
    const ws = new WebSocket(buildRelaySocketUrl(config, clientId, currentTunnelUrl), {
      headers: authHeaders(config),
    } as unknown as string[]);
    activeWs = ws;
    const send: SendToHub = (msg) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
    };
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

    ws.addEventListener('message', async (evt) => {
      if (typeof evt.data !== 'string') return;
      let msg: HubServerMessage;
      try {
        msg = JSON.parse(evt.data) as HubServerMessage;
      } catch {
        return; // e.g. the bare "pong" keep-alive reply
      }
      if (msg.type === 'event:new') {
        // Older hubs omit `forward`; treat that as "forward".
        await handleIncomingEvent(send, msg.event, config, msg.forward !== false);
      } else if (msg.type === 'replay:request') {
        await handleReplayRequest(send, msg, allowedReplayOrigins(config, currentTunnelUrl));
      }
    });

    ws.addEventListener('close', (evt) => {
      if (pingTimer) clearInterval(pingTimer);
      if (shuttingDown) return;
      console.warn(
        `[relay] Disconnected (code ${evt.code}). Reconnecting in ${Math.round(reconnectDelayMs / 1000)}s...`
      );
      setTimeout(connect, reconnectDelayMs);
      reconnectDelayMs = nextReconnectDelay(reconnectDelayMs);
    });

    ws.addEventListener('error', () => {
      // The close event handles reconnecting.
    });
  };

  connect();
}

main().catch((err) => {
  console.error('[relay] Fatal error:', err);
  process.exit(1);
});
