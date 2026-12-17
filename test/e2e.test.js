// OZ-003 OZ-008 end-to-end scenarios against the real CLI and real test frameworks (node:test, pytest).
// No network, no jest/vitest. pytest scenarios are skipped when pytest is not installed.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkTmp, rmTmp, cleanEnv } from './helpers/fake-suite.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'flakeproof.js');
const NODE = process.execPath;
const hasPytest = spawnSync('python3', ['-m', 'pytest', '--version'], { encoding: 'utf8' }).status === 0;

// a node:test project: stable, broken, and flaky (fails on odd runs) tests, plus unicode names
const NODE_TESTS = `
import { describe, it } from 'node:test';
import assert from 'node:assert';
const run = Number(process.env.FLAKEPROOF_RUN || 0);
describe('OZ e2e suite', () => {
  it('stable adds', () => { assert.equal(1 + 1, 2); });
  it('broken always 42', () => { throw new Error('always broken 42'); });
  it('flaky on odd runs', () => { assert.ok(run % 2 === 0, 'Timeout of 5000ms exceeded'); });
  it('türkçe ğüşiöç ad 日本語', () => { assert.ok(run % 3 !== 0, 'random failure'); });
});
`;
const PY_TESTS = `
import os
def test_stable(): assert 1 + 1 == 2
def test_broken(): raise RuntimeError("always broken")
def test_flaky(): assert int(os.environ.get("FLAKEPROOF_RUN", "0")) % 2 == 0, "timed out waiting"
`;

describe('OZ-003 OZ-008 e2e', () => {
  let root, n = 0;
  before(() => { root = mkTmp('fp-e2e-'); });
  after(() => rmTmp(root));

  const env = (extra = {}) => {
    const e = cleanEnv(extra);
    delete e.NODE_TEST_CONTEXT; // the child `node --test` must run standalone
    return e;
  };
  const proj = (name = 'p') => { const d = path.join(root, `${name}${n++}`); fs.mkdirSync(d, { recursive: true }); return d; };
  const fp = (cwd, args, extra = {}) => {
    const r = spawnSync(NODE, [BIN, ...args], { cwd, env: env(extra), encoding: 'utf8', timeout: 120000 });
    return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
  };
  const nodeProject = (dirName = 'p') => {
    const d = proj(dirName);
    fs.writeFileSync(path.join(d, 'package.json'), '{"type":"module"}');
    fs.writeFileSync(path.join(d, 'a.test.js'), NODE_TESTS);
    fs.mkdirSync(path.join(d, 'reports'));
    return d;
  };
  const HUNT = ['hunt', '--runs', '6', '--junit', 'reports/junit-{run}.xml', '--', NODE, '--test',
    '--test-reporter=junit', '--test-reporter-destination=reports/junit-{run}.xml'];
  const json = (cwd, extra = {}) => JSON.parse(fp(cwd, ['report', '--format', 'json'], extra).out);
  const byName = (rep, part) => rep.tests.find((t) => t.id.includes(part));
  const hunted = () => { const d = nodeProject(); const r = fp(d, HUNT); assert.equal(r.code, 0, r.err + r.out); return d; };
  const quarantineFile = (d, tests) => fs.writeFileSync(path.join(d, 'flakeproof.quarantine.json'), JSON.stringify({ version: 1, tests }));
  const writeReport = (file, cases) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `<testsuites><testsuite name="s">${cases.map(([cn, name, fail]) =>
      `<testcase classname="${cn}" name="${name}">${fail ? '<failure message="boom"/>' : ''}</testcase>`).join('')}</testsuite></testsuites>`);
  };

  it('hunt with real node:test: flaky, broken and stable are classified correctly', () => {
    const d = hunted();
    const rep = json(d);
    assert.equal(byName(rep, 'flaky on odd runs').status, 'flaky');
    assert.equal(byName(rep, 'broken always 42').status, 'broken');
    assert.equal(byName(rep, 'stable adds').status, 'stable');
    assert.equal(rep.summary.runs, 6);
  });

  it('hunt output names the flaky test and gives a timeout hint; terminal report has no escapes when piped', () => {
    const d = nodeProject();
    const r = fp(d, HUNT);
    assert.match(r.out, /\[6\/6\]/);
    assert.match(r.out, /flaky on odd runs/);
    assert.match(r.out, /timeout/);
    assert.doesNotMatch(r.out, /\u001b\[/);
  });

  it('unicode / spaced test names and directory paths survive hunt, report (all formats) and html', () => {
    const d = nodeProject('Türkçe dizin ğüş ');
    assert.equal(fp(d, HUNT).code, 0);
    const rep = json(d);
    const t = byName(rep, 'türkçe ğüşiöç ad 日本語');
    assert.ok(t, 'unicode test present');
    assert.equal(t.status, 'flaky');
    const md = fp(d, ['report', '--format', 'markdown']).out;
    assert.match(md, /türkçe ğüşiöç ad 日本語/);
    const out = path.join('çıktı klasör', 'rapor ğ.html');
    assert.equal(fp(d, ['report', '--format', 'html', '--out', out]).code, 0);
    const html = fs.readFileSync(path.join(d, out), 'utf8');
    assert.match(html, /türkçe ğüşiöç ad 日本語/);
    assert.doesNotMatch(html, /https?:\/\//);
  });

  it('ingesting the same report twice is a no-op', () => {
    const d = proj();
    writeReport(path.join(d, 'r', 'junit.xml'), [['s', 'a', false], ['s', 'b', true]]);
    assert.match(fp(d, ['ingest', 'r/junit.xml', '--commit', 'c1']).out, /Ingested/);
    assert.match(fp(d, ['ingest', 'r/junit.xml', '--commit', 'c1']).out, /Already ingested/);
    assert.equal(fs.readFileSync(path.join(d, '.flakeproof', 'history.ndjson'), 'utf8').trim().split('\n').length, 1);
  });

  it('a corrupt history line is skipped with a warning and the report still works', () => {
    const d = hunted();
    const h = path.join(d, '.flakeproof', 'history.ndjson');
    fs.writeFileSync(h, 'garbage{\n' + fs.readFileSync(h, 'utf8') + '{"truncated":');
    const r = fp(d, ['report', '--format', 'json']);
    assert.equal(r.code, 0);
    assert.match(r.err, /corrupt line/);
    assert.equal(JSON.parse(r.out).summary.runs, 6);
  });

  it('report --fail-on-flaky exits 1, and 0 once the flaky tests are quarantined by wildcard', () => {
    const d = hunted();
    assert.equal(fp(d, ['report', '--fail-on-flaky']).code, 1);
    quarantineFile(d, [{ id: 'OZ e2e suite::*', reason: 'e2e', added: '2026-01-01', expires: null, owner: null, issue: null }]);
    assert.equal(fp(d, ['report', '--fail-on-flaky']).code, 0);
  });

  it('guard: failing tests block, a wildcard quarantine lets them pass, an expired entry blocks again', () => {
    const d = proj();
    writeReport(path.join(d, 'g.xml'), [['suite', 'ok', false], ['suite', 'f1', true], ['suite', 'f2', true]]);
    // report file must be written after the command starts: rewrite it from the command itself
    const gen = path.join(d, 'gen.cjs');
    fs.writeFileSync(gen, `require('fs').writeFileSync('g.xml', ${JSON.stringify(fs.readFileSync(path.join(d, 'g.xml'), 'utf8'))}); process.exit(1)`);
    const go = (extra) => fp(d, ['guard', '--junit', 'g.xml', '--no-record', '--', NODE, gen], extra);
    assert.equal(go().code, 1);
    assert.match(go().out, /FAILED suite::f1/);
    quarantineFile(d, [{ id: 'suite::*', reason: 'wild', added: '2026-01-01', expires: null, owner: null, issue: null }]);
    const ok = go();
    assert.equal(ok.code, 0);
    assert.match(ok.out, /ignored quarantined failure: suite::f1/);
    quarantineFile(d, [{ id: 'suite::*', reason: 'wild', added: '2026-01-01', expires: '2026-02-01', owner: null, issue: null }]);
    const expired = go({ FLAKEPROOF_NOW: '2026-06-01T00:00:00Z' });
    assert.equal(expired.code, 1);
    assert.match(expired.out, /expired/);
  });

  it('guard fails safe: no report -> command exit code; command not found -> 127; exit 0 + no report -> 0', () => {
    const d = proj();
    assert.equal(fp(d, ['guard', '--junit', 'none/*.xml', '--', NODE, '-e', 'process.exit(3)']).code, 3);
    assert.equal(fp(d, ['guard', '--junit', 'none/*.xml', '--', 'flakeproof_no_such_cmd_xyz']).code, 127);
    assert.equal(fp(d, ['guard', '--junit', 'none/*.xml', '--', NODE, '-e', '0']).code, 0);
  });

  it('guard --timeout kills a hanging command (exit 124) quickly', () => {
    const d = proj();
    const t0 = Date.now();
    const r = fp(d, ['guard', '--timeout', '1', '--junit', 'x/*.xml', '--', NODE, '-e', 'setTimeout(()=>{},30000)']);
    assert.equal(r.code, 124);
    assert.match(r.err, /timed out/);
    assert.ok(Date.now() - t0 < 10000, 'returned well before the 30s sleep');
  });

  it('GitHub Actions: annotations are escaped and the step summary is written', () => {
    const d = proj();
    const gen = path.join(d, 'gen.cjs');
    fs.writeFileSync(gen, `require('fs').writeFileSync('j.xml','<testsuites><testsuite name="s"><testcase classname="a:b,c" name="100% bad" file="src/a,b.js"><failure message="line1&#10;line2"/></testcase></testsuite></testsuites>'); process.exit(1)`);
    const summary = path.join(d, 'summary.md');
    const r = fp(d, ['guard', '--junit', 'j.xml', '--', NODE, gen], { GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summary });
    assert.equal(r.code, 1);
    assert.match(r.out, /^::error file=src\/a%2Cb\.js,title=flakeproof%3A test failed::a:b,c::100%25 bad: line1$/m);
    assert.doesNotMatch(r.out, /^::error[^\n]*\n[^:\n]*line2/m);
    assert.match(fs.readFileSync(summary, 'utf8'), /Blocking failures/);
  });

  it('pytest: hunt finds the flaky test, the broken test and the stable test', { skip: !hasPytest && 'pytest not installed' }, () => {
    const d = proj();
    fs.writeFileSync(path.join(d, 'test_a.py'), PY_TESTS);
    const r = fp(d, ['hunt', '--runs', '4', '--junit', 'reports/junit-{run}.xml', '--', 'python3', '-m', 'pytest', '-q',
      '-p', 'no:cacheprovider', '--junitxml=reports/junit-{run}.xml']);
    assert.equal(r.code, 0, r.err + r.out);
    const rep = json(d);
    assert.equal(byName(rep, 'test_flaky').status, 'flaky');
    assert.equal(byName(rep, 'test_broken').status, 'broken');
    assert.equal(byName(rep, 'test_stable').status, 'stable');
    assert.equal(byName(rep, 'test_flaky').signatures[0].hint, 'timeout');
  });
});
