// Guards that keep the repo deployable by anyone who clones it.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../..');
const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');

/** wrangler.jsonc without // comments, parsed. */
function wranglerConfig(): any {
  const json = read('wrangler.jsonc')
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n')
    .replace(/,(\s*[}\]])/g, '$1'); // trailing commas
  return JSON.parse(json);
}

describe('self-hosting', () => {
  it('wrangler.jsonc has no account-specific database_id', () => {
    // Wrangler finds the database by name in each deployer's own account.
    // A committed ID (e.g. written back by `wrangler deploy`) would make
    // every other clone's deploy fail.
    for (const db of wranglerConfig().d1_databases) {
      expect(db, 'discard the database_id Wrangler wrote: git restore wrangler.jsonc').not.toHaveProperty(
        'database_id'
      );
    }
  });

  it('wrangler.jsonc has no account_id or custom routes', () => {
    const config = wranglerConfig();
    expect(config).not.toHaveProperty('account_id');
    expect(config).not.toHaveProperty('routes');
    expect(config).not.toHaveProperty('route');
  });

  it('local secrets are git-ignored', () => {
    const ignored = read('.gitignore').split('\n').map((l) => l.trim());
    expect(ignored).toContain('.dev.vars');
  });

  it('the example vars file holds only a placeholder token', () => {
    expect(read('.dev.vars.example')).toMatch(/^ADMIN_TOKEN=dev-secret-change-me$/m);
  });
});
