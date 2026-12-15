#!/usr/bin/env node
/**
 * Measures whether webhook ingest stays within the free plan's CPU limit
 * (10 ms per request) as payloads grow, against your *deployed* Worker.
 *
 *   HOOKBOX_TOKEN=... npm run cpu-check -- --url https://hookbox.<you>.workers.dev
 *
 * It creates a temporary endpoint, starts `wrangler tail` to read each
 * request's outcome from Cloudflare, sends payloads of increasing size
 * (3 of each), prints a table, then deletes the endpoint. About 20 Worker
 * requests in total. Local `wrangler dev` does not enforce CPU limits, so
 * this only means something against the real deployment.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export interface Options {
  url: string;
  token?: string;
  sizesKb: number[];
  repeats: number;
  workerName: string;
  tail: boolean;
}

export function parseOptions(argv: string[], env: Record<string, string | undefined>): Options {
  const get = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : undefined;
  };
  // A bare URL works too, e.g. `npm run cpu-check https://…`. That is also
  // what the script receives when npm swallows `--url` because the `--`
  // separator was left out (npm then passes only the value through).
  const positionalUrl = argv.find((a, i) => /^https?:\/\//.test(a) && !argv[i - 1]?.startsWith('--'));
  const url = (get('--url') ?? positionalUrl ?? env.HOOKBOX_URL ?? '').replace(/\/$/, '');
  if (!/^https?:\/\//.test(url)) {
    throw new Error(
      'the deployed Hookbox URL is required, e.g.\n' +
        '  npm run cpu-check -- --url https://hookbox.<you>.workers.dev\n' +
        'Note the `--` after `cpu-check`: without it npm keeps the flags for itself\n' +
        '("Unknown cli config") and never passes them to this script.'
    );
  }
  const sizesKb = (get('--sizes') ?? '1,64,128,256,512').split(',').map((s) => Number(s.trim()));
  if (sizesKb.some((n) => !Number.isFinite(n) || n <= 0)) throw new Error('--sizes must be KB values, e.g. 1,64,256');
  const repeats = Number(get('--repeats') ?? 3);
  return {
    url,
    token: get('--token') ?? env.HOOKBOX_TOKEN,
    sizesKb,
    repeats: Number.isInteger(repeats) && repeats > 0 ? repeats : 3,
    workerName: get('--worker') ?? 'hookbox',
    tail: !argv.includes('--no-tail'),
  };
}

/** A realistic JSON webhook body (array of records) of exactly `bytes` bytes. */
export function makePayload(bytes: number): string {
  const record = (i: number) =>
    JSON.stringify({
      id: `evt_${i.toString(36).padStart(8, '0')}`,
      type: 'invoice.payment_succeeded',
      amount: 4200 + i,
      currency: 'ngn',
      customer: { id: `cus_${i}`, email: `customer${i}@example.com`, name: 'Ada Lovelace' },
      metadata: { order: `ORD-${100000 + i}`, note: 'naïve café — ✓ multi-byte UTF-8' },
    });
  const parts: string[] = [];
  let size = '{"data":['.length + ']}'.length;
  for (let i = 0; ; i++) {
    const next = record(i);
    const add = Buffer.byteLength(next) + (parts.length ? 1 : 0);
    if (size + add > bytes) break;
    parts.push(next);
    size += add;
  }
  const body = `{"data":[${parts.join(',')}]}`;
  // Pad with spaces (valid JSON whitespace) to hit the exact size.
  return body + ' '.repeat(Math.max(0, bytes - Buffer.byteLength(body)));
}

export interface TailInfo {
  outcome: string;
  cpuTimeMs?: number;
  wallTimeMs?: number;
}

/**
 * `wrangler tail --format json` prints each event as pretty-printed JSON
 * (4-space indent), so top-level objects open with "{" and close with "}"
 * at column 0. Feed stdout chunks in; get parsed events out.
 */
export function createTailParser(onEvent: (event: any) => void): (chunk: string) => void {
  let pending = '';
  let lines: string[] | null = null;
  return (chunk) => {
    pending += chunk;
    const parts = pending.split('\n');
    pending = parts.pop() ?? '';
    for (const line of parts) {
      if (lines === null) {
        if (line === '{') lines = ['{'];
        continue;
      }
      lines.push(line);
      if (line === '}') {
        try {
          onEvent(JSON.parse(lines.join('\n')));
        } catch {
          // Not an event (or truncated output): skip it.
        }
        lines = null;
      }
    }
  };
}

/** Probe id from a tailed request URL, e.g. ...?cpu-check=256kb-2 → "256kb-2". */
export function probeIdOf(event: any): string | null {
  const url = event?.event?.request?.url;
  if (typeof url !== 'string') return null;
  try {
    return new URL(url).searchParams.get('cpu-check');
  } catch {
    return null;
  }
}

export function tailInfoOf(event: any): TailInfo {
  const num = (v: unknown) => (typeof v === 'number' ? v : undefined);
  return {
    outcome: String(event?.outcome ?? 'unknown'),
    cpuTimeMs: num(event?.cpuTime),
    wallTimeMs: num(event?.wallTime),
  };
}

export interface Row {
  sizeKb: number;
  status: number | null;
  stored: boolean;
  outcomes: string[];
  medianCpuMs?: number;
  maxCpuMs?: number;
}

/** The free plan's nominal CPU time per request. Cloudflare may let short bursts above it through. */
export const FREE_PLAN_CPU_MS = 10;

export function median(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** "10× ok" or "8× ok, 1× exceededCpu, 1 not seen": stays narrow however many repeats are run. */
export function summarizeOutcomes(outcomes: string[], notSeen: number): string {
  const counts = new Map<string, number>();
  for (const o of outcomes) counts.set(o, (counts.get(o) ?? 0) + 1);
  const parts = [...counts].map(([o, n]) => `${n}× ${o}`);
  if (notSeen > 0) parts.push(`${notSeen} not seen`);
  return parts.join(', ') || '(not seen)';
}

/** The plain-language conclusion printed under the table. */
export function verdict(rows: Row[], currentMaxBodyKb: number | null, repeats = 3): string {
  const confident = repeats >= 10;
  const failing = rows.filter((r) => r.outcomes.some((o) => o !== 'ok') || r.status === null || r.status >= 500);
  const unseen = rows.filter((r) => r.outcomes.length === 0);
  if (failing.length > 0) {
    const smallest = Math.min(...failing.map((r) => r.sizeKb));
    const safe = rows.filter((r) => r.sizeKb < smallest && !failing.includes(r)).map((r) => r.sizeKb);
    const advice = safe.length
      ? `Set MAX_BODY_BYTES to ${Math.max(...safe) * 1024} (${Math.max(...safe)} KB) or lower in wrangler.jsonc.`
      : 'Even the smallest payload failed: check the Worker logs before changing limits.';
    return `✗ Payloads of ${smallest} KB and up failed or exceeded the CPU limit. ${advice}`;
  }
  if (unseen.length === rows.length) {
    return (
      '? No wrangler tail data, so the CPU outcome is unknown. All requests were answered. ' +
      'Check Workers & Pages → hookbox → Metrics → CPU time in the Cloudflare dashboard.'
    );
  }
  const cap = currentMaxBodyKb ? ` (current MAX_BODY_BYTES: ${currentMaxBodyKb} KB)` : '';
  const over = rows.filter((r) => r.maxCpuMs !== undefined && r.maxCpuMs > FREE_PLAN_CPU_MS);
  if (over.length > 0) {
    const typicalOver = rows.filter((r) => r.medianCpuMs !== undefined && r.medianCpuMs > FREE_PLAN_CPU_MS);
    const sizes = over.map((r) => `${r.sizeKb} KB`).join(', ');
    let advice: string;
    if (typicalOver.length > 0) {
      const firstOver = Math.min(...typicalOver.map((r) => r.sizeKb));
      const below = rows.filter((r) => r.sizeKb < firstOver).map((r) => r.sizeKb);
      const next = !confident
        ? 'Re-run with --repeats 10 to confirm before lowering MAX_BODY_BYTES.'
        : below.length
          ? `Set MAX_BODY_BYTES to ${Math.max(...below) * 1024} (${Math.max(...below)} KB) in wrangler.jsonc.`
          : 'Even the smallest payload is over: check the Worker logs before changing limits.';
      advice =
        `Typical (median) CPU is over ${FREE_PLAN_CPU_MS} ms from ${firstOver} KB up, ` +
        `so those sizes are the ones most likely to be stopped under load. ${next}`;
    } else {
      advice =
        'The median stayed under the limit, so these look like occasional spikes (often a cold isolate).' +
        (confident ? ' No change needed.' : ' Re-run with --repeats 10 to confirm.');
    }
    return (
      `⚠ No request was stopped${cap}, but some went over the free plan's nominal ${FREE_PLAN_CPU_MS} ms CPU ` +
      `(max over at: ${sizes}). ${advice}`
    );
  }
  return `✓ Every payload size stayed within the free plan's ${FREE_PLAN_CPU_MS} ms CPU${cap}.`;
}

// ---------------------------------------------------------------------------

/* istanbul ignore next -- needs a deployed Worker and `wrangler tail`, so it can't run in CI. The helpers above are unit-tested. */
async function main(): Promise<void> {
  let opts: Options;
  try {
    opts = parseOptions(process.argv.slice(2), process.env);
  } catch (err) {
    console.error(`Error: ${(err as Error).message}`);
    process.exit(1);
  }

  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  const apiCall = (path: string, init: RequestInit = {}) =>
    fetch(`${opts.url}${path}`, { ...init, headers });

  const slug = `cpu-check-${Math.random().toString(36).slice(2, 8)}`;
  let created: Response;
  try {
    created = await apiCall('/api/endpoints', {
      method: 'POST',
      body: JSON.stringify({ id: slug, name: 'CPU check (temporary)' }),
    });
  } catch (err) {
    const cause = (err as { cause?: { message?: string } }).cause?.message ?? (err as Error).message;
    console.error(`Could not reach ${opts.url} (${cause}). Check the URL: it is printed by \`npm run deploy\`.`);
    process.exit(1);
  }
  if (created.status === 401) {
    console.error('Unauthorized: set HOOKBOX_TOKEN to your ADMIN_TOKEN.');
    process.exit(1);
  }
  if (!created.ok) {
    console.error(`Could not create the test endpoint: HTTP ${created.status} ${await created.text()}`);
    process.exit(1);
  }
  const storage = (await (await apiCall('/api/storage')).json().catch(() => ({}))) as { maxBodyBytes?: number };
  const maxBodyKb = storage.maxBodyBytes ? storage.maxBodyBytes / 1024 : null;
  console.log(`Created temporary endpoint /h/${slug}${maxBodyKb ? ` (MAX_BODY_BYTES: ${maxBodyKb} KB)` : ''}`);

  const tailed = new Map<string, TailInfo>();
  let tail: ChildProcess | null = null;
  const cleanup = async () => {
    tail?.kill('SIGTERM');
    await apiCall(`/api/endpoints/${slug}`, { method: 'DELETE' }).catch(() => {});
  };
  process.on('SIGINT', () => void cleanup().then(() => process.exit(130)));

  try {
    if (opts.tail) {
      console.log(`Starting wrangler tail ${opts.workerName} (needs \`npx wrangler login\`)...`);
      tail = spawn('npx', ['wrangler', 'tail', opts.workerName, '--format', 'json'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
      });
      let tailErr = '';
      tail.stderr?.on('data', (d) => (tailErr += d));
      const feed = createTailParser((event) => {
        const id = probeIdOf(event);
        if (id) tailed.set(id, tailInfoOf(event));
      });
      tail.stdout?.on('data', (d: Buffer) => feed(d.toString('utf8')));

      // Tail takes a few seconds to attach. Ping until it sees our traffic.
      let ready = false;
      for (let i = 0; i < 15 && !ready; i++) {
        await fetch(`${opts.url}/h/${slug}?cpu-check=warmup-${i}`);
        await new Promise((r) => setTimeout(r, 2000));
        ready = [...tailed.keys()].some((k) => k.startsWith('warmup'));
        if (tail.exitCode !== null) break;
      }
      if (!ready) {
        console.warn(
          `wrangler tail did not attach${tailErr ? `:\n${tailErr.trim().split('\n').slice(-3).join('\n')}` : ''}\n` +
            'Continuing without it: the table will show responses only.'
        );
      } else {
        console.log('Tail attached.');
      }
    }

    const results: { sizeKb: number; id: string; status: number | null; stored: boolean }[] = [];
    for (const sizeKb of opts.sizesKb) {
      const body = makePayload(sizeKb * 1024);
      for (let r = 1; r <= opts.repeats; r++) {
        const id = `${sizeKb}kb-${r}`;
        let status: number | null = null;
        let stored = false;
        try {
          const res = await fetch(`${opts.url}/h/${slug}?cpu-check=${id}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body,
          });
          status = res.status;
          stored = res.headers.has('x-hookbox-event-id');
          await res.arrayBuffer();
        } catch {
          status = null;
        }
        results.push({ sizeKb, id, status, stored });
        process.stdout.write('.');
      }
    }
    console.log();

    if (tail) {
      // Tail events arrive a few seconds after the requests.
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline && results.some((r) => !tailed.has(r.id))) {
        await new Promise((r) => setTimeout(r, 500));
      }
    }

    const rows: Row[] = opts.sizesKb.map((sizeKb) => {
      const mine = results.filter((r) => r.sizeKb === sizeKb);
      const infos = mine.map((r) => tailed.get(r.id)).filter((x): x is TailInfo => Boolean(x));
      const cpu = infos.map((i) => i.cpuTimeMs).filter((x): x is number => x !== undefined);
      return {
        sizeKb,
        status: mine.every((r) => r.status === mine[0].status) ? mine[0].status : null,
        stored: mine.every((r) => r.stored),
        outcomes: infos.map((i) => i.outcome),
        medianCpuMs: median(cpu),
        maxCpuMs: cpu.length ? Math.max(...cpu) : undefined,
      };
    });

    const ms = (v: number | undefined) => (v !== undefined ? `${v} ms` : 'n/a');
    console.log('\n  Size     HTTP  Stored  Tail outcome(s)              Median CPU  Max CPU');
    for (const r of rows) {
      const missing = results.filter((x) => x.sizeKb === r.sizeKb).length - r.outcomes.length;
      const outcomes = summarizeOutcomes(r.outcomes, missing);
      console.log(
        `  ${`${r.sizeKb} KB`.padEnd(8)} ${String(r.status ?? 'ERR').padEnd(5)} ${(r.stored ? 'yes' : 'NO').padEnd(7)} ` +
          `${outcomes.padEnd(28)} ${ms(r.medianCpuMs).padEnd(11)} ${ms(r.maxCpuMs)}`
      );
    }
    console.log(`\n${verdict(rows, maxBodyKb, opts.repeats)}`);
    if (rows.every((r) => r.maxCpuMs === undefined) && rows.some((r) => r.outcomes.length)) {
      console.log(
        'Exact CPU ms not reported by tail; outcome "exceededCpu" is what matters. For per-request CPU, see\n' +
          'Workers & Pages → hookbox → Metrics → CPU time in the Cloudflare dashboard.'
      );
    }
  } finally {
    await cleanup();
    console.log(`Deleted temporary endpoint /h/${slug}.`);
  }
  process.exit(0);
}

/* istanbul ignore if -- runs only when the file is executed as a script */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('cpu-check failed:', err);
    process.exit(1);
  });
}
