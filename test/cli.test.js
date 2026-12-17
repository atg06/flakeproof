import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HINT_ADVICE } from '../src/analyze/cluster.js';
import { mkTmp, rmTmp, writeFake, cleanEnv } from './helpers/fake-suite.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'flakeproof.js');
const FIX = path.join(ROOT, 'test', 'fixtures', 'junit');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const NODE = process.execPath;
const FLAKY = 'suite.fake::flaky_test';

describe('OZ-009 cli', () => {
  let dir, fake, n = 0;
  before(() => { dir = mkTmp('fp-cli-'); fake = writeFake(dir); });
  after(() => rmTmp(dir));

  const work = () => { const d = path.join(dir, `w${n++}`); fs.mkdirSync(d); return d; };
  const fp = (cwd, args, env = {}) => {
    const r = spawnSync(NODE, [BIN, ...args], { cwd, env: cleanEnv(env), encoding: 'utf8', timeout: 60000 });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  // a project with a recorded hunt in which flaky_test failed on runs 2 and 5
  const hunted = (extraEnv = {}) => {
    const cwd = work();
    const r = fp(cwd, ['hunt', '--runs', '6', '--junit', 'out/junit-{run}.xml', '--', NODE, fake, 'out/junit-{run}.xml'], { FAIL_RUNS: '2,5', ...extraEnv });
    assert.equal(r.code, 0, r.err + r.out);
    return cwd;
  };

  it('--help and per-command --help print usage, exit 0', () => {
    const cwd = work();
    for (const args of [['--help'], ['-h'], [], ['help']]) {
      const r = fp(cwd, args);
      assert.equal(r.code, 0);
      assert.match(r.out, /Usage:/);
      assert.match(r.out, /hunt/);
    }
    for (const cmd of ['ingest', 'hunt', 'report', 'guard', 'quarantine', 'init']) {
      const r = fp(cwd, [cmd, '--help']);
      assert.equal(r.code, 0, cmd);
      assert.match(r.out, new RegExp(`flakeproof ${cmd}`), cmd);
    }
    assert.equal(fp(cwd, ['hunt', '--help', '--', 'x']).code, 0);
  });

  it('--version prints the package version', () => {
    const r = fp(work(), ['--version']);
    assert.equal(r.code, 0);
    assert.equal(r.out.trim(), PKG.version);
  });

  it('usage errors: one friendly line on stderr, exit 2, no stack', () => {
    const cwd = work();
    const cases = [
      [['nonsense'], /unknown command "nonsense"/],
      [['report', '--bogus'], /Unknown option/],
      [['report', '--format', 'pdf'], /--format must be one of/],
      [['hunt', '--runs', '5'], /needs a test command after "--"/],
      [['hunt', '--runs', 'abc', '--', 'x'], /--runs must be an integer/],
      [['guard'], /needs a test command/],
      [['quarantine'], /needs a subcommand/],
      [['quarantine', 'frobnicate'], /unknown quarantine subcommand/],
      [['quarantine', 'add'], /exactly one test id/],
      [['quarantine', 'add', 'x', '--days=-3'], /--days must be an integer/],
    ];
    for (const [args, re] of cases) {
      const r = fp(cwd, args);
      assert.equal(r.code, 2, args.join(' '));
      assert.match(r.err, re, args.join(' '));
      assert.equal(r.err.trim().split('\n').length, 1, args.join(' '));
      assert.equal(r.out, '');
    }
  });

  it('invalid config -> exit 2; stack trace only with FLAKEPROOF_DEBUG=1', () => {
    const cwd = work();
    fs.writeFileSync(path.join(cwd, 'flakeproof.config.json'), '{"minRuns":"three"}');
    const r = fp(cwd, ['report']);
    assert.equal(r.code, 2);
    assert.match(r.err, /^flakeproof: error: Invalid config/);
    assert.doesNotMatch(r.err, /\n\s+at /);
    const d = fp(cwd, ['report'], { FLAKEPROOF_DEBUG: '1' });
    assert.equal(d.code, 2);
    assert.match(d.err, /\n\s+at /);
  });

  it('ingest: records reports as one run, is idempotent, exit 3 when nothing matches', () => {
    const cwd = work();
    fs.mkdirSync(path.join(cwd, 'reports'));
    fs.copyFileSync(path.join(FIX, 'pytest-real.xml'), path.join(cwd, 'reports', 'junit-a.xml'));
    const a = fp(cwd, ['ingest', '--label', 'ci', '--commit', 'abc123', '--branch', 'main']);
    assert.equal(a.code, 0, a.err);
    assert.match(a.out, /Ingested \d+ tests from 1 file as run [0-9a-f]{16}/);
    const b = fp(cwd, ['ingest', 'reports/junit-a.xml']);
    assert.equal(b.code, 0);
    assert.match(b.out, /Already ingested/);
    const lines = fs.readFileSync(path.join(cwd, '.flakeproof', 'history.ndjson'), 'utf8').trim().split('\n');
    assert.equal(lines.length, 1);
    const run = JSON.parse(lines[0]);
    assert.equal(run.label, 'ci');
    assert.equal(run.commit, 'abc123');
    assert.equal(run.branch, 'main');
    const none = fp(work(), ['ingest', 'nothing/*.xml']);
    assert.equal(none.code, 3);
    assert.match(none.err, /no JUnit reports found/);
  });

  it('hunt: records every run, prints progress and a result table, exit 0 even though tests fail', () => {
    const cwd = work();
    const r = fp(cwd, ['hunt', '--runs', '6', '--junit', 'out/junit-{run}.xml', '--', NODE, fake, 'out/junit-{run}.xml'], { FAIL_RUNS: '2,5' });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /\[2\/6\] exit 1, 2 tests, 1 failed/);
    assert.match(r.out, /\[6\/6\] exit 0/);
    assert.match(r.out, /Flaky tests \(1\)/);
    assert.match(r.out, /suite\.fake::flaky_test/);
    assert.match(r.out, /History: 6 runs, 1 flaky/);
    assert.equal(fs.readFileSync(path.join(cwd, '.flakeproof', 'history.ndjson'), 'utf8').trim().split('\n').length, 6);
  });

  it('hunt: quotes arguments with spaces and passes {run} inside them', () => {
    const cwd = work();
    const script = path.join(cwd, 'echo-args.cjs');
    fs.writeFileSync(script, `require('fs').writeFileSync('args-' + process.env.FLAKEPROOF_RUN + '.json', JSON.stringify(process.argv.slice(2)));`);
    const r = fp(cwd, ['hunt', '--runs', '2', '--', NODE, script, 'a b', 'run={run}']);
    assert.equal(r.code, 3);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cwd, 'args-2.json'), 'utf8')), ['a b', 'run=2']);
  });

  it('hunt: no report produced -> exit 3 with a hint', () => {
    const r = fp(work(), ['hunt', '--runs', '2', '--', NODE, '-e', '1']);
    assert.equal(r.code, 3);
    assert.match(r.err, /no run produced a JUnit report/);
  });

  it('hunt: --timeout kills a hanging command', () => {
    const cwd = work();
    const t0 = Date.now();
    const r = fp(cwd, ['hunt', '--runs', '3', '--timeout', '1', '--', NODE, '-e', 'setTimeout(()=>{},30000)']);
    assert.ok(Date.now() - t0 < 15000);
    assert.equal(r.code, 3);
    assert.match(r.out, /\[1\/3\] timeout/);
    assert.match(r.err, /timed out after 1s/);
  });

  it('report: no history -> exit 3', () => {
    const r = fp(work(), ['report']);
    assert.equal(r.code, 3);
    assert.match(r.err, /no history yet/);
  });

  it('report: terminal / markdown / json / html outputs', () => {
    const cwd = hunted();
    const term = fp(cwd, ['report']);
    assert.equal(term.code, 0);
    assert.match(term.out, /Flaky tests \(1\)/);
    assert.doesNotMatch(term.out, /\u001b\[/, 'no colour codes when not a TTY');
    const md = fp(cwd, ['report', '--format', 'markdown']);
    assert.match(md.out, /^## flakeproof report/m);
    const js = fp(cwd, ['report', '--format', 'json', '--top', '5']);
    const parsed = JSON.parse(js.out);
    assert.equal(parsed.version, 1);
    assert.equal(parsed.summary.flaky, 1);
    const html = fp(cwd, ['report', '--format', 'html']);
    assert.equal(html.code, 0);
    assert.match(html.out, /Wrote html report to flakeproof-report\.html/);
    const page = fs.readFileSync(path.join(cwd, 'flakeproof-report.html'), 'utf8');
    assert.match(page, /<!doctype html>/i);
    assert.ok(page.includes(HINT_ADVICE.timeout.slice(0, 30)), 'hint advice reaches the html report');
    const to = fp(cwd, ['report', '--format', 'markdown', '--out', 'sub/r.md']);
    assert.equal(to.code, 0);
    assert.match(fs.readFileSync(path.join(cwd, 'sub', 'r.md'), 'utf8'), /flakeproof report/);
    assert.equal(fp(cwd, ['report', '--min-runs', '0']).code, 2);
  });

  it('report --fail-on-flaky: exit 1 until the flaky test is quarantined', () => {
    const cwd = hunted();
    const a = fp(cwd, ['report', '--fail-on-flaky']);
    assert.equal(a.code, 1);
    assert.match(a.err, /1 non-quarantined flaky test/);
    assert.equal(fp(cwd, ['quarantine', 'add', FLAKY, '--reason', 'known']).code, 0);
    assert.equal(fp(cwd, ['report', '--fail-on-flaky']).code, 0);
    fs.writeFileSync(path.join(cwd, 'flakeproof.config.json'), '{"failOnFlaky":true}');
    assert.equal(fp(cwd, ['quarantine', 'remove', FLAKY]).code, 0);
    assert.equal(fp(cwd, ['report']).code, 1, 'failOnFlaky from the config');
  });

  it('quarantine: add / list / update / remove, expiry, errors', () => {
    const cwd = work();
    const q = () => JSON.parse(fs.readFileSync(path.join(cwd, 'flakeproof.quarantine.json'), 'utf8'));
    assert.match(fp(cwd, ['quarantine', 'list']).out, /No quarantined tests/);
    const add = fp(cwd, ['quarantine', 'add', 'a::b', '--reason', 'slow db', '--days', '10', '--owner', 'sam', '--issue', 'https://x/1'], { FLAKEPROOF_NOW: '2026-12-17T12:00:00Z' });
    assert.equal(add.code, 0, add.err);
    assert.deepEqual(q().tests[0], { id: 'a::b', reason: 'slow db', added: '2026-12-17', expires: '2026-12-27', owner: 'sam', issue: 'https://x/1' });
    const list = fp(cwd, ['quarantine', 'list'], { FLAKEPROOF_NOW: '2026-12-17T12:00:00Z' });
    assert.match(list.out, /a::b/);
    assert.match(list.out, /expires: 2026-12-27/);
    assert.doesNotMatch(list.out, /EXPIRED/);
    assert.match(fp(cwd, ['quarantine', 'list'], { FLAKEPROOF_NOW: '2027-02-01T00:00:00Z' }).out, /\[EXPIRED\]/);
    // updating without --days keeps the expiry; --days 0 means never
    fp(cwd, ['quarantine', 'add', 'a::b', '--reason', 'changed'], { FLAKEPROOF_NOW: '2026-12-17T12:00:00Z' });
    assert.equal(q().tests[0].expires, '2026-12-27');
    assert.equal(q().tests[0].reason, 'changed');
    fp(cwd, ['quarantine', 'add', 'a::b', '--days', '0']);
    assert.equal(q().tests[0].expires, null);
    assert.equal(q().tests.length, 1);
    assert.equal(fp(cwd, ['quarantine', 'remove', 'a::b']).code, 0);
    assert.equal(q().tests.length, 0);
    assert.match(fp(cwd, ['quarantine', 'remove', 'a::b']).out, /not in/);
  });

  it('quarantine suggest: lists, --apply writes; second run finds nothing new', () => {
    const cwd = hunted();
    const s = fp(cwd, ['quarantine', 'suggest']);
    assert.equal(s.code, 0);
    assert.match(s.out, /suite\.fake::flaky_test/);
    assert.match(s.out, /--apply/);
    assert.equal(fs.existsSync(path.join(cwd, 'flakeproof.quarantine.json')), false, 'no write without --apply');
    const a = fp(cwd, ['quarantine', 'suggest', '--apply']);
    assert.match(a.out, /Quarantined 1 test in /);
    const q = JSON.parse(fs.readFileSync(path.join(cwd, 'flakeproof.quarantine.json'), 'utf8'));
    assert.equal(q.tests[0].id, FLAKY);
    assert.match(fp(cwd, ['quarantine', 'suggest']).out, /No flaky tests/);
    assert.equal(fp(work(), ['quarantine', 'suggest']).code, 3);
  });

  it('guard: exit codes 0 (pass), 0 (only quarantined), 1 (real failure), command exit code when no report', () => {
    const cwd = work();
    const run = (env, ...extra) => fp(cwd, ['guard', '--junit', 'out/junit.xml', ...extra, '--', NODE, fake, 'out/junit.xml'], env);
    assert.equal(run({}).code, 0);
    assert.equal(run({ FLAKY_FAIL: '1' }).code, 1, 'not quarantined yet');
    fp(cwd, ['quarantine', 'add', FLAKY]);
    const ok = run({ FLAKY_FAIL: '1' });
    assert.equal(ok.code, 0);
    assert.match(ok.out, /ignored quarantined failure/);
    assert.equal(run({ FLAKY_FAIL: '1', REAL_FAIL: '1' }).code, 1);
    const none = fp(cwd, ['guard', '--junit', 'missing/*.xml', '--', NODE, '-e', 'process.exit(5)']);
    assert.equal(none.code, 5);
    assert.match(none.err, /failing safe/);
    const before = fs.readFileSync(path.join(cwd, '.flakeproof', 'history.ndjson'), 'utf8').trim().split('\n').length;
    run({ FLAKY_FAIL: '1', EXTRA_FAIL: 'another' }, '--no-record');
    assert.equal(fs.readFileSync(path.join(cwd, '.flakeproof', 'history.ndjson'), 'utf8').trim().split('\n').length, before);
  });

  it('guard: expired quarantine entries stop protecting', () => {
    const cwd = work();
    fp(cwd, ['quarantine', 'add', FLAKY, '--days', '5'], { FLAKEPROOF_NOW: '2026-12-01T00:00:00Z' });
    const r = fp(cwd, ['guard', '--junit', 'out/junit.xml', '--', NODE, fake, 'out/junit.xml'], { FLAKY_FAIL: '1', FLAKEPROOF_NOW: '2027-01-01T00:00:00Z' });
    assert.equal(r.code, 1);
    assert.match(r.out, /expired on 2026-12-06/);
  });

  it('init: writes the config once, never overwrites, prints a .gitignore hint', () => {
    const cwd = work();
    const a = fp(cwd, ['init']);
    assert.equal(a.code, 0);
    assert.match(a.out, /Wrote flakeproof\.config\.json/);
    assert.match(a.out, /\.gitignore/);
    const cfg = JSON.parse(fs.readFileSync(path.join(cwd, 'flakeproof.config.json'), 'utf8'));
    assert.equal(cfg.history, '.flakeproof/history.ndjson');
    fs.writeFileSync(path.join(cwd, 'flakeproof.config.json'), '{"minRuns":7}');
    assert.match(fp(cwd, ['init']).out, /already exists/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(cwd, 'flakeproof.config.json'), 'utf8')).minRuns, 7);
    assert.equal(fp(cwd, ['report']).code, 3, 'a valid config is picked up');
  });

  it('config: history path, junit patterns and quarantine path are honoured', () => {
    const cwd = work();
    fs.writeFileSync(path.join(cwd, 'flakeproof.config.json'), JSON.stringify({ history: 'data/h.ndjson', quarantine: 'q/list.json', junit: ['out/*.xml'] }));
    const r = fp(cwd, ['guard', '--', NODE, fake, 'out/junit.xml'], { FLAKY_FAIL: '1' });
    assert.equal(r.code, 1);
    assert.equal(fs.existsSync(path.join(cwd, 'data', 'h.ndjson')), true);
    fp(cwd, ['quarantine', 'add', FLAKY]);
    assert.equal(fs.existsSync(path.join(cwd, 'q', 'list.json')), true);
    assert.equal(fp(cwd, ['guard', '--', NODE, fake, 'out/junit.xml'], { FLAKY_FAIL: '1' }).code, 0);
  });

  it('GitHub Actions: report emits warnings and a step summary; guard emits annotations', () => {
    const cwd = hunted();
    const summary = path.join(cwd, 'summary.md');
    const r = fp(cwd, ['report'], { GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summary });
    assert.equal(r.code, 0);
    assert.match(r.out, /^::warning title=flakeproof%3A flaky test::Flaky test \(score \d+/m);
    assert.match(fs.readFileSync(summary, 'utf8'), /flakeproof report/);
    const g = fp(cwd, ['guard', '--junit', 'out/junit.xml', '--', NODE, fake, 'out/junit.xml'], { GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summary, REAL_FAIL: '1' });
    assert.equal(g.code, 1);
    assert.match(g.out, /^::error title=flakeproof%3A test failed::suite\.fake::real_test/m);
    assert.match(fs.readFileSync(summary, 'utf8'), /flakeproof guard/);
    const plain = fp(cwd, ['report']);
    assert.doesNotMatch(plain.out, /^::/m);
  });

  it('bin is executable with a node shebang; public API re-exports load', async () => {
    const first = fs.readFileSync(BIN, 'utf8').split('\n')[0];
    assert.equal(first, '#!/usr/bin/env node');
    if (process.platform !== 'win32') assert.ok(fs.statSync(BIN).mode & 0o111, 'executable bit');
    const api = await import('../src/index.js');
    for (const k of ['parseJUnit', 'analyze', 'loadHistory', 'buildRun', 'hunt', 'guard', 'renderHtml', 'isQuarantined', 'annotation']) {
      assert.equal(typeof api[k], 'function', k);
    }
  });
});
