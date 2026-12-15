// Entry point of the hookbox-cli npm package (the `hookbox` command).
// scripts/build-cli.ts bundles this file into dist-cli/hookbox.js.
//   hookbox relay --url ... --slug ...
//   hookbox replay <event-id> --url ...
import { runRelay, runReplay } from './commands';
import { PACKAGE_INVOCATION, helpText } from './lib';

/** Set by the build from package.json; undefined when run from source. */
declare const __HOOKBOX_VERSION__: string | undefined;
const VERSION = typeof __HOOKBOX_VERSION__ === 'string' ? __HOOKBOX_VERSION__ : 'dev';

const USAGE = `hookbox ${VERSION}: relay webhooks from your Hookbox to localhost.

Commands:
  hookbox relay  --url <hookbox-url> --slug <endpoint-slug> [options]
  hookbox replay <event-id> --url <hookbox-url> [--target <url>]
  hookbox --help | --version

Set HOOKBOX_TOKEN to your ADMIN_TOKEN. "hookbox relay --help" lists every option.
Self-host Hookbox: https://github.com/Auwalms/hookbox
`;

function main(): void {
  // The relay relies on Node's built-in WebSocket and fetch.
  if (typeof WebSocket === 'undefined' || typeof fetch === 'undefined') {
    console.error(`hookbox needs Node.js 22 or later (this is ${process.version}).`);
    process.exit(1);
  }

  const [command, ...rest] = process.argv.slice(2);
  const fatal = (err: unknown) => {
    console.error('[hookbox] Fatal error:', err);
    process.exit(1);
  };

  switch (command) {
    case 'relay':
      runRelay(rest, PACKAGE_INVOCATION).catch(fatal);
      return;
    case 'replay':
      runReplay(rest, PACKAGE_INVOCATION).catch(fatal);
      return;
    case '-v':
    case '--version':
      console.log(VERSION);
      return;
    case '-h':
    case '--help':
      console.log(USAGE + helpText(PACKAGE_INVOCATION));
      return;
    case undefined:
      console.log(USAGE);
      process.exit(1);
    default:
      console.error(`Unknown command: ${command}\n`);
      console.log(USAGE);
      process.exit(1);
  }
}

main();
