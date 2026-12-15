#!/usr/bin/env node
// `npm run relay` in a clone of the repo:
//   npm run relay -- --url ... --slug ...
//   npm run relay -- replay <event-id> --url ...
// The published package's entry point is ./hookbox.ts.
import { runRelay, runReplay } from './commands';
import { REPO_INVOCATION } from './lib';

const argv = process.argv.slice(2);
const run = argv[0] === 'replay' ? runReplay(argv.slice(1), REPO_INVOCATION) : runRelay(argv, REPO_INVOCATION);
run.catch((err) => {
  console.error('[relay] Fatal error:', err);
  process.exit(1);
});
