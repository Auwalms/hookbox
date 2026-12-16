// Builds the hookbox-cli npm package into dist-cli/:
//   hookbox.js    the CLI, bundled into one file with no dependencies
//   package.json  generated here, with the version from the root package.json
//   README.md     from cli/README.md
//   LICENSE       from the repo root
// Publish with: npm publish ./dist-cli
import { build } from 'esbuild';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const PACKAGE_NAME = 'hookbox-cli';

export function packageJson(version: string, engines: Record<string, string>) {
  return {
    name: PACKAGE_NAME,
    version,
    description: 'Relay webhooks from a self-hosted Hookbox to localhost, and replay captured events.',
    license: 'MIT',
    type: 'module',
    bin: { hookbox: 'hookbox.js' },
    files: ['hookbox.js'],
    engines,
    repository: { type: 'git', url: 'git+https://github.com/Auwalms/hookbox.git', directory: 'cli' },
    homepage: 'https://github.com/Auwalms/hookbox#readme',
    bugs: 'https://github.com/Auwalms/hookbox/issues',
    keywords: ['webhook', 'webhooks', 'relay', 'localhost', 'tunnel', 'replay', 'cloudflare-workers', 'hookbox'],
  };
}

export async function buildCli(outDir = path.join(ROOT, 'dist-cli')): Promise<string> {
  const root = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  const outfile = path.join(outDir, 'hookbox.js');
  await build({
    entryPoints: [path.join(ROOT, 'cli/hookbox.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    // Only Node built-ins at runtime: the package has no dependencies.
    packages: 'bundle',
    banner: { js: '#!/usr/bin/env node' },
    define: { __HOOKBOX_VERSION__: JSON.stringify(root.version) },
    legalComments: 'none',
    logLevel: 'warning',
  });
  chmodSync(outfile, 0o755);

  writeFileSync(path.join(outDir, 'package.json'), JSON.stringify(packageJson(root.version, root.engines), null, 2) + '\n');
  copyFileSync(path.join(ROOT, 'cli/README.md'), path.join(outDir, 'README.md'));
  copyFileSync(path.join(ROOT, 'LICENSE'), path.join(outDir, 'LICENSE'));
  return outDir;
}

/* istanbul ignore if -- runs only when the file is executed as a script */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = await buildCli(process.argv[2] ? path.resolve(process.argv[2]) : undefined);
  console.log(`Built ${PACKAGE_NAME} into ${path.relative(process.cwd(), out) || '.'}`);
}
