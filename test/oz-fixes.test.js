// Tests for the fixes that followed the independent QA round (ids, guard trust, ingest --each, html top, hints, plurals).
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseJUnit, makeId } from '../src/parsers/junit.js';
import { detectHint } from '../src/analyze/cluster.js';
import { render as renderHtml } from '../src/report/html.js';
import { render as renderTerminal } from '../src/report/terminal.js';
import { render as renderMarkdown } from '../src/report/markdown.js';
import { mkTmp, rmTmp, cleanEnv } from './helpers/fake-suite.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'flakeproof.js');
const NODE = process.execPath;

const mk = (id, status = 'stable', extra = {}) => ({ id, file: null, runs: 10, passed: 10, failed: 0, skipped: 0, retriedPass: 0, flips: 0,
  sameCommitMixed: false, failRate: 0, failRateCI: [0, 0.2], durationMs: { mean: 1, p95: 1, cv: 0 }, status, flakeScore: 0,
  lastSeen: '2026-12-01T00:00:00Z', lastStatus: 'passed', timeline: [], signatures: [], ...extra });
const sum = (tests, extra = {}) => ({ runs: 10, tests: tests.length, flaky: 0, broken: 0, stable: tests.length, skipped: 0, insufficient: 0, commits: 1, from: null, to: null, ...extra });

describe('OZ-001 id rule', () => {
  it('real node:test junit shape: nested describes become "A > B::name", top-level test is just its name', () => {
    const xml = `<testsuites><testsuite name="A"><testcase name="works" classname="test"/><testsuite name="inner"><testcase name="deep" classname="test"/></testsuite></testsuite>`
      + `<testsuite name="B"><testcase name="works" classname="test"/></testsuite><testcase name="top" classname="test"/></testsuites>`;
    assert.deepEqual(parseJUnit(xml).cases.map((c) => c.id), ['A::works', 'A > inner::deep', 'B::works', 'top']);
  });
  it('makeId: meaningful classname wins, generic/empty falls back to suite path, classname == name collapses', () => {
    assert.equal(makeId('pkg.Cls', 'm', ['s']), 'pkg.Cls::m');
    assert.equal(makeId('test', 'm', ['s', 't']), 's > t::m');
    assert.equal(makeId('', 'm', ['s']), 's::m');
    assert.equal(makeId('x', 'x', ['s']), 'x');
    assert.equal(makeId('', 'm', []), 'm');
  });
  it('a failure="..." attribute without a child element still marks the test failed', () => {
    const { cases } = parseJUnit('<testsuite name="s"><testcase name="a" classname="c" failure="nope"/></testsuite>');
    assert.equal(cases[0].status, 'failed');
    assert.equal(cases[0].message, 'nope');
  });
});

describe('OZ-005 hints: no false positives', () => {
  it('only real timeouts are timeouts', () => {
    for (const m of ['Timeout of 2000ms exceeded', 'ETIMEDOUT 10.0.0.1:443', 'test timed out after 5000ms', 'ReadTimeoutException', 'gRPC deadline exceeded', 'time limit exceeded'])
      assert.equal(detectHint(m), 'timeout', m);
    for (const m of ['RangeError: Maximum call stack size exceeded', 'setTimeout is not a function', 'runtime out of memory', 'memory limit exceeded', 'expected 502 items, got 5'])
      assert.notEqual(detectHint(m), 'timeout', m);
  });
  it('other rules keep their word boundaries', () => {
    assert.equal(detectHint('invalid date format'), null);
    assert.equal(detectHint('Date mismatch'), 'time-dependent');
    assert.equal(detectHint('expected 502 items'), null);
    assert.equal(detectHint('HTTP 502 Bad Gateway'), 'external-service');
    assert.equal(detectHint('feature not yet implemented'), null);
    assert.equal(detectHint('seeded fixtures differ'), 'randomness');
  });
});

describe('OZ-006 reports', () => {
  it('html: flaky/broken rows are never cut, cards and counter agree, the omission is announced', () => {
    const tests = [mk('f1', 'flaky', { flakeScore: 60, failed: 3 }), mk('b1', 'broken', { flakeScore: 40 }), mk('f2', 'flaky', { flakeScore: 50 }), ...Array.from({ length: 12 }, (_, i) => mk(`s${i}`))];
    const html = renderHtml({ tests, summary: sum(tests, { flaky: 2, broken: 1, stable: 12 }) }, { top: 1, now: '2026-12-17' });
    const ids = (html.match(/data-id="[^"]+"/g) || []);
    assert.ok(['f1', 'b1', 'f2'].every((i) => ids.includes(`data-id="${i}"`)), 'flaky and broken kept');
    assert.equal(ids.length, 3);
    assert.match(html, /showing 3 of 15 tests - use --top to show all/);
    assert.match(html, /data-total="15"/);
  });
  it('html: default top is large and no omission note appears when everything fits', () => {
    const tests = Array.from({ length: 60 }, (_, i) => mk(`s${i}`));
    const html = renderHtml({ tests, summary: sum(tests) }, { now: '2026-12-17' });
    assert.equal((html.match(/<tr class="row"/g) || []).length, 60);
    assert.doesNotMatch(html, /id="omitted"/);
  });
  it('singular forms: 1 commit, 1 run, 1 test', () => {
    const tests = [mk('a')];
    const s = sum(tests, { runs: 1, commits: 1 });
    assert.match(renderHtml({ tests, summary: s }, { now: '2026-12-17' }), /1 run, 1 commit\./);
    const term = renderTerminal({ tests, summary: s }, { color: false });
    assert.match(term, /1 test in 1 run:/);
    assert.doesNotMatch(term, /1 runs|1 tests/);
    const flaky = [mk('a', 'flaky', { signatures: [{ count: 1, hint: null, sample: 'x', normalized: 'x', fingerprint: 'f' }] })];
    assert.match(renderMarkdown({ tests: flaky, summary: s }, { now: '2026-12-17' }), /1 failure signature</);
  });
});

describe('CLI, guard and ingest', () => {
  let dir, n = 0;
  before(() => { dir = mkTmp('fp-oz-'); });
  after(() => rmTmp(dir));
  const work = () => { const d = path.join(dir, `w${n++}`); fs.mkdirSync(d); return d; };
  const fp = (cwd, args, env = {}) => {
    const r = spawnSync(NODE, [BIN, ...args], { cwd, env: cleanEnv(env), encoding: 'utf8', timeout: 60000 });
    return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
  };
  const report = (fail) => `<testsuites><testsuite name="s"><testcase classname="a" name="ok"/><testcase classname="a" name="flaky">${fail ? '<failure message="boom"/>' : ''}</testcase></testsuite></testsuites>`;
  const gen = (d, xml, code) => fs.writeFileSync(path.join(d, 'gen.cjs'), `require('fs').writeFileSync('j.xml', ${JSON.stringify(xml)}); process.exit(${code})`);

  it('OZ-008 guard: exit 0 + failures in the report -> exit 1 with an explanation', () => {
    const d = work(); gen(d, report(true), 0);
    const r = fp(d, ['guard', '--junit', 'j.xml', '--no-record', '--', NODE, 'gen.cjs']);
    assert.equal(r.code, 1);
    assert.match(r.err, /command exited 0 but report contains failures/);
    assert.match(r.out, /FAILED a::flaky/);
  });
  it('OZ-008 guard: exit 0 + only quarantined failures -> still exit 0', () => {
    const d = work(); gen(d, report(true), 0);
    fs.writeFileSync(path.join(d, 'flakeproof.quarantine.json'), JSON.stringify({ version: 1, tests: [{ id: 'a::flaky', reason: 'r', added: '2026-01-01', expires: null, owner: null, issue: null }] }));
    assert.equal(fp(d, ['guard', '--junit', 'j.xml', '--no-record', '--', NODE, 'gen.cjs']).code, 0);
  });
  it('OZ-008 guard: 0 tests warns and keeps the command exit code (0 -> 0, 7 -> 7)', () => {
    for (const code of [0, 7]) {
      const d = work(); gen(d, '<testsuites></testsuites>', code);
      const r = fp(d, ['guard', '--junit', 'j.xml', '--', NODE, 'gen.cjs']);
      assert.equal(r.code, code);
      assert.match(r.err, /no tests found in reports - check your --junit path/);
      assert.equal(fs.existsSync(path.join(d, '.flakeproof')), false, 'empty run is not recorded');
    }
  });
  it('OZ-009 --runs / --timeout: negative, zero and non-numbers are usage errors (exit 2)', () => {
    for (const v of ['-3', '0', 'abc', '1.5', '-0']) {
      const r = fp(work(), ['hunt', '--runs', v, '--', 'true']);
      assert.equal(r.code, 2, v);
      assert.match(r.err, /--runs must be an integer/, v);
    }
    assert.equal(fp(work(), ['guard', '--timeout', '-5', '--', 'true']).code, 2);
  });
  it('OZ-002 OZ-009 ingest: same ids in several files warn and suggest --each; --each makes one run per file and finds the flaky test', () => {
    const d = work();
    fs.mkdirSync(path.join(d, 'reports'));
    [false, true, false, true, false].forEach((f, i) => fs.writeFileSync(path.join(d, 'reports', `junit-${i + 1}.xml`), report(f)));
    const plain = fp(d, ['ingest', 'reports/*.xml', '--commit', 'c1']);
    assert.equal(plain.code, 0);
    assert.match(plain.err, /more than one report file/);
    assert.match(plain.err, /ingest --each/);
    let rep = JSON.parse(fp(d, ['report', '--format', 'json']).out);
    assert.equal(rep.summary.runs, 1);
    assert.equal(rep.summary.flaky, 0, 'merged files must not fabricate a flaky test');

    const d2 = work();
    fs.cpSync(path.join(d, 'reports'), path.join(d2, 'reports'), { recursive: true });
    const each = fp(d2, ['ingest', 'reports/*.xml', '--each', '--commit', 'c1']);
    assert.equal(each.code, 0, each.err);
    assert.match(each.out, /Ingested 5 runs from 5 files \(5 new\)/);
    assert.doesNotMatch(each.err, /more than one report file/);
    rep = JSON.parse(fp(d2, ['report', '--format', 'json']).out);
    assert.equal(rep.summary.runs, 5);
    assert.equal(rep.tests.find((t) => t.id === 'a::flaky').status, 'flaky');
    assert.match(fp(d2, ['ingest', 'reports/*.xml', '--each', '--commit', 'c1']).out, /\(0 new\)/, 'idempotent');
  });
  it('OZ-006 report --format html: default keeps every row of a small history, --top is honoured', () => {
    const d = work(); fs.mkdirSync(path.join(d, 'r'));
    fs.writeFileSync(path.join(d, 'r', 'j.xml'), `<testsuites><testsuite name="s">${Array.from({ length: 30 }, (_, i) => `<testcase classname="c" name="t${i}"/>`).join('')}</testsuite></testsuites>`);
    fp(d, ['ingest', 'r/j.xml', '--commit', 'c']);
    fp(d, ['report', '--format', 'html', '--out', 'a.html']);
    assert.equal((fs.readFileSync(path.join(d, 'a.html'), 'utf8').match(/<tr class="row"/g) || []).length, 30);
    fp(d, ['report', '--format', 'html', '--out', 'b.html', '--top', '5']);
    const b = fs.readFileSync(path.join(d, 'b.html'), 'utf8');
    assert.equal((b.match(/<tr class="row"/g) || []).length, 5);
    assert.match(b, /showing 5 of 30 tests/);
  });
});
