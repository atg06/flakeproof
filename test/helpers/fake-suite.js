// Shared helpers for OZ-002/003/008/009 tests: a fake "test command" that writes JUnit XML
// deterministically (driven by FLAKEPROOF_RUN and env switches) and tmp-dir utilities.
// Importing this file has no side effects.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function mkTmp(prefix = 'fp-t-') {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}
export function rmTmp(dir) {
  if (dir && path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep)) fs.rmSync(dir, { recursive: true, force: true });
}

const FAKE = `
const fs = require('fs'), path = require('path'), cp = require('child_process');
const run = Number(process.env.FLAKEPROOF_RUN || 0);
const out = process.argv[2];
const env = process.env;
const list = (k) => (env[k] || '').split(',').filter(Boolean).map(Number);
if (env.HANG === '1') {
  const marker = env.MARKER;
  cp.spawn(process.execPath, ['-e', "setTimeout(()=>require('fs').writeFileSync(process.argv[1],'alive'), 3000)", marker], { stdio: 'ignore' });
  setTimeout(() => {}, 20000);
  return;
}
if (env.ONLY_RUN && Number(env.ONLY_RUN) !== run) process.exit(Number(env.NOREPORT_EXIT || 0));
if (env.NOREPORT === '1') process.exit(Number(env.NOREPORT_EXIT || 1));
const cases = [['ok_test', true]];
cases.push(['flaky_test', !list('FAIL_RUNS').includes(run) && env.FLAKY_FAIL !== '1']);
if (env.REAL_FAIL === '1') cases.push(['real_test', false]);
if (env.EXTRA_FAIL) cases.push([env.EXTRA_FAIL, false]);
let xml = '<?xml version="1.0" encoding="utf-8"?><testsuites><testsuite name="fake" tests="' + cases.length + '">';
let failed = 0;
for (const [name, ok] of cases) {
  xml += '<testcase classname="suite.fake" name="' + name + '" time="0.01">';
  if (!ok) { failed++; xml += '<failure message="' + (name === 'flaky_test' ? 'timeout waiting for flaky_test' : 'boom in ' + name) + '">trace</failure>'; }
  xml += '</testcase>';
}
xml += '</testsuite></testsuites>';
if (env.GARBAGE === '1') xml = '<testsuites><testsuite';
fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
fs.writeFileSync(out, xml);
process.exit(env.EXIT_OVERRIDE !== undefined ? Number(env.EXIT_OVERRIDE) : failed ? 1 : 0);
`;

/** Write the fake suite script into dir; returns its absolute path. */
export function writeFake(dir) {
  const f = path.join(dir, 'fake-suite.cjs');
  fs.writeFileSync(f, FAKE);
  return f;
}

/** Shell command string running the fake suite with the given report path. */
export function fakeCmd(script, reportPath) {
  return `"${process.execPath}" "${script}" ${reportPath}`;
}

/** Environment for child processes: current env minus CI/flakeproof variables. */
export function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (/^(GITHUB_|CI_|CI$|FLAKEPROOF_|FAIL_RUNS|FLAKY_FAIL|REAL_FAIL|EXTRA_FAIL|HANG|MARKER|ONLY_RUN|NOREPORT|GARBAGE|EXIT_OVERRIDE|NO_COLOR)/.test(k)) delete env[k];
  }
  env.NO_COLOR = '1';
  return { ...env, ...extra };
}
