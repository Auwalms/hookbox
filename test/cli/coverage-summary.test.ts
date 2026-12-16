import { describe, expect, it } from 'vitest';
import { coverageMarkdown } from '../../scripts/coverage-summary';

const m = (pct: number) => ({ pct, covered: 0, total: 0 });
const entry = (l: number, s: number, b: number, f: number) => ({ lines: m(l), statements: m(s), branches: m(b), functions: m(f) });

describe('coverageMarkdown', () => {
  it('leads with the totals and lists files relative to the repo, sorted', () => {
    const md = coverageMarkdown(
      {
        total: entry(97, 94.88, 85.17, 90.06),
        '/repo/src/index.ts': entry(96.8, 93.5, 86, 77.5),
        '/repo/cli/lib.ts': entry(99.37, 97.77, 93.37, 89.65),
      },
      '/repo'
    );
    expect(md).toContain('**97.0% of lines** · 94.9% statements · 85.2% branches · 90.1% functions');
    const rows = md.split('\n').filter((l) => l.startsWith('| `'));
    expect(rows).toEqual([
      '| `cli/lib.ts` | 99.4% | 97.8% | 93.4% | 89.7% |',
      '| `src/index.ts` | 96.8% | 93.5% | 86.0% | 77.5% |',
    ]);
  });
});
