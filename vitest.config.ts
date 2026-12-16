import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // `npm run test:coverage`. Istanbul, because workerd (where the Worker
    // tests run) doesn't support V8 coverage. Both projects report into one
    // combined report in coverage/.
    // What isn't measured, and why (see docs/DEVELOPMENT.md → Coverage):
    // - cli/commands.ts, cli/relay.ts, cli/hookbox.ts run only as child
    //   processes (relay-process.test.ts, package.test.ts), which Istanbul
    //   can't see into. Their logic lives in cli/lib.ts, which is measured.
    // - The browser code in src/signatures.ts and src/export.ts is a string,
    //   so it counts as one statement; its tests evaluate that exact string.
    // - Script entry points are marked `istanbul ignore` in the source.
    coverage: {
      provider: 'istanbul',
      include: ['src/**/*.ts', 'cli/**/*.ts', 'scripts/**/*.ts'],
      exclude: [
        'src/env.ts', // type declarations only
        'src/types.ts', // type declarations and constants
        'cli/commands.ts',
        'cli/relay.ts',
        'cli/hookbox.ts',
      ],
      reporter: ['text', 'html', 'json-summary', 'lcov'],
      reportsDirectory: './coverage',
      // CI fails if any of these drops below 80%. Don't lower them to land a
      // change; add tests instead. Codecov (codecov.yml) also checks each
      // pull request's new lines.
      thresholds: {
        lines: 80,
        statements: 80,
        branches: 80,
        functions: 80,
      },
    },
    projects: [
      {
        // Worker tests run inside workerd (the real Workers runtime) with local
        // D1 and Durable Objects from wrangler.jsonc. Nothing touches your
        // Cloudflare account.
        plugins: [
          cloudflareTest(async () => ({
            wrangler: { configPath: './wrangler.jsonc' },
            miniflare: {
              bindings: {
                ADMIN_TOKEN: 'test-token-0123456789-abcdefghij',
                // Small cap so truncation is cheap to exercise.
                MAX_BODY_BYTES: '1024',
                TEST_MIGRATIONS: await readD1Migrations('./migrations'),
              },
            },
          })),
        ],
        test: {
          name: 'worker',
          include: ['test/**/*.test.ts'],
          exclude: ['test/cli/**', 'test/repo/**'],
          setupFiles: ['./test/setup.ts'],
        },
      },
      {
        // The CLI relay runs on Node, so its tests do too.
        test: {
          name: 'cli',
          include: ['test/cli/**/*.test.ts', 'test/repo/**/*.test.ts'],
          environment: 'node',
        },
      },
    ],
  },
});
