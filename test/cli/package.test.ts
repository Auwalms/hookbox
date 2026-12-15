// Builds the hookbox-cli package, packs it with `npm pack`, installs the
// tarball into an empty project and runs the installed `hookbox` binary, so a
// file missing from the published package fails here, not for users.
import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildCli } from '../../scripts/build-cli';
import { startServer } from './target-server';

const exec = promisify(execFile);
const ROOT = path.resolve(__dirname, '../..');
const rootVersion = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version as string;

let work: string;
let bin: string;
let packedFiles: string[];

beforeAll(async () => {
  work = mkdtempSync(path.join(tmpdir(), 'hookbox-cli-pack-'));
  const pkgDir = await buildCli(path.join(work, 'pkg'));
  const { stdout } = await exec('npm', ['pack', '--json', '--pack-destination', work], { cwd: pkgDir });
  const [packed] = JSON.parse(stdout) as { filename: string; files: { path: string }[] }[];
  packedFiles = packed.files.map((f) => f.path).sort();

  const project = path.join(work, 'project');
  await exec('mkdir', ['-p', project]);
  writeFileSync(path.join(project, 'package.json'), '{"name":"consumer","private":true}');
  await exec('npm', ['install', '--offline', '--no-audit', '--no-fund', path.join(work, packed.filename)], { cwd: project });
  bin = path.join(project, 'node_modules/.bin/hookbox');
}, 120_000);

afterAll(() => rmSync(work, { recursive: true, force: true }));

function run(args: string[], env: Record<string, string> = {}): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { env: { PATH: process.env.PATH ?? '', ...env } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`hookbox did not exit.\nstdout: ${stdout}\nstderr: ${stderr}`));
    }, 15_000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

describe('hookbox-cli package, installed from its tarball', { timeout: 20_000 }, () => {
  it('ships only the bundle, its manifest, README and LICENSE', () => {
    expect(packedFiles).toEqual(['LICENSE', 'README.md', 'hookbox.js', 'package.json']);
  });

  it('has no dependencies and the same version and Node range as the repo', () => {
    const manifest = JSON.parse(readFileSync(path.join(work, 'pkg/package.json'), 'utf8'));
    const root = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    expect(manifest).toMatchObject({ name: 'hookbox-cli', version: root.version, engines: root.engines, bin: { hookbox: 'hookbox.js' } });
    expect(manifest).not.toHaveProperty('dependencies');
    // Only Node built-ins may be imported at runtime.
    const imports = readFileSync(path.join(work, 'pkg/hookbox.js'), 'utf8').match(/from\s*"[^"]+"/g) ?? [];
    for (const imp of imports) expect(imp).toMatch(/"node:/);
  });

  it('--version prints the package version', async () => {
    const { code, stdout } = await run(['--version']);
    expect(code).toBe(0);
    expect(stdout.trim()).toBe(rootVersion);
  });

  it('--help shows hookbox commands, not the repo-only npm run form', async () => {
    const { code, stdout } = await run(['--help']);
    expect(code).toBe(0);
    expect(stdout).toContain('hookbox relay --url <hookbox-url> --slug <endpoint-slug>');
    expect(stdout).toContain('hookbox replay <event-id>');
    expect(stdout).toContain('--allow-origin');
    expect(stdout).not.toContain('npm run');
  });

  it('exits 1 with usage for no command or an unknown one', async () => {
    expect((await run([])).code).toBe(1);
    const unknown = await run(['forward']);
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain('Unknown command: forward');
  });

  it('relay: a missing --slug gets no npm `--` hint', async () => {
    const { code, stderr } = await run(['relay', 'stripe']);
    expect(code).toBe(1);
    expect(stderr).toContain('--slug is required');
    expect(stderr).not.toContain('npm kept the flags');
  });

  it('relay: exits 1 on a wrong token instead of retrying', async () => {
    const hookbox = await startServer((_req, res) => {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end('{"error":"Unauthorized"}');
    });
    const { code, stderr } = await run(['relay', '--url', hookbox.origin, '--slug', 'demo'], { HOOKBOX_TOKEN: 'wrong' });
    expect(code).toBe(1);
    expect(stderr).toContain('Unauthorized: set HOOKBOX_TOKEN');
    expect(hookbox.requests[0].headers.authorization).toBe('Bearer wrong');
    await hookbox.close();
  });

  it('replay: sends the stored event to --target and exits 0', async () => {
    const event = {
      id: 'evt-1',
      endpoint_id: 'demo',
      method: 'POST',
      path: '/hooks',
      query: 'a=1',
      headers: JSON.stringify({ 'content-type': 'application/json', 'x-signature': 'sig' }),
      body_base64: Buffer.from('{"ok":true}').toString('base64'),
      body_text: '{"ok":true}',
      body_size: 11,
      body_truncated: 0,
      content_type: 'application/json',
      source_ip: null,
      received_at: new Date().toISOString(),
    };
    const hookbox = await startServer((req, res) => {
      const ok = req.url === '/api/events/evt-1' && req.headers.authorization === 'Bearer tok';
      res.writeHead(ok ? 200 : 404, { 'content-type': 'application/json' });
      res.end(ok ? JSON.stringify({ event, replays: [] }) : '{}');
    });
    const app = await startServer();
    const { code, stdout } = await run(['replay', 'evt-1', '--url', hookbox.origin, '--target', app.origin], { HOOKBOX_TOKEN: 'tok' });
    expect(code).toBe(0);
    expect(stdout).toContain(`POST ${app.origin}/hooks?a=1 -> HTTP 200`);
    expect(app.requests[0].body.toString()).toBe('{"ok":true}');
    expect(app.requests[0].headers['x-signature']).toBe('sig');
    await hookbox.close();
    await app.close();
  });

  it('replay: a missing ID shows the hookbox form of the command', async () => {
    const { code, stderr } = await run(['replay']);
    expect(code).toBe(1);
    expect(stderr).toContain('replay needs an event ID: hookbox replay <event-id>');
  });
});
