import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { startServer } from './target-server';

const ROOT = path.resolve(__dirname, '../..');
const TSX = createRequire(import.meta.url).resolve('tsx/cli');

/** Run the real CLI (`npm run relay`) and capture how it exits. */
function runRelay(
  args: string[],
  env: Record<string, string> = {}
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [TSX, 'cli/relay.ts', ...args], {
      cwd: ROOT,
      // Start from a clean slate so a developer's own HOOKBOX_* vars can't leak in.
      env: { PATH: process.env.PATH ?? '', ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`relay did not exit.\nstdout: ${stdout}\nstderr: ${stderr}`));
    }, 15_000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

describe('relay CLI process', { timeout: 20_000 }, () => {
  it('--help prints usage and exits 0', async () => {
    const { code, stdout } = await runRelay(['--help']);
    expect(code).toBe(0);
    expect(stdout).toContain('Usage:');
    expect(stdout).toContain('--allow-origin');
  });

  it('exits 1 with usage when --slug is missing', async () => {
    const { code, stderr, stdout } = await runRelay([]);
    expect(code).toBe(1);
    expect(stderr).toContain('Error: --slug is required');
    expect(stdout).toContain('Usage:');
  });

  it('exits 1 on an invalid --target', async () => {
    const { code, stderr } = await runRelay(['--slug', 'd', '--target', 'localhost:3000']);
    expect(code).toBe(1);
    expect(stderr).toContain('--target is not a valid URL');
  });

  it('exits 1 instead of retrying forever when the token is wrong', async () => {
    const hookbox = await startServer((_req, res) => {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end('{"error":"Unauthorized"}');
    });

    const { code, stderr } = await runRelay(['--url', hookbox.origin, '--slug', 'demo'], {
      HOOKBOX_TOKEN: 'wrong',
    });

    expect(code).toBe(1);
    expect(stderr).toContain('Unauthorized: set HOOKBOX_TOKEN');
    // One startup check, no WebSocket reconnect loop.
    expect(hookbox.requests).toHaveLength(1);
    expect(hookbox.requests[0].headers.authorization).toBe('Bearer wrong');
    await hookbox.close();
  });

  it('exits 1 when the endpoint does not exist', async () => {
    const hookbox = await startServer((_req, res) => {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{}');
    });
    const { code, stderr } = await runRelay(['--url', hookbox.origin, '--slug', 'missing']);
    expect(code).toBe(1);
    expect(stderr).toContain('Endpoint "missing" does not exist');
    await hookbox.close();
  });
});

describe('relay replay <event-id> process', { timeout: 20_000 }, () => {
  const storedEvent = {
    id: 'evt-9',
    endpoint_id: 'demo',
    method: 'POST',
    path: '/hooks',
    query: '',
    headers: JSON.stringify({ 'content-type': 'application/json', 'x-signature': 'sig' }),
    body_base64: Buffer.from('{"ok":true}').toString('base64'),
    body_text: '{"ok":true}',
    body_size: 11,
    body_truncated: 0,
    content_type: 'application/json',
    source_ip: null,
    received_at: new Date().toISOString(),
  };
  const fakeHookbox = () =>
    startServer((req, res) => {
      const found = req.url === '/api/events/evt-9' && req.headers.authorization === 'Bearer tok';
      res.writeHead(found ? 200 : 404, { 'content-type': 'application/json' });
      res.end(found ? JSON.stringify({ event: storedEvent, replays: [] }) : '{}');
    });

  it('sends the stored event to --target, prints the response and exits 0', async () => {
    const hookbox = await fakeHookbox();
    const app = await startServer();
    const { code, stdout } = await runRelay(['replay', 'evt-9', '--url', hookbox.origin, '--target', app.origin], {
      HOOKBOX_TOKEN: 'tok',
    });
    expect(code).toBe(0);
    expect(stdout).toContain(`POST ${app.origin}/hooks -> HTTP 200`);
    expect(stdout).toContain('target-ok');
    expect(app.requests[0].body.toString()).toBe('{"ok":true}');
    expect(app.requests[0].headers['x-signature']).toBe('sig');
    await hookbox.close();
    await app.close();
  });

  it('exits 1 when the target answers 5xx', async () => {
    const hookbox = await fakeHookbox();
    const app = await startServer((_req, res) => {
      res.writeHead(500);
      res.end('boom');
    });
    const { code } = await runRelay(['replay', 'evt-9', '--url', hookbox.origin, '--target', app.origin], {
      HOOKBOX_TOKEN: 'tok',
    });
    expect(code).toBe(1);
    await hookbox.close();
    await app.close();
  });

  it('exits 1 with a message for an unknown event or a missing ID', async () => {
    const hookbox = await fakeHookbox();
    const unknown = await runRelay(['replay', 'nope', '--url', hookbox.origin], { HOOKBOX_TOKEN: 'tok' });
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain('Event "nope" not found');
    const missing = await runRelay(['replay']);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain('replay needs an event ID');
    await hookbox.close();
  });
});
