// Guards that keep the repo deployable by anyone who clones it.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { releaseNotes } from '../../scripts/release-notes';
import { FAVICON_DATA_URI } from '../../src/ui';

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

// Checks that keep the shared, upstream repo deployable by anyone. A
// self-hoster's own copy is expected to differ: the Deploy to Cloudflare
// button writes their database ID into it, so their CI skips these. Locally
// and in this repo's own CI (including pull requests from forks, which run in
// this repo), they always run.
const UPSTREAM_REPO = 'Auwalms/hookbox';
const isUpstreamRepo = (repo: string | undefined) => !repo || repo === UPSTREAM_REPO;
const isUpstream = () => isUpstreamRepo(process.env.GITHUB_REPOSITORY);

describe('self-hosting', () => {
  it.runIf(isUpstream())('wrangler.jsonc has no account-specific database_id', () => {
    // Wrangler finds the database by name in each deployer's own account.
    // A committed ID (e.g. written back by `wrangler deploy`) would make
    // every other clone's deploy fail.
    for (const db of wranglerConfig().d1_databases) {
      expect(db, 'discard the database_id Wrangler wrote: git restore wrangler.jsonc').not.toHaveProperty(
        'database_id'
      );
    }
  });

  it('only the upstream repo enforces the shared-config checks', () => {
    expect(isUpstreamRepo(undefined)).toBe(true); // local runs
    expect(isUpstreamRepo('Auwalms/hookbox')).toBe(true);
    expect(isUpstreamRepo('someone/hookbox')).toBe(false); // a Deploy-button copy
  });

  it.runIf(isUpstream())('wrangler.jsonc has no account_id or custom routes', () => {
    const config = wranglerConfig();
    expect(config).not.toHaveProperty('account_id');
    expect(config).not.toHaveProperty('routes');
    expect(config).not.toHaveProperty('route');
  });

  it('local secrets are git-ignored', () => {
    const ignored = read('.gitignore').split('\n').map((l) => l.trim());
    expect(ignored).toContain('.dev.vars');
  });

  it('the example vars file has an empty token, so no deploy flow can pre-fill a known one', () => {
    // The Deploy to Cloudflare button reads secrets from this file.
    expect(read('.dev.vars.example')).toMatch(/^ADMIN_TOKEN=$/m);
  });

  it('package.json describes every secret and binding for the Deploy to Cloudflare setup page', () => {
    const bindings = JSON.parse(read('package.json')).cloudflare?.bindings ?? {};
    const config = wranglerConfig();
    const names = [
      'ADMIN_TOKEN',
      ...config.d1_databases.map((d: { binding: string }) => d.binding),
      ...Object.keys(config.vars ?? {}),
    ];
    for (const name of names) {
      expect(bindings[name]?.description, `add cloudflare.bindings.${name}.description to package.json`).toBeTruthy();
    }
    expect(bindings.ADMIN_TOKEN.description).toContain('openssl rand -base64 32');
  });

  it('migrations run by binding name, so a database renamed during setup still works', () => {
    const scripts = JSON.parse(read('package.json')).scripts;
    const binding = wranglerConfig().d1_databases[0].binding;
    expect(scripts['db:migrate:remote']).toBe(`wrangler d1 migrations apply ${binding} --remote`);
    expect(scripts.deploy).toMatch(/^npm run db:migrate:remote && wrangler deploy$/);
  });
});

// Dependabot updates Wrangler but never compatibility_date, so this test is
// the reminder. It fails once the date falls more than MAX_AGE_DAYS behind,
// which can happen on a PR that changes nothing else: bump the date (to no
// later than the installed workerd's release date) and run the tests.
const MAX_AGE_DAYS = 180;

describe('compatibility date', () => {
  const date = wranglerConfig().compatibility_date as string;

  it('is a real YYYY-MM-DD date', () => {
    expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(Number.isNaN(Date.parse(`${date}T00:00:00Z`))).toBe(false);
  });

  it(`is no more than ${MAX_AGE_DAYS} days old`, () => {
    const ageDays = (Date.now() - Date.parse(`${date}T00:00:00Z`)) / 86_400_000;
    expect(
      ageDays,
      `compatibility_date ${date} is ${Math.floor(ageDays)} days old. Set it to a recent date in ` +
        'wrangler.jsonc, then run npm test and check the Workers compatibility flags changelog.'
    ).toBeLessThanOrEqual(MAX_AGE_DAYS);
  });
});

describe('icon', () => {
  it("docs/icon.svg (shown in the README) is the dashboard's favicon", () => {
    const svg = decodeURIComponent(FAVICON_DATA_URI.slice('data:image/svg+xml,'.length));
    expect(read('docs/icon.svg').trim(), 'regenerate docs/icon.svg from FAVICON_SVG in src/ui.ts').toBe(svg);
  });

  it("site/icon.svg (the GitHub Pages site's icon) is the dashboard's favicon", () => {
    const svg = decodeURIComponent(FAVICON_DATA_URI.slice('data:image/svg+xml,'.length));
    expect(read('site/icon.svg').trim(), 'copy docs/icon.svg to site/icon.svg').toBe(svg);
  });
});

describe('release metadata', () => {
  it('package.json version has a non-empty CHANGELOG entry (the release notes)', () => {
    const { version } = JSON.parse(read('package.json'));
    expect(() => releaseNotes(read('CHANGELOG.md'), version), `add a "## [${version}]" section to CHANGELOG.md`).not.toThrow();
  });
});

describe('releaseNotes', () => {
  const changelog = [
    '# Changelog',
    '',
    '## Unreleased',
    '',
    '## [0.2.0] - 2026-12-15',
    '',
    '### Features',
    '',
    '- B',
    '',
    '## [0.1.0] - 2026-12-01',
    '',
    '- A',
    '',
    '[0.2.0]: https://example.com/0.2.0',
    '[0.1.0]: https://example.com/0.1.0',
  ].join('\n');

  it('returns only that version, up to the next heading or the link list', () => {
    expect(releaseNotes(changelog, '0.2.0')).toBe('### Features\n\n- B');
    expect(releaseNotes(changelog, '0.1.0')).toBe('- A');
  });

  it('refuses a missing or empty section', () => {
    expect(() => releaseNotes(changelog, '9.9.9')).toThrow('no "## [9.9.9]" section');
    expect(() => releaseNotes('## [1.0.0]\n\n## [0.9.0]\n- x', '1.0.0')).toThrow('is empty');
  });
});
