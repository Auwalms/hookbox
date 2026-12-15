import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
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
