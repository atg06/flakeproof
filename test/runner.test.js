import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { hunt, guard, quoteCommand, runCommand, collectReports } from '../src/runner.js';
import { loadHistory } from '../src/store.js';
import { analyze } from '../src/analyze/score.js';
import { saveQuarantine } from '../src/quarantine.js';
import { mkTmp, rmTmp, writeFake, fakeCmd, cleanEnv } from './helpers/fake-suite.js';

const NOW = new Date('2026-12-17T10:00:00Z');

describe('OZ-003 hunt', () => {
  let dir, fake;
  before(() => { dir = mkTmp('fp-hunt-'); fake = writeFake(dir); });
  after(() => rmTmp(dir));
  const sub = (name) => { const d = path.join(dir, name); fs.mkdirSync(d, { recursive: true }); return d; };
  const base = (cwd, extra = {}) => {
    const warns = []; const lines = [];
    return {
      warns, lines,
      opts: { runs: 6, cwd, history: path.join(cwd, '.flakeproof', 'history.ndjson'), junit: ['out/junit-{run}.xml'],
        timeoutSec: 30, env: cleanEnv(), log: (l) => lines.push(l), onWarn: (m) => warns.push(m), ...extra },
    };
  };

  it('quoteCommand: single token is a raw shell command; others are quoted when needed', () => {
    assert.equal(quoteCommand(['npm test && echo ok']), 'npm test && echo ok');
    assert.equal(quoteCommand(['pytest', '-q', '--junitxml=reports/junit-{run}.xml'], false), 'pytest -q --junitxml=reports/junit-{run}.xml');
    assert.equal(quoteCommand(['echo', 'a b', "it's"], false), `echo 'a b' 'it'\\''s'`);
    assert.equal(quoteCommand(['echo', 'a b'], true), 'echo "a b"');
  });

  it('runs N times, replaces {run}, sets FLAKEPROOF_RUN, records one run per execution', async () => {
    const cwd = sub('basic');
    const { opts, lines, warns } = base(cwd, { command: fakeCmd(fake, 'out/junit-{run}.xml'), env: cleanEnv({ FAIL_RUNS: '2,5' }) });
    const r = await hunt(opts);
    assert.equal(r.runs.length, 6);
    assert.equal(r.withReports, 6);
    assert.equal(r.aborted, false);
    assert.deepEqual(r.results.map((x) => x.failed), [0, 1, 0, 0, 1, 0]);
    assert.deepEqual(r.results.map((x) => x.code), [0, 1, 0, 0, 1, 0]);
    assert.equal(lines.length, 6);
    assert.match(lines[1], /^\[2\/6\] exit 1, 2 tests, 1 failed/);
    assert.deepEqual(warns, []);
    const hist = loadHistory(opts.history, { onWarn: () => {} });
    assert.deepEqual(hist.map((h) => h.label), ['hunt#1', 'hunt#2', 'hunt#3', 'hunt#4', 'hunt#5', 'hunt#6']);
    assert.deepEqual(hist.map((h) => h.sources[0]), [1, 2, 3, 4, 5, 6].map((i) => `out/junit-${i}.xml`));
    const stats = analyze(hist, { minRuns: 3 });
    const flaky = stats.tests.find((t) => t.id === 'suite.fake::flaky_test');
    assert.equal(flaky.status, 'flaky');
    assert.equal(flaky.failed, 2);
    assert.equal(stats.tests.find((t) => t.id === 'suite.fake::ok_test').status, 'stable');
  });

  it('hunt runs share one commit id (real or synthetic) so pass+fail counts as same-code flakiness', async () => {
    const cwd = sub('commit');
    const { opts } = base(cwd, { runs: 3, command: fakeCmd(fake, 'out/junit-{run}.xml'), env: cleanEnv({ FAIL_RUNS: '1' }), commit: null });
    await hunt(opts);
    const hist = loadHistory(opts.history, { onWarn: () => {} });
    assert.equal(new Set(hist.map((h) => h.commit)).size, 1);
    assert.ok(hist[0].commit);
    const st = analyze(hist, { minRuns: 3 }).tests.find((t) => t.id.endsWith('flaky_test'));
    assert.equal(st.status, 'flaky');
  });

  it('identical reports from separate executions are still separate runs', async () => {
    const cwd = sub('identical');
    const { opts } = base(cwd, { runs: 3, junit: ['out/junit.xml'], command: fakeCmd(fake, 'out/junit.xml'), env: cleanEnv({ FLAKY_FAIL: '0' }) });
    const r = await hunt(opts);
    assert.equal(r.runs.length, 3);
    assert.equal(new Set(r.runs.map((x) => x.runId)).size, 3);
  });

  it('a stale report from an earlier run is not taken again', async () => {
    const cwd = sub('stale');
    const { opts, warns } = base(cwd, { runs: 3, junit: ['out/junit.xml'], command: fakeCmd(fake, 'out/junit.xml'), env: cleanEnv({ ONLY_RUN: '1', NOREPORT_EXIT: '0' }) });
    const r = await hunt(opts);
    assert.deepEqual(r.results.map((x) => x.tests > 0), [true, false, false]);
    assert.equal(r.withReports, 1);
    assert.equal(r.runs.length, 1);
    assert.equal(warns.filter((m) => /no JUnit report/.test(m)).length, 2);
  });

  it('files older than the run start are ignored (mtime filter)', async () => {
    const cwd = sub('old');
    fs.mkdirSync(path.join(cwd, 'out'));
    const f = path.join(cwd, 'out', 'junit.xml');
    fs.writeFileSync(f, '<testsuite name="x"><testcase name="t"/></testsuite>');
    const old = new Date(Date.now() - 60000);
    fs.utimesSync(f, old, old);
    const { opts } = base(cwd, { runs: 1, junit: ['out/junit.xml'], command: fakeCmd(fake, 'other/none.xml'), env: cleanEnv({ NOREPORT: '1' }) });
    const r = await hunt(opts);
    assert.equal(r.withReports, 0);
    assert.equal(collectReports({ patterns: ['out/junit.xml'], cwd, startMs: Date.now(), seen: new Set() }).length, 0);
  });

  it('no run produces reports -> withReports 0 and warnings (CLI maps this to exit 3)', async () => {
    const cwd = sub('none');
    const { opts, warns } = base(cwd, { runs: 2, command: fakeCmd(fake, 'out/junit-{run}.xml'), env: cleanEnv({ NOREPORT: '1' }) });
    const r = await hunt(opts);
    assert.equal(r.withReports, 0);
    assert.equal(r.runs.length, 0);
    assert.equal(fs.existsSync(opts.history), false);
    assert.ok(warns.length >= 2);
  });

  it('timeout kills the whole process tree, stops the hunt unless keepGoing', { timeout: 30000 }, async () => {
    const cwd = sub('timeout');
    const marker = path.join(cwd, 'marker.txt');
    const { opts, warns } = base(cwd, { runs: 3, timeoutSec: 1, command: fakeCmd(fake, 'out/junit-{run}.xml'), env: cleanEnv({ HANG: '1', MARKER: marker }) });
    const t0 = Date.now();
    const r = await hunt(opts);
    assert.ok(Date.now() - t0 < 8000, 'returned promptly after the kill');
    assert.equal(r.results.length, 1);
    assert.equal(r.results[0].timedOut, true);
    assert.equal(r.aborted, true);
    assert.ok(warns.some((m) => /timed out/.test(m) && /--keep-going/.test(m)));
    await new Promise((res) => setTimeout(res, 3500));
    assert.equal(fs.existsSync(marker), false, 'grandchild process was killed too');
  });

  it('keepGoing continues after a timeout', { timeout: 30000 }, async () => {
    const cwd = sub('keepgoing');
    const { opts } = base(cwd, { runs: 2, timeoutSec: 1, keepGoing: true, command: fakeCmd(fake, 'out/junit-{run}.xml'), env: cleanEnv({ HANG: '1', MARKER: path.join(cwd, 'm.txt') }) });
    const r = await hunt(opts);
    assert.equal(r.results.length, 2);
    assert.equal(r.aborted, false);
  });

  it('a command that cannot be found (exit 127) stops the hunt', async () => {
    const cwd = sub('notfound');
    const { opts, warns } = base(cwd, { runs: 4, command: 'flakeproof-no-such-command-xyz' });
    const r = await hunt(opts);
    assert.equal(r.results.length, 1);
    assert.equal(r.aborted, true);
    assert.ok(warns.some((m) => /could not execute/.test(m)));
  });

  it('runCommand: reports exit code and keeps a tail of the output', async () => {
    const r = await runCommand(`"${process.execPath}" -e "console.log('hello'); process.exit(3)"`, { mode: 'quiet', env: cleanEnv() });
    assert.equal(r.code, 3);
    assert.match(r.tail, /hello/);
    assert.equal(r.timedOut, false);
  });
});

describe('OZ-008 guard', () => {
  let dir, fake;
  before(() => { dir = mkTmp('fp-guard-'); fake = writeFake(dir); });
  after(() => rmTmp(dir));
  let n = 0;
  function setup(entries) {
    const cwd = path.join(dir, `g${n++}`);
    fs.mkdirSync(cwd, { recursive: true });
    const q = path.join(cwd, 'flakeproof.quarantine.json');
    if (entries) saveQuarantine(q, { version: 1, tests: entries });
    const out = []; const err = [];
    return {
      cwd, out, err, q,
      history: path.join(cwd, '.flakeproof', 'history.ndjson'),
      run: (env = {}, extra = {}) => guard({
        command: fakeCmd(fake, 'out/junit.xml'), junit: ['out/*.xml'], cwd, history: path.join(cwd, '.flakeproof', 'history.ndjson'),
        quarantine: q, now: NOW, env: cleanEnv(env), io: { out: (s) => out.push(s), err: (s) => err.push(s) }, ...extra,
      }),
    };
  }
  const entry = (id, extra = {}) => ({ id, reason: 'known flake', added: '2026-12-01', expires: '2027-01-30', owner: null, issue: null, ...extra });
  const FLAKY = 'suite.fake::flaky_test';

  it('command passes -> exit 0 and the run is recorded', async () => {
    const s = setup();
    const r = await s.run();
    assert.equal(r.exitCode, 0);
    assert.equal(loadHistory(s.history, { onWarn: () => {} }).length, 1);
    assert.equal(loadHistory(s.history, { onWarn: () => {} })[0].label, 'guard');
  });

  it('only quarantined tests failed -> exit 0 and they are listed as ignored', async () => {
    const s = setup([entry(FLAKY)]);
    const r = await s.run({ FLAKY_FAIL: '1' });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.ignored, [FLAKY]);
    assert.match(s.out.join(''), /ignored quarantined failure: suite\.fake::flaky_test - known flake/);
  });

  it('a non-quarantined failure -> exit 1, even when a quarantined test failed too', async () => {
    const s = setup([entry(FLAKY)]);
    const r = await s.run({ FLAKY_FAIL: '1', REAL_FAIL: '1' });
    assert.equal(r.exitCode, 1);
    assert.deepEqual(r.failures, ['suite.fake::real_test']);
    assert.deepEqual(r.ignored, [FLAKY]);
    assert.match(s.out.join(''), /FAILED suite\.fake::real_test: boom in real_test/);
  });

  it('expired quarantine does not protect, and says so', async () => {
    const s = setup([entry(FLAKY, { expires: '2026-12-01' })]);
    const r = await s.run({ FLAKY_FAIL: '1' });
    assert.equal(r.exitCode, 1);
    assert.match(s.out.join(''), /quarantine for suite\.fake::flaky_test expired on 2026-12-01/);
  });

  it('wildcard quarantine entries protect a family of tests', async () => {
    const s = setup([entry('suite.fake::*')]);
    const r = await s.run({ FLAKY_FAIL: '1', REAL_FAIL: '1' });
    assert.equal(r.exitCode, 0);
    assert.equal(r.ignored.length, 2);
  });

  it('no quarantine file at all -> any failure fails', async () => {
    const s = setup();
    assert.equal((await s.run({ FLAKY_FAIL: '1' })).exitCode, 1);
  });

  it('fail safe: no reports found -> the command exit code is returned (and a warning printed)', async () => {
    const s = setup([entry(FLAKY)]);
    const r = await s.run({ NOREPORT: '1', NOREPORT_EXIT: '4' });
    assert.equal(r.exitCode, 4);
    assert.match(s.err.join(''), /no JUnit reports found/);
    const ok = await setup().run({ NOREPORT: '1', NOREPORT_EXIT: '0' });
    assert.equal(ok.exitCode, 0);
  });

  it('fail safe: unreadable report -> the command exit code is returned', async () => {
    const s = setup([entry(FLAKY)]);
    const r = await s.run({ GARBAGE: '1', EXIT_OVERRIDE: '1' });
    assert.equal(r.exitCode, 1);
    assert.match(s.err.join(''), /Invalid JUnit XML/);
  });

  it('fail safe: command failed but the reports show no failed test (e.g. crash after reporting)', async () => {
    const s = setup([entry(FLAKY)]);
    const r = await s.run({ EXIT_OVERRIDE: '7' });
    assert.equal(r.exitCode, 7);
    assert.match(s.err.join(''), /no failed tests/);
  });

  it('fail safe: invalid quarantine file protects nothing', async () => {
    const s = setup();
    fs.writeFileSync(s.q, '{ nope');
    const r = await s.run({ FLAKY_FAIL: '1' });
    assert.equal(r.exitCode, 1);
    assert.match(s.err.join(''), /Invalid quarantine file/);
  });

  it('record: false leaves the history untouched', async () => {
    const s = setup();
    await s.run({}, { record: false });
    assert.equal(fs.existsSync(s.history), false);
  });

  it('GitHub Actions: annotations and a step summary', async () => {
    const s = setup([entry(FLAKY)]);
    const summary = path.join(s.cwd, 'summary.md');
    const r = await s.run({ GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summary, FLAKY_FAIL: '1', REAL_FAIL: '1' });
    assert.equal(r.exitCode, 1);
    const out = s.out.join('');
    assert.match(out, /^::warning title=flakeproof%3A quarantined::Quarantined flaky test failed: suite\.fake::flaky_test/m);
    assert.match(out, /^::error title=flakeproof%3A test failed::suite\.fake::real_test: boom in real_test/m);
    const md = fs.readFileSync(summary, 'utf8');
    assert.match(md, /## flakeproof guard/);
    assert.match(md, /Blocking failures/);
    assert.match(md, /suite\.fake::real_test/);
  });

  it('outside GitHub Actions no annotations are printed', async () => {
    const s = setup([entry(FLAKY)]);
    await s.run({ FLAKY_FAIL: '1' });
    assert.doesNotMatch(s.out.join(''), /^::/m);
  });

  it('timeout kills the command and exits 124', { timeout: 30000 }, async () => {
    const s = setup();
    const r = await s.run({ HANG: '1', MARKER: path.join(s.cwd, 'm.txt') }, { timeoutSec: 1 });
    assert.equal(r.exitCode, 124);
  });
});
