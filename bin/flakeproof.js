#!/usr/bin/env node
// OZ-009 - executable entry point.
import { main } from '../src/cli.js';

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (e) => {
    process.stderr.write(`flakeproof: error: ${e && e.message ? e.message : e}\n`);
    process.exitCode = 2;
  },
);
