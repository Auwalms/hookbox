import { describe, expect, it } from 'vitest';
import {
  createTailParser,
  makePayload,
  median,
  parseOptions,
  probeIdOf,
  tailInfoOf,
  verdict,
  type Row,
} from '../../scripts/cpu-check';

/** What `wrangler tail --format json` prints: JSON.stringify(event, null, 4). */
const tailOutput = (event: object) => JSON.stringify(event, null, 4) + '\n';

const tailEvent = (probe: string, outcome = 'ok', extra: object = {}) => ({
  outcome,
  scriptName: 'hookbox',
  eventTimestamp: 1,
  event: { request: { url: `https://hookbox.example.workers.dev/h/x?cpu-check=${probe}`, method: 'POST' } },
  logs: [],
  exceptions: [],
  ...extra,
});

describe('parseOptions', () => {
  it('accepts the URL without --url, which is also what npm passes when the `--` is left out', () => {
    // `npm run cpu-check --url https://h.dev` reaches the script as just ['https://h.dev'].
    expect(parseOptions(['https://h.dev'], {}).url).toBe('https://h.dev');
    expect(parseOptions(['https://h.dev', '--repeats', '2'], {})).toMatchObject({ url: 'https://h.dev', repeats: 2 });
  });

  it('explains the `--` separator when no URL arrives', () => {
    expect(() => parseOptions([], {})).toThrow(/npm run cpu-check -- --url/);
    expect(() => parseOptions([], {})).toThrow(/Unknown cli config/);
  });

  it('requires a URL and reads defaults', () => {
    expect(() => parseOptions([], {})).toThrow(/URL is required/);
    expect(parseOptions(['--url', 'https://h.dev/'], { HOOKBOX_TOKEN: 't' })).toEqual({
      url: 'https://h.dev',
      token: 't',
      sizesKb: [1, 64, 128, 256, 512],
      repeats: 3,
      workerName: 'hookbox',
      tail: true,
    });
  });

  it('accepts custom sizes, repeats, worker name and --no-tail', () => {
    expect(
      parseOptions(['--url', 'https://h.dev', '--sizes', '10, 20', '--repeats', '5', '--worker', 'hb', '--no-tail'], {})
    ).toMatchObject({ sizesKb: [10, 20], repeats: 5, workerName: 'hb', tail: false });
    expect(() => parseOptions(['--url', 'https://h.dev', '--sizes', '10,abc'], {})).toThrow(/--sizes/);
  });
});

describe('makePayload', () => {
  it.each([1024, 64 * 1024, 256 * 1024])('is valid JSON of exactly %i bytes, with multi-byte text', (bytes) => {
    const body = makePayload(bytes);
    expect(Buffer.byteLength(body)).toBe(bytes);
    expect(JSON.parse(body).data.length).toBeGreaterThan(0);
    expect(body).toContain('café');
  });
});

describe('tail output parsing', () => {
  it('parses pretty-printed events split across arbitrary chunks', () => {
    const events: any[] = [];
    const feed = createTailParser((e) => events.push(e));
    const text = 'Tailing hookbox...\n' + tailOutput(tailEvent('1kb-1')) + tailOutput(tailEvent('512kb-1', 'exceededCpu'));
    for (let i = 0; i < text.length; i += 7) feed(text.slice(i, i + 7)); // awkward chunk boundaries

    expect(events.map(probeIdOf)).toEqual(['1kb-1', '512kb-1']);
    expect(events.map((e) => tailInfoOf(e).outcome)).toEqual(['ok', 'exceededCpu']);
  });

  it('picks up CPU and wall time when Cloudflare includes them', () => {
    expect(tailInfoOf(tailEvent('a', 'ok', { cpuTime: 3, wallTime: 12 }))).toEqual({
      outcome: 'ok',
      cpuTimeMs: 3,
      wallTimeMs: 12,
    });
    expect(tailInfoOf(tailEvent('a'))).toEqual({ outcome: 'ok', cpuTimeMs: undefined, wallTimeMs: undefined });
  });

  it('ignores events from other traffic', () => {
    expect(probeIdOf({ event: { request: { url: 'https://h.dev/h/real-hook' } } })).toBeNull();
    expect(probeIdOf({ event: { scheduledTime: 1 } })).toBeNull();
  });
});

describe('verdict', () => {
  const row = (sizeKb: number, outcomes: string[], status: number | null = 200): Row => ({
    sizeKb,
    status,
    stored: true,
    outcomes,
  });

  it('passes when every size is ok', () => {
    expect(verdict([row(1, ['ok']), row(256, ['ok', 'ok'])], 256)).toMatch(/^✓ .*current MAX_BODY_BYTES: 256 KB/);
  });

  it('recommends the largest size below the first failure', () => {
    const v = verdict([row(1, ['ok']), row(128, ['ok']), row(256, ['ok', 'exceededCpu']), row(512, ['exceededCpu'])], 256);
    expect(v).toMatch(/^✗ Payloads of 256 KB and up/);
    expect(v).toContain('MAX_BODY_BYTES to 131072 (128 KB)');
  });

  it('treats 5xx responses as failures', () => {
    expect(verdict([row(1, ['ok']), row(64, ['ok'], 503)], 256)).toMatch(/64 KB and up.*1024 \(1 KB\)/);
  });

  it('says the outcome is unknown when tail saw nothing', () => {
    expect(verdict([row(1, []), row(64, [])], 256)).toMatch(/^\? .*Metrics → CPU time/);
  });

  const cpuRow = (sizeKb: number, medianCpuMs: number, maxCpuMs: number): Row => ({
    ...row(sizeKb, ['ok', 'ok', 'ok']),
    medianCpuMs,
    maxCpuMs,
  });

  it('passes when CPU stays at or under 10 ms', () => {
    expect(verdict([cpuRow(1, 2, 4), cpuRow(256, 8, 10)], 256)).toMatch(/^✓ /);
  });

  it('warns instead of passing when CPU went over 10 ms but nothing was stopped', () => {
    // The real run that prompted this: every outcome "ok", max CPU 12–30 ms.
    const v = verdict([cpuRow(1, 3, 12), cpuRow(128, 6, 14), cpuRow(256, 22, 30)], 256);
    expect(v).toMatch(/^⚠ No request was stopped/);
    expect(v).toContain('1 KB, 128 KB, 256 KB');
    expect(v).toContain('median) CPU is over 10 ms from 256 KB up');
  });

  it('calls it occasional spikes when only the max went over', () => {
    expect(verdict([cpuRow(1, 3, 12), cpuRow(256, 9, 25)], 256)).toMatch(/^⚠ .*occasional spikes/);
  });

  it('still reports a failure before any CPU warning', () => {
    expect(verdict([cpuRow(1, 3, 12), { ...cpuRow(256, 40, 60), outcomes: ['exceededCpu'] }], 256)).toMatch(/^✗ /);
  });
});

describe('median', () => {
  it('handles odd, even and empty inputs', () => {
    expect(median([30, 12, 14])).toBe(14);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeUndefined();
  });
});
