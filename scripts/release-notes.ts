// Prints one version's section of CHANGELOG.md, for the GitHub release body.
// Used by .github/workflows/release.yml: npx tsx scripts/release-notes.ts 0.2.0
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** The body under "## [version]" up to the next "## " heading or link list. Throws if missing or empty. */
export function releaseNotes(changelog: string, version: string): string {
  const lines = changelog.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`## [${version}]`));
  if (start === -1) throw new Error(`CHANGELOG.md has no "## [${version}]" section.`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith('## ') || /^\[[^\]]+\]: /.test(l));
  const body = (end === -1 ? rest : rest.slice(0, end)).join('\n').trim();
  if (!body) throw new Error(`The "## [${version}]" section of CHANGELOG.md is empty.`);
  return body;
}

/* istanbul ignore if -- runs only when the file is executed as a script */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const version = (process.argv[2] ?? '').replace(/^v/, '');
  if (!version) {
    console.error('Usage: tsx scripts/release-notes.ts <version>');
    process.exit(1);
  }
  try {
    console.log(releaseNotes(readFileSync('CHANGELOG.md', 'utf8'), version));
  } catch (err) {
    console.error(`Error: ${(err as Error).message}`);
    process.exit(1);
  }
}
