// The "Copy as cURL" command is only useful if pasting it into a shell sends
// the same bytes Hookbox received, so these tests run it through sh and curl.
import { execFile } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { buildCurlCommand, shellQuote } from '../../src/curl';
import { startServer } from './target-server';

const b64 = (s: string | Uint8Array) => Buffer.from(s).toString('base64');

function sh(command: string): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    execFile('sh', ['-c', command], (err, _stdout, stderr) => {
      resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stderr });
    });
  });
}

let server: Awaited<ReturnType<typeof startServer>> | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function sendThroughShell(bodyBytes: Uint8Array, method = 'POST', headers: Record<string, string> = {}) {
  server = await startServer();
  const command = buildCurlCommand({
    method,
    url: `${server.origin}/hook?a=1&b=2`,
    headers: { 'content-type': 'application/octet-stream', ...headers },
    bodyBase64: b64(bodyBytes),
  });
  const { code, stderr } = await sh(`${command} --silent --show-error`);
  expect(stderr).toBe('');
  expect(code).toBe(0);
  expect(server.requests).toHaveLength(1);
  return { command, received: server.requests[0] };
}

describe('shellQuote', () => {
  it('survives single quotes and shell metacharacters', async () => {
    const value = `it's $HOME \`id\` "x" \\ ; | & *`;
    const { code } = await sh(`test ${shellQuote(value)} = ${shellQuote(value)} && printf %s ${shellQuote(value)} | grep -qF -- ${shellQuote(value)}`);
    expect(code).toBe(0);
  });
});

describe('buildCurlCommand, run through a real shell', { timeout: 15_000 }, () => {
  it('sends a JSON body byte for byte, as readable --data-raw text', async () => {
    const body = '{"name":"O\'Brien","note":"$HOME `id` \\\\n","emoji":"✓ ñ","lines":"a\nb\tc"}';
    const { command, received } = await sendThroughShell(new TextEncoder().encode(body));
    expect(command).toContain('--data-raw');
    expect(received.body.toString('utf8')).toBe(body);
    expect(received.method).toBe('POST');
    expect(received.url).toBe('/hook?a=1&b=2');
  });

  it('a body starting with @ is sent as text, not read as a file', async () => {
    const { received } = await sendThroughShell(new TextEncoder().encode('@/etc/passwd'));
    expect(received.body.toString('utf8')).toBe('@/etc/passwd');
  });

  it('sends binary and CRLF bodies through base64 so no byte changes', async () => {
    const bytes = new Uint8Array([0, 1, 2, 13, 10, 255, 254, 39, 92, 0]);
    const { command, received } = await sendThroughShell(bytes);
    expect(command).toContain('base64 --decode');
    expect([...received.body]).toEqual([...bytes]);

    await server!.close();
    const crlf = await sendThroughShell(new TextEncoder().encode('a=1\r\nb=2'));
    expect(crlf.command).toContain('base64 --decode');
    expect(crlf.received.body.toString('utf8')).toBe('a=1\r\nb=2');
  });

  it('keeps signature headers, drops hop-by-hop and Cloudflare headers, and sends empty values', async () => {
    const { received } = await sendThroughShell(new TextEncoder().encode('x'), 'PUT', {
      'stripe-signature': "t=1,v1=a'b",
      'x-empty': '',
      host: 'hookbox.example.workers.dev',
      'cf-ray': 'abc',
      'content-length': '999',
    });
    expect(received.method).toBe('PUT');
    expect(received.headers['stripe-signature']).toBe("t=1,v1=a'b");
    expect(received.headers['x-empty']).toBe('');
    expect(received.headers.host).not.toBe('hookbox.example.workers.dev');
    expect(received.headers['cf-ray']).toBeUndefined();
    expect(received.headers['content-length']).toBe('1');
  });

  it('sends no body for GET', async () => {
    server = await startServer();
    const command = buildCurlCommand({ method: 'GET', url: server.origin + '/', headers: {}, bodyBase64: b64('ignored') });
    expect(command).not.toContain('-X');
    expect(command).not.toContain('data');
    expect((await sh(command + ' --silent')).code).toBe(0);
    expect(server.requests[0].method).toBe('GET');
    expect(server.requests[0].body).toHaveLength(0);
  });
});

describe('buildCurlCommand output', () => {
  it('warns on truncated bodies with a shell comment', () => {
    const command = buildCurlCommand({
      method: 'POST',
      url: 'http://localhost:3000/',
      headers: {},
      bodyBase64: b64('part'),
      truncatedFrom: 500_000,
    });
    expect(command).toMatch(/^# Warning: this body was 500000 bytes/);
    expect(command.split('\n')[1]).toMatch(/^curl /);
  });

  it('uses --head for HEAD', () => {
    expect(buildCurlCommand({ method: 'head', url: 'http://x/', headers: {}, bodyBase64: '' })).toBe("curl --head \\\n  'http://x/'");
  });
});
