// QA regressions: every test here reproduces a bug found by independent QA and is RED until the bug is fixed.
// Each test name carries the OZ id of the affected feature.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseJUnit } from '../src/parsers/junit.js';
import { detectHint } from '../src/analyze/cluster.js';
import { lookupQuarantine } from '../src/report/common.js';
import { isQuarantined } from '../src/quarantine.js';
import { render as renderMarkdown } from '../src/report/markdown.js';
import { render as renderHtml } from '../src/report/html.js';
import { mkTmp, rmTmp, cleanEnv } from './helpers/fake-suite.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'flakeproof.js');

function fakeTest(id, status = 'flaky', extra = {}) {
  return { id, file: null, runs: 10, passed: 7, failed: 3, skipped: 0, retriedPass: 0, flips: 4, sameCommitMixed: true,
    failRate: 0.3, failRateCI: [0.1, 0.6], durationMs: { mean: 1, p95: 1, cv: 0 }, status, flakeScore: 50,
    lastSeen: '2026-12-01T00:00:00Z', lastStatus: 'passed', timeline: [], signatures: [], ...extra };
}
const summaryOf = (tests) => ({ runs: 10, tests: tests.length, flaky: tests.filter((t) => t.status === 'flaky').length,
  broken: 0, stable: tests.filter((t) => t.status === 'stable').length, skipped: 0, insufficient: 0, commits: 1, from: null, to: null });

describe('QA regressions', () => {
  let dir, n = 0;
  before(() => { dir = mkTmp('fp-qa-'); });
  after(() => rmTmp(dir));
  const work = () => { const d = path.join(dir, `w${n++}`); fs.mkdirSync(d); return d; };
  const fp = (cwd, args, env = {}) => {
    const r = spawnSync(process.execPath, [BIN, ...args], { cwd, env: cleanEnv(env), encoding: 'utf8', timeout: 60000 });
    return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
  };

  // QA-1 (critical): node:test writes classname="test" for everything, so same-named tests in different describe blocks collide.
  it('OZ-001 node:test: same test name in two describe blocks keeps two distinct ids (no false retry merge)', () => {
    const xml = `<testsuites name="test"><testsuite name="A"><testcase name="works" classname="test" failure="A broke"/></testsuite>`
      + `<testsuite name="B"><testcase name="works" classname="test"/></testsuite></testsuites>`;
    const { cases } = parseJUnit(xml, { sourceName: 'node.xml' });
    assert.equal(cases.length, 2, `expected 2 cases, got ${JSON.stringify(cases.map((c) => [c.id, c.status, c.attempts.length]))}`);
    assert.ok(cases.some((c) => c.status === 'failed'), 'the failing test must not be hidden by its namesake');
  });

  // QA-2 (low): jest-junit default classname equals name, producing ids like "x::x".
  it('OZ-001 jest-junit: id is not duplicated when classname equals name', () => {
    const xml = '<testsuites><testsuite name="s"><testcase classname="math suite flaky random" name="math suite flaky random"/></testsuite></testsuites>';
    const { cases } = parseJUnit(xml, { sourceName: 'jest.xml' });
    assert.equal(cases[0].id, 'math suite flaky random');
  });

  // QA-3 (medium): reports treat an entry as expired from 00:00 UTC of its expiry day, guard/quarantine until 23:59:59.
  it('OZ-007 OZ-006 quarantine expiry day is inclusive in reports as in guard', () => {
    const q = { version: 1, tests: [{ id: 'suite::f1', reason: 'r', added: '2026-01-01', expires: '2026-12-17', owner: null, issue: null }] };
    const now = new Date('2026-12-17T12:00:00Z');
    assert.equal(isQuarantined(q, 'suite::f1', now).expired, false, 'guard side');
    assert.equal(lookupQuarantine(q, 'suite::f1', now).expired, false, 'report side must agree with guard');
  });

  // QA-4 (medium): a test id containing "|" breaks the markdown table (GFM splits cells even inside backticks).
  it('OZ-006 markdown: "|" in a test id is escaped inside the table row', () => {
    const tests = [fakeTest('c|d::p|ipe case')];
    const md = renderMarkdown({ tests, summary: summaryOf(tests) }, { now: '2026-12-17' });
    const row = md.split('\n').find((l) => l.includes('ipe case') && l.startsWith('|'));
    assert.ok(row, 'row found');
    const cells = row.split(/(?<!\\)\|/);
    assert.equal(cells.length, 8, `row must have 6 cells, got ${cells.length - 2}: ${row}`);
  });

  // QA-5 (medium): guard says "tests passed" although the report it just read contains failures.
  it('OZ-008 guard: command exit 0 but report has failed tests -> warns and does not claim "tests passed"', () => {
    const d = work();
    fs.writeFileSync(path.join(d, 'gen.cjs'), `require('fs').writeFileSync('j.xml','<testsuites><testsuite name="s"><testcase classname="a" name="b"><failure message="boom"/></testcase></testsuite></testsuites>')`);
    const r = fp(d, ['guard', '--junit', 'j.xml', '--', process.execPath, 'gen.cjs']);
    const all = r.out + r.err;
    assert.doesNotMatch(all, /tests passed/);
    assert.match(all, /warning[^\n]*(fail|a::b)/i);
  });

  // QA-6 (low): a report with zero tests plus exit 0 is reported as "tests passed (0 tests)" (typo in test path, wrong filter).
  it('OZ-008 guard: a report with 0 tests is not reported as a pass', () => {
    const d = work();
    fs.writeFileSync(path.join(d, 'gen.cjs'), `require('fs').writeFileSync('j.xml','<testsuites></testsuites>')`);
    const r = fp(d, ['guard', '--junit', 'j.xml', '--', process.execPath, 'gen.cjs']);
    assert.doesNotMatch(r.out, /tests passed \(0 tests\)/);
  });

  // QA-7 (low): "Maximum call stack size exceeded" is a bug, not a timeout.
  it('OZ-005 hint: "exceeded" alone does not imply timeout', () => {
    assert.notEqual(detectHint('RangeError: Maximum call stack size exceeded'), 'timeout');
  });

  // QA-8 (low): html shows "N / N tests" for the truncated table while the cards say 5000 tests, with no hint that rows were omitted.
  it('OZ-006 html: tells the reader when stable tests were left out by --top', () => {
    const tests = [fakeTest('flaky::one'), ...Array.from({ length: 30 }, (_, i) => fakeTest(`stable::t${i}`, 'stable', { flakeScore: 0, failRate: 0, failed: 0, passed: 10 }))];
    const html = renderHtml({ tests, summary: summaryOf(tests) }, { top: 5, now: '2026-12-17' });
    const rows = (html.match(/<tr class="row"/g) || []).length;
    assert.ok(rows < tests.length, 'precondition: rows were omitted');
    assert.match(html, /showing \d+ of \d+|\d+ (more|omitted|hidden)/i);
  });

  // QA-9 (low): negative number gives a misleading "ambiguous" message from parseArgs.
  it('OZ-009 cli: "--runs -3" reports an integer-range error, not "ambiguous"', () => {
    const r = fp(work(), ['hunt', '--runs', '-3', '--', 'true']);
    assert.equal(r.code, 2);
    assert.doesNotMatch(r.err, /ambiguous/);
    assert.match(r.err, /integer/);
  });

  // QA-10 (low): TERM=dumb terminals still get color on a TTY. Checked at render level via NO_COLOR-style opt-out.
  it('OZ-006 terminal: color is off when TERM=dumb', async () => {
    const { render } = await import('../src/report/terminal.js');
    const tests = [fakeTest('a::b')];
    const saved = { term: process.env.TERM, tty: process.stdout.isTTY, nc: process.env.NO_COLOR };
    try {
      process.env.TERM = 'dumb'; delete process.env.NO_COLOR; process.stdout.isTTY = true;
      assert.doesNotMatch(render({ tests, summary: summaryOf(tests) }, { now: '2026-12-17' }), /\u001b\[/);
    } finally {
      if (saved.term === undefined) delete process.env.TERM; else process.env.TERM = saved.term;
      process.stdout.isTTY = saved.tty;
      if (saved.nc !== undefined) process.env.NO_COLOR = saved.nc;
    }
  });
});
