import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadHistory, appendRun, buildRun, detectGit } from '../src/store.js';
import { mkTmp, rmTmp } from './helpers/fake-suite.js';

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'junit');
const NOW = '2026-12-17T10:00:00.000Z';

function xml(name, outcome) {
  const body = outcome === 'fail' ? '<failure message="bad">trace</failure>' : '';
  return `<testsuite name="s"><testcase classname="c" name="${name}">${body}</testcase></testsuite>`;
}

describe('OZ-002 store', () => {
  let dir;
  const quiet = { onWarn: () => {} };
  before(() => { dir = mkTmp('fp-store-'); });
  after(() => rmTmp(dir));
  const w = (rel, text) => { const p = path.join(dir, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return rel; };
  const noGit = { PATH: '' };

  it('buildRun: SPEC shape from a real fixture', () => {
    fs.copyFileSync(path.join(FIX, 'surefire-flaky.xml'), path.join(dir, 'sf.xml'));
    const run = buildRun({ files: ['sf.xml'], cwd: dir, commit: 'abc', branch: 'main', label: 'ci', now: NOW, env: noGit, ...quiet });
    assert.equal(run.v, 1);
    assert.match(run.runId, /^[0-9a-f]{16}$/);
    assert.equal(run.at, NOW);
    assert.equal(run.commit, 'abc');
    assert.equal(run.branch, 'main');
    assert.equal(run.label, 'ci');
    assert.deepEqual(run.sources, ['sf.xml']);
    assert.ok(run.cases.length >= 3);
    for (const c of run.cases) {
      assert.deepEqual(Object.keys(c).sort(), ['attemptMessages', 'attempts', 'details', 'durationMs', 'file', 'id', 'message', 'status']);
      assert.equal(typeof c.attempts, 'number');
      assert.ok(Array.isArray(c.attemptMessages));
    }
    const retried = run.cases.find((c) => c.attempts > 0);
    assert.ok(retried, 'surefire flakyFailure becomes attempts');
    assert.equal(retried.attemptMessages.length > 0, true);
  });

  it('buildRun: sources are relative with forward slashes', () => {
    w('rep/sub/a.xml', xml('t1', 'pass'));
    const run = buildRun({ files: ['rep/sub/a.xml'], cwd: dir, env: noGit, ...quiet });
    assert.deepEqual(run.sources, ['rep/sub/a.xml']);
    assert.equal(run.commit, null);
    assert.equal(run.branch, null);
    assert.equal(run.label, null);
  });

  it('runId: content hash, independent of file order / names / time; changes with content; salt separates', () => {
    w('h/a.xml', xml('a', 'pass')); w('h/b.xml', xml('b', 'fail')); w('h2/x.xml', xml('a', 'pass')); w('h2/y.xml', xml('b', 'fail'));
    const r1 = buildRun({ files: ['h/a.xml', 'h/b.xml'], cwd: dir, now: 1, env: noGit, ...quiet });
    const r2 = buildRun({ files: ['h/b.xml', 'h/a.xml'], cwd: dir, now: 999999, env: noGit, ...quiet });
    const r3 = buildRun({ files: ['h2/x.xml', 'h2/y.xml'], cwd: dir, env: noGit, ...quiet });
    assert.equal(r1.runId, r2.runId);
    assert.equal(r1.runId, r3.runId);
    w('h/b.xml', xml('b', 'pass'));
    assert.notEqual(buildRun({ files: ['h/a.xml', 'h/b.xml'], cwd: dir, env: noGit, ...quiet }).runId, r1.runId);
    const s1 = buildRun({ files: ['h2/x.xml'], cwd: dir, salt: 's1', env: noGit, ...quiet });
    const s2 = buildRun({ files: ['h2/x.xml'], cwd: dir, salt: 's2', env: noGit, ...quiet });
    assert.notEqual(s1.runId, s2.runId);
  });

  it('buildRun: same id in several files is NOT a retry (worst status wins, no attempts) and is reported', () => {
    w('m/1.xml', xml('dup', 'fail')); w('m/2.xml', xml('dup', 'pass'));
    const dups = [];
    const run = buildRun({ files: ['m/1.xml', 'm/2.xml'], cwd: dir, env: noGit, ...quiet, onDuplicates: (n, s) => dups.push([n, s]) });
    assert.equal(run.cases.length, 1);
    assert.equal(run.cases[0].status, 'failed');
    assert.equal(run.cases[0].attempts, 0);
    assert.deepEqual(dups, [[1, 'c::dup']]);
  });

  it('buildRun: the same id repeated inside ONE file is still a retry (pytest-rerunfailures)', () => {
    w('m2/1.xml', `<testsuite name="s"><testcase classname="c" name="dup"><failure message="bad"/></testcase><testcase classname="c" name="dup"/></testsuite>`);
    const run = buildRun({ files: ['m2/1.xml'], cwd: dir, env: noGit, ...quiet });
    assert.equal(run.cases[0].status, 'passed');
    assert.equal(run.cases[0].attempts, 1);
  });

  it('buildRun: invalid report is skipped with a warning; strict mode throws', () => {
    w('bad/ok.xml', xml('ok', 'pass')); w('bad/broken.xml', '<testsuite><testcase');
    const warnings = [];
    const run = buildRun({ files: ['bad/ok.xml', 'bad/broken.xml'], cwd: dir, env: noGit, onWarn: (m) => warnings.push(m) });
    assert.equal(run.cases.length, 1);
    assert.deepEqual(run.sources, ['bad/ok.xml']);
    assert.ok(warnings.some((m) => /broken\.xml/.test(m) && /Invalid JUnit XML/.test(m)));
    assert.throws(() => buildRun({ files: ['bad/broken.xml'], cwd: dir, env: noGit, strict: true, ...quiet }), /Invalid JUnit XML/);
  });

  it('appendRun: creates the directory, is idempotent by runId', () => {
    w('ap/a.xml', xml('a', 'pass'));
    const hist = path.join(dir, 'deep', 'er', 'history.ndjson');
    const run = buildRun({ files: ['ap/a.xml'], cwd: dir, env: noGit, ...quiet });
    assert.deepEqual(appendRun(hist, run), { appended: true });
    assert.deepEqual(appendRun(hist, run), { appended: false });
    const lines = fs.readFileSync(hist, 'utf8').trim().split('\n');
    assert.equal(lines.length, 1);
    assert.deepEqual(JSON.parse(lines[0]), run);
    assert.deepEqual(loadHistory(hist, quiet), [run]);
  });

  it('loadHistory: missing file -> []; corrupt lines are skipped with warnings, never thrown', () => {
    assert.deepEqual(loadHistory(path.join(dir, 'none.ndjson'), quiet), []);
    w('ap/b.xml', xml('b', 'pass'));
    const good = buildRun({ files: ['ap/b.xml'], cwd: dir, env: noGit, ...quiet });
    const f = path.join(dir, 'mixed.ndjson');
    fs.writeFileSync(f, ['{"truncated":', JSON.stringify(good), 'not json', '{"v":1}', '', '[1,2]'].join('\n') + '\n');
    const warnings = [];
    const runs = loadHistory(f, { onWarn: (m) => warnings.push(m) });
    assert.deepEqual(runs, [good]);
    assert.equal(warnings.length, 4);
    assert.ok(warnings[0].includes('line 1'));
  });

  it('appendRun: a truncated last line (no trailing newline) does not swallow the next record', () => {
    w('ap/c.xml', xml('c', 'pass'));
    const run = buildRun({ files: ['ap/c.xml'], cwd: dir, env: noGit, ...quiet });
    const f = path.join(dir, 'trunc.ndjson');
    fs.writeFileSync(f, '{"v":1,"runId":"x"');
    appendRun(f, run);
    const warnings = [];
    assert.deepEqual(loadHistory(f, { onWarn: (m) => warnings.push(m) }), [run]);
    assert.equal(warnings.length, 1);
  });

  it('appendRun: rejects a non-run', () => {
    assert.throws(() => appendRun(path.join(dir, 'x.ndjson'), { nope: 1 }), /runId/);
  });

  it('detectGit: explicit > CI env > git; GitHub and GitLab variables', () => {
    assert.deepEqual(detectGit({ commit: 'c1', branch: 'b1', env: { GITHUB_SHA: 'g', GITHUB_REF_NAME: 'gb' }, cwd: dir }), { commit: 'c1', branch: 'b1' });
    assert.deepEqual(detectGit({ env: { GITHUB_SHA: 'g', GITHUB_REF_NAME: 'gb' }, cwd: dir }), { commit: 'g', branch: 'gb' });
    assert.deepEqual(detectGit({ env: { CI_COMMIT_SHA: 'l', CI_COMMIT_REF_NAME: 'lb' }, cwd: dir }), { commit: 'l', branch: 'lb' });
  });

  it('detectGit: reads a real git repository', () => {
    const repo = mkTmp('fp-git-');
    try {
      const g = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'pipe', encoding: 'utf8' }).trim();
      g('init', '-q', '-b', 'feature-x');
      fs.writeFileSync(path.join(repo, 'f.txt'), 'x');
      g('add', '.');
      g('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'init');
      const r = detectGit({ env: {}, cwd: repo });
      assert.equal(r.commit, g('rev-parse', 'HEAD'));
      assert.equal(r.branch, 'feature-x');
    } finally { rmTmp(repo); }
  });

  it('detectGit: outside a repo or without git -> nulls, never throws', () => {
    assert.deepEqual(detectGit({ env: {}, cwd: dir }), { commit: null, branch: null });
    const saved = process.env.PATH;
    process.env.PATH = path.join(dir, 'no-such-bin');
    try {
      assert.deepEqual(detectGit({ env: {}, cwd: process.cwd() }), { commit: null, branch: null });
    } finally { process.env.PATH = saved; }
  });
});
