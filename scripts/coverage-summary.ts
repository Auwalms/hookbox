// Turns coverage/coverage-summary.json into a Markdown table for the GitHub
// Actions job summary: npx tsx scripts/coverage-summary.ts >> "$GITHUB_STEP_SUMMARY"
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

type Metric = { pct: number; covered: number; total: number };
type Summary = Record<string, { lines: Metric; statements: Metric; branches: Metric; functions: Metric }>;

const METRICS = ['lines', 'statements', 'branches', 'functions'] as const;

export function coverageMarkdown(summary: Summary, root: string): string {
  const pct = (m: Metric) => `${m.pct.toFixed(1)}%`;
  const rows = Object.entries(summary)
    .filter(([file]) => file !== 'total')
    .map(([file, s]) => `| \`${path.relative(root, file)}\` | ${METRICS.map((k) => pct(s[k])).join(' | ')} |`)
    .sort();
  const t = summary.total;
  return [
    '### Test coverage',
    '',
    `**${pct(t.lines)} of lines** · ${pct(t.statements)} statements · ${pct(t.branches)} branches · ${pct(t.functions)} functions`,
    '',
    '<details><summary>By file</summary>',
    '',
    '| File | Lines | Statements | Branches | Functions |',
    '| --- | --- | --- | --- | --- |',
    ...rows,
    '',
    '</details>',
    '',
  ].join('\n');
}

/* istanbul ignore if -- runs only when the file is executed as a script */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const summary = JSON.parse(readFileSync('coverage/coverage-summary.json', 'utf8')) as Summary;
  console.log(coverageMarkdown(summary, process.cwd()));
}
