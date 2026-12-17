// OZ-023..OZ-029: quarantine cleanup, CODEOWNERS, badge, MCP, explain/co-failures, timeouts, TRX + CTRF.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { main } from '../src/cli.js';
import { parseTrx } from '../src/parsers/trx.js';
import { parseCtrf } from '../src/parsers/ctrf.js';
import { parseReport, detectFormat } from '../src/parsers/index.js';
import { parseCodeowners, ownersOf, compilePattern, normalizeRepoPath } from '../src/codeowners.js';
import { renderBadge, xmlEscape } from '../src/report/badge.js';
import { planCleanup } from '../src/analyze/cleanup.js';
import { coFailures } from '../src/analyze/cooccur.js';
import { nearTimeout } from '../src/analyze/timeouts.js';
import { handleMessage, serve } from '../src/mcp.js';
import { renderExplain } from '../src/report/explain.js';

const NOW = new Date('2026-12-17T10:00:00Z');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fp-feat-'));

function mkRun(i, cases, commit = 'c1') {
  return { v: 1, runId: `r${i}`, at: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(), commit, branch: 'main', label: null, sources: [], cases };
}
const mkCase = (id, status = 'passed', extra = {}) => ({ id, file: null, status, durationMs: 100, message: null, details: null, attempts: 0, attemptMessages: [], ...extra });

async function cli(cwd, args, io = {}) {
  let out = ''; let err = '';
  const code = await main(args, { cwd, env: { FLAKEPROOF_NOW: NOW.toISOString() }, out: (s) => { out += s; }, err: (s) => { err += s; }, ...io });
  return { code, out, err };
}
function writeHistory(cwd, runs) {
  fs.mkdirSync(path.join(cwd, '.flakeproof'), { recursive: true });
  fs.writeFileSync(path.join(cwd, '.flakeproof', 'history.ndjson'), runs.map((r) => JSON.stringify(r)).join('\n') + '\n');
}

describe('OZ-029 TRX parser', () => {
  const TRX = `<?xml version="1.0" encoding="utf-8"?>
<TestRun id="1" xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010">
 <Results>
  <UnitTestResult testName="Adds" testId="AAAA-1" outcome="Passed" duration="00:00:01.2340000"/>
  <UnitTestResult testName="Breaks" testId="AAAA-2" outcome="Failed" duration="00:00:00.5">
    <Output><ErrorInfo><Message>Expected 1 but was 2</Message><StackTrace>at X.Y()
at Z()</StackTrace></ErrorInfo></Output></UnitTestResult>
  <UnitTestResult testName="Later" testId="AAAA-3" outcome="NotExecuted"/>
  <UnitTestResult testName="Slow" testId="AAAA-4" outcome="Timeout"/>
  <UnitTestResult testName="Flaky" testId="AAAA-5" outcome="Failed"><Output><ErrorInfo><Message>boom</Message></ErrorInfo></Output></UnitTestResult>
  <UnitTestResult testName="Flaky" testId="AAAA-5" outcome="Passed" duration="00:00:00.1"/>
 </Results>
 <TestDefinitions>
  <UnitTest name="Adds" id="aaaa-1"><TestMethod className="My.App.MathTests, My.App" name="Adds"/></UnitTest>
  <UnitTest name="Breaks" id="AAAA-2"><TestMethod className="My.App.MathTests, My.App" name="Breaks"/></UnitTest>
 </TestDefinitions>
</TestRun>`;
  it('maps outcomes, class names, durations, messages', () => {
    const { cases } = parseTrx(TRX);
    const by = Object.fromEntries(cases.map((c) => [c.id, c]));
    assert.equal(by['My.App.MathTests::Adds'].status, 'passed');
    assert.equal(by['My.App.MathTests::Adds'].durationMs, 1234);
    assert.equal(by['My.App.MathTests::Breaks'].status, 'failed');
    assert.equal(by['My.App.MathTests::Breaks'].message, 'Expected 1 but was 2');
    assert.match(by['My.App.MathTests::Breaks'].details, /at X\.Y/);
    assert.equal(by.Later.status, 'skipped');
    assert.equal(by.Slow.status, 'failed');
  });
  it('a repeated testId in one file is a retry: failure becomes an attempt, last result wins', () => {
    const f = parseTrx(TRX).cases.find((c) => c.id === 'Flaky');
    assert.equal(f.status, 'passed');
    assert.equal(f.attempts.length, 1);
    assert.equal(f.attempts[0].message, 'boom');
  });
  it('rejects wrong root, malformed XML and never expands entities', () => {
    assert.throws(() => parseTrx('<testsuite/>'), /TRX XML.*TestRun/);
    assert.throws(() => parseTrx('<TestRun><Results></TestRun>'), /Invalid TRX XML/);
    const xxe = `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd"><!ENTITY a "&b;&b;"><!ENTITY b "BOOM">]><TestRun><Results><UnitTestResult testName="t&x;" testId="1" outcome="Failed"><Output><ErrorInfo><Message>&a;</Message></ErrorInfo></Output></UnitTestResult></Results></TestRun>`;
    const c = parseTrx(xxe).cases[0];
    assert.ok(!/BOOM|root:/.test(c.message + c.id), 'entities must not be expanded');
  });
  it('unknown outcome never invents a failure; nameless result is skipped with a warning', () => {
    const r = parseTrx('<TestRun><Results><UnitTestResult testName="a" outcome="Weird"/><UnitTestResult outcome="Failed"/></Results></TestRun>');
    assert.equal(r.cases.length, 1);
    assert.equal(r.cases[0].status, 'skipped');
    assert.ok(r.warnings.some((w) => /without testName/.test(w)));
  });
});

describe('OZ-029 CTRF parser', () => {
  const doc = (tests) => JSON.stringify({ reportFormat: 'CTRF', results: { tool: { name: 'jest' }, summary: {}, tests } });
  it('maps statuses, duration, trace, retries, suite and file', () => {
    const { cases } = parseCtrf(doc([
      { name: 'ok', status: 'passed', duration: 12.5, filePath: 'src/a.test.js' },
      { name: 'bad', status: 'failed', duration: 3, message: 'nope\nline2', trace: 'at f()', suite: ['A', 'B'] },
      { name: 'later', status: 'pending' },
      { name: 'shaky', status: 'passed', retries: 2, flaky: true },
      { name: 'weird', status: 'whatever' },
    ]));
    const by = Object.fromEntries(cases.map((c) => [c.name, c]));
    assert.equal(by.ok.id, 'src/a.test.js::ok');
    assert.equal(by.ok.durationMs, 12.5);
    assert.equal(by.bad.id, 'A > B::bad');
    assert.equal(by.bad.message, 'nope line2');
    assert.equal(by.bad.details, 'at f()');
    assert.equal(by.later.status, 'skipped');
    assert.equal(by.shaky.attempts.length, 2);
    assert.equal(by.weird.status, 'skipped');
  });
  it('rejects invalid JSON and wrong shape with clear errors; hostile values are harmless', () => {
    assert.throws(() => parseCtrf('{nope'), /Invalid CTRF JSON.*not valid JSON/);
    assert.throws(() => parseCtrf('{"results":{}}'), /expected/);
    assert.throws(() => parseCtrf('[]'), /expected/);
    const r = parseCtrf('{"results":{"tests":[null,5,{"name":""},{"name":"__proto__","status":"failed","duration":-1,"retries":1e9,"suite":{"a":1}}]}}');
    assert.equal(r.cases.length, 1);
    assert.equal(r.cases[0].durationMs, null);
    assert.equal(({}).polluted, undefined);
    assert.ok(r.warnings.length >= 3);
  });
  it('detectFormat / parseReport dispatch', () => {
    assert.equal(detectFormat('{"results":{}}'), 'ctrf');
    assert.equal(detectFormat('\uFEFF<?xml version="1.0"?><!-- c --><TestRun/>'), 'trx');
    assert.equal(detectFormat('<testsuites/>'), 'junit');
    assert.equal(parseReport('<testsuite name="s"><testcase name="t" classname="c"/></testsuite>').format, 'junit');
  });
  it('ingest reads .trx and CTRF json files into the history, reports them', async () => {
    const cwd = tmp();
    fs.writeFileSync(path.join(cwd, 'r.trx'), '<TestRun><Results><UnitTestResult testName="T1" outcome="Passed"/></Results></TestRun>');
    fs.writeFileSync(path.join(cwd, 'ctrf-report.json'), doc([{ name: 'T2', status: 'failed', message: 'x' }]));
    const r = await cli(cwd, ['ingest']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /2 tests/);
    const rep = await cli(cwd, ['report', '--format', 'json']);
    const ids = JSON.parse(rep.out).tests.map((t) => t.id).sort();
    assert.deepEqual(ids, ['T1', 'T2']);
    fs.rmSync(cwd, { recursive: true, force: true });
  });
});

describe('OZ-024 CODEOWNERS', () => {
  const rules = parseCodeowners(`# comment
* @everyone
*.js @js-team
/docs/ @docs-team docs@example.com
/src/**/test_*.py @py
apps/*/ui @ui # trailing comment
[Section]
/vendor/ @vendors
/unowned/
`);
  it('last matching rule wins; directories cover contents; anchoring', () => {
    assert.deepEqual(ownersOf(rules, 'README.md'), ['@everyone']);
    assert.deepEqual(ownersOf(rules, 'a/b/c.js'), ['@js-team']);
    assert.deepEqual(ownersOf(rules, 'docs/x/y.md'), ['@docs-team', 'docs@example.com']);
    assert.deepEqual(ownersOf(rules, 'other/docs/y.md'), ['@everyone']);
    assert.deepEqual(ownersOf(rules, 'src/a/b/test_z.py'), ['@py']);
    assert.deepEqual(ownersOf(rules, 'apps/web/ui/index.ts'), ['@ui']);
    assert.deepEqual(ownersOf(rules, 'vendor/x'), ['@vendors']);
    assert.deepEqual(ownersOf(rules, 'unowned/a.js'), [], 'a rule without owners removes ownership');
  });
  it('windows separators and ./ are normalised; traversal and absolute paths get no owner', () => {
    assert.deepEqual(ownersOf(rules, '.\\docs\\a.md'), ['@docs-team', 'docs@example.com']);
    assert.equal(normalizeRepoPath('../secret'), null);
    assert.equal(normalizeRepoPath('a/../../b'), null);
    assert.equal(normalizeRepoPath('/etc/passwd'), null);
    assert.equal(normalizeRepoPath('C:/x'), null);
    assert.equal(normalizeRepoPath('a\0b'), null);
    assert.deepEqual(ownersOf(rules, '../docs/a.md'), []);
  });
  it('hostile patterns match in linear time and over-long ones are dropped', () => {
    const m = compilePattern('/' + 'a**'.repeat(250));
    assert.equal(m, null);
    const m2 = compilePattern('/' + 'a*'.repeat(100));
    const t0 = Date.now();
    m2('a'.repeat(1000) + 'b');
    assert.ok(Date.now() - t0 < 500);
    assert.equal(compilePattern('!negated'), null);
    assert.ok(parseCodeowners('/x @a\n' + '/y'.repeat(400) + ' @b\n').length === 1);
  });
  it('invalid owner tokens are dropped', () => {
    assert.deepEqual(parseCodeowners('*.js @ok bad<script> @also/fine')[0].owners, ['@ok', '@also/fine']);
  });
  it('report shows owner and a by-owner table; quarantine add/suggest fill the owner', async () => {
    const cwd = tmp();
    fs.mkdirSync(path.join(cwd, '.github'));
    fs.writeFileSync(path.join(cwd, '.github', 'CODEOWNERS'), 'tests/api/ @api-team\n');
    const runs = [];
    for (let i = 0; i < 6; i++) runs.push(mkRun(i, [mkCase('tests/api/a.test.js::fetch', i % 2 ? 'failed' : 'passed')]));
    writeHistory(cwd, runs);
    const md = await cli(cwd, ['report', '--format', 'markdown']);
    assert.match(md.out, /@api-team/);
    assert.match(md.out, /By owner/);
    const js = JSON.parse((await cli(cwd, ['report', '--format', 'json'])).out);
    assert.equal(js.tests[0].owner, '@api-team');
    const sug = await cli(cwd, ['quarantine', 'suggest', '--apply']);
    assert.equal(sug.code, 0, sug.err);
    const q = JSON.parse(fs.readFileSync(path.join(cwd, 'flakeproof.quarantine.json'), 'utf8'));
    assert.equal(q.tests[0].owner, '@api-team');
    await cli(cwd, ['quarantine', 'add', 'tests/api/b.test.js::other']);
    const q2 = JSON.parse(fs.readFileSync(path.join(cwd, 'flakeproof.quarantine.json'), 'utf8'));
    assert.equal(q2.tests.find((t) => t.id.endsWith('other')).owner, '@api-team');
    fs.rmSync(cwd, { recursive: true, force: true });
  });
});

describe('OZ-025 badge', () => {
  it('escapes every dynamic string; unknown colour falls back to gray', () => {
    const svg = renderBadge({ label: '<script>alert(1)</script>"&\'', message: '"><img src=x onerror=1>', color: 'red" onload="x' });
    assert.ok(!/<script|<img|onload=|onerror=1>/.test(svg.replace(/&lt;|&gt;/g, '')) || !/<script>/.test(svg));
    assert.ok(!svg.includes('<script>') && !svg.includes('<img'));
    assert.ok(svg.includes('fill="#6e7681"'));
    assert.equal((svg.match(/<svg/g) || []).length, 1);
    assert.equal(xmlEscape('a\u0000b\u001fc&<>"\''), 'abc&amp;&lt;&gt;&quot;&#39;');
  });
  it('long text is truncated; output is well-formed enough to have one root', () => {
    const svg = renderBadge({ label: 'x'.repeat(500), message: 'y'.repeat(500), color: 'green' });
    assert.ok(svg.length < 2000);
  });
  it('cli badge: counts non-quarantined flaky tests, colours by count, no data -> gray', async () => {
    const cwd = tmp();
    assert.equal((await cli(cwd, ['badge'])).code, 0);
    assert.match(fs.readFileSync(path.join(cwd, 'flakeproof-badge.svg'), 'utf8'), /no data/);
    const runs = [];
    for (let i = 0; i < 6; i++) runs.push(mkRun(i, [mkCase('a', i % 2 ? 'failed' : 'passed'), mkCase('b', i % 3 ? 'failed' : 'passed')]));
    writeHistory(cwd, runs);
    await cli(cwd, ['badge', '--out', 'out/b.svg', '--label', 'flaky <b>']);
    const svg = fs.readFileSync(path.join(cwd, 'out', 'b.svg'), 'utf8');
    assert.match(svg, /2 flaky/);
    assert.ok(svg.includes('flaky &lt;b&gt;'));
    assert.ok(svg.includes('#d29922'));
    await cli(cwd, ['quarantine', 'add', 'a']);
    await cli(cwd, ['badge', '--out', 'out/b.svg']);
    assert.match(fs.readFileSync(path.join(cwd, 'out', 'b.svg'), 'utf8'), /1 flaky/);
    fs.rmSync(cwd, { recursive: true, force: true });
  });
});

describe('OZ-023 quarantine cleanup', () => {
  const q = { version: 1, tests: [
    { id: 'old', added: '2026-11-01', expires: '2026-12-01', reason: '', owner: null, issue: null },
    { id: 'healed', added: '2026-11-30', expires: null },
    { id: 'still-bad', added: '2026-11-30', expires: null },
    { id: 'gone', added: '2026-11-30', expires: null },
    { id: 'pkg::*', added: '2026-11-30', expires: null },
    { id: 'new-entry', added: '2026-12-01', expires: null },
  ] };
  const runs = [];
  for (let i = 0; i < 12; i++) runs.push(mkRun(i, [
    mkCase('healed', i < 3 ? 'failed' : 'passed'),
    mkCase('still-bad', i === 11 ? 'failed' : 'passed'),
    mkCase('pkg::a'), mkCase('pkg::b', 'passed', { attempts: i === 5 ? 1 : 0 }),
    mkCase('other'),
  ]));
  it('plans expired, healed and missing entries; keeps entries that still fail', () => {
    const plan = planCleanup(q, runs, { now: NOW, stableRuns: 5 });
    const by = Object.fromEntries(plan.map((p) => [p.id, p.reason]));
    assert.equal(by.old, 'expired');
    assert.equal(by.healed, 'healed');
    assert.equal(by.gone, 'missing');
    assert.equal(by['still-bad'], undefined);
    assert.equal(by['pkg::*'], 'healed');
    assert.equal(by['new-entry'], 'missing', 'quarantined 2026-12-01, test never reported since');
  });
  it('wildcard stays when one matching test recently needed a retry', () => {
    const r2 = runs.map((r, i) => (i === 11 ? { ...r, cases: r.cases.map((c) => (c.id === 'pkg::b' ? { ...c, attempts: 1 } : c)) } : r));
    assert.ok(!planCleanup(q, r2, { now: NOW, stableRuns: 5 }).some((p) => p.id === 'pkg::*'));
  });
  it('too little history never marks a test healed or missing', () => {
    assert.deepEqual(planCleanup({ tests: [{ id: 'x', added: '2026-12-01', expires: null }] }, runs.slice(0, 2), { now: NOW, stableRuns: 5 }), []);
  });
  it('cli: dry run changes nothing, --apply removes only the listed entries', async () => {
    const cwd = tmp();
    writeHistory(cwd, runs);
    fs.writeFileSync(path.join(cwd, 'flakeproof.quarantine.json'), JSON.stringify(q));
    const dry = await cli(cwd, ['quarantine', 'clean', '--stable-runs', '5']);
    assert.equal(dry.code, 0, dry.err);
    assert.match(dry.out, /Re-run with --apply/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(cwd, 'flakeproof.quarantine.json'), 'utf8')).tests.length, 6);
    const ap = await cli(cwd, ['quarantine', 'clean', '--stable-runs', '5', '--apply']);
    assert.match(ap.out, /Removed 5 entries/);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cwd, 'flakeproof.quarantine.json'), 'utf8')).tests.map((t) => t.id), ['still-bad']);
    const again = await cli(cwd, ['quarantine', 'clean', '--stable-runs', '5']);
    assert.match(again.out, /Nothing to clean/);
    assert.equal((await cli(cwd, ['quarantine', 'clean', '--stable-runs', '0'])).code, 2);
    fs.rmSync(cwd, { recursive: true, force: true });
  });
});

describe('OZ-027 co-failures and explain', () => {
  const runs = [];
  for (let i = 0; i < 12; i++) {
    const bad = i % 3 === 0;
    runs.push(mkRun(i, [
      mkCase('A::victim', bad ? 'failed' : 'passed', { message: bad ? 'connect ECONNREFUSED 127.0.0.1:5432' : null }),
      mkCase('B::partner', bad ? 'failed' : 'passed'),
      mkCase('C::noise', i === 1 ? 'failed' : 'passed'),
      mkCase('D::skipped', 'skipped'),
    ]));
  }
  it('finds the partner that fails in the same runs, with lift against baseline', () => {
    const r = coFailures(runs, 'A::victim');
    assert.equal(r.targetFailRuns, 4);
    assert.equal(r.partners[0].id, 'B::partner');
    assert.equal(r.partners[0].shared, 4);
    assert.equal(r.partners[0].jaccard, 1);
    assert.ok(r.partners[0].lift > 10);
    assert.ok(!r.partners.some((p) => p.id === 'C::noise'), 'a single coincidence is below minShared');
  });
  it('a test that never failed has no partners', () => {
    assert.deepEqual(coFailures(runs, 'D::skipped').partners, []);
    assert.deepEqual(coFailures(runs, 'nope').partners, []);
  });
  it('cli explain: full id, unique substring, ambiguous, missing, json', async () => {
    const cwd = tmp();
    writeHistory(cwd, runs);
    const r = await cli(cwd, ['explain', 'victim']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /A::victim/);
    assert.match(r.out, /fails together with/);
    assert.match(r.out, /B::partner/);
    assert.match(r.out, /network/);
    assert.match(r.out, /advice \(network\)/);
    const j = JSON.parse((await cli(cwd, ['explain', 'A::victim', '--format', 'json'])).out);
    assert.equal(j.cooccurrence.partners[0].id, 'B::partner');
    const amb = await cli(cwd, ['explain', '::']);
    assert.equal(amb.code, 2);
    assert.match(amb.err, /be more specific/);
    const none = await cli(cwd, ['explain', 'zzz']);
    assert.equal(none.code, 2);
    assert.equal((await cli(cwd, ['explain'])).code, 2);
    assert.equal((await cli(tmp(), ['explain', 'x'])).code, 3);
    fs.rmSync(cwd, { recursive: true, force: true });
  });
});

describe('OZ-028 timeout risk', () => {
  const runs = [];
  for (let i = 0; i < 10; i++) runs.push(mkRun(i, [
    mkCase('fast', 'passed', { durationMs: 50 }),
    mkCase('close', 'passed', { durationMs: 4200 + i }),
    mkCase('over', i === 9 ? 'failed' : 'passed', { durationMs: i === 9 ? 5000 : 3000 }),
    mkCase('twice', 'passed', { durationMs: 4900 }),
    mkCase('skip', 'skipped', { durationMs: 9999 }),
    mkCase('nodur', 'passed', { durationMs: null }),
  ]));
  runs.push(mkRun(10, [mkCase('rare', 'passed', { durationMs: 9000 })]));
  it('flags tests whose p95 is near the limit or that exceeded it, ignoring skipped, no-duration and thin samples', () => {
    const l = nearTimeout(runs, { limitMs: 5000, ratio: 0.8 });
    assert.deepEqual(l.map((x) => x.id), ['over', 'twice', 'close']);
    assert.equal(l.find((x) => x.id === 'over').exceeded, true);
    assert.equal(l.find((x) => x.id === 'close').exceeded, false);
    assert.ok(l[1].usage > 0.95);
  });
  it('cli timeouts: default from config, option overrides, validation, json', async () => {
    const cwd = tmp();
    writeHistory(cwd, runs);
    const r = await cli(cwd, ['timeouts']);
    assert.match(r.out, /twice/);
    assert.ok(!/fast/.test(r.out));
    const big = await cli(cwd, ['timeouts', '--limit-ms', '60000']);
    assert.match(big.out, /No test is above/);
    fs.writeFileSync(path.join(cwd, 'flakeproof.config.json'), '{"testTimeoutMs": 6000}');
    assert.match((await cli(cwd, ['timeouts', '--ratio', '0.9'])).out, /6000 ms/);
    const j = JSON.parse((await cli(cwd, ['timeouts', '--format', 'json'])).out);
    assert.equal(j.limitMs, 6000);
    assert.equal((await cli(cwd, ['timeouts', '--ratio', '2'])).code, 2);
    assert.equal((await cli(cwd, ['timeouts', '--limit-ms', 'abc'])).code, 2);
    fs.writeFileSync(path.join(cwd, 'flakeproof.config.json'), '{"testTimeoutMs": -1}');
    assert.equal((await cli(cwd, ['timeouts'])).code, 2);
    fs.rmSync(cwd, { recursive: true, force: true });
  });
});

describe('OZ-026 MCP server', () => {
  let cwd;
  before(() => {
    cwd = tmp();
    const runs = [];
    for (let i = 0; i < 8; i++) runs.push(mkRun(i, [mkCase('t::flip', i % 2 ? 'failed' : 'passed'), mkCase('t::ok')]));
    writeHistory(cwd, runs);
  });
  after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const env = () => ({ cwd, version: '9.9.9' });
  const call = (name, args) => handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, env());

  it('initialize, ping, tools/list; notifications get no reply', () => {
    const i = handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, env());
    assert.equal(i.result.serverInfo.name, 'flakeproof');
    assert.equal(i.result.protocolVersion, '2025-03-26');
    assert.deepEqual(handleMessage({ jsonrpc: '2.0', id: 2, method: 'ping' }, env()).result, {});
    const l = handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, env());
    assert.equal(l.result.tools.length, 5);
    assert.ok(l.result.tools.every((t) => t.name && t.inputSchema.type === 'object'));
    assert.equal(handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, env()), null);
  });
  it('errors: invalid request, unknown method, unknown tool', () => {
    assert.equal(handleMessage(null, env()).error.code, -32600);
    assert.equal(handleMessage({ jsonrpc: '1.0', method: 'x' }, env()).error.code, -32600);
    assert.equal(handleMessage({ jsonrpc: '2.0', id: 1, method: 'nope' }, env()).error.code, -32601);
    assert.equal(call('rm_rf', {}).error.code, -32602);
  });
  it('tools return text; bad arguments are tool errors, not crashes', () => {
    assert.match(call('flakeproof_summary', {}).result.content[0].text, /t::flip/);
    assert.equal(call('flakeproof_summary', { limit: 0 }).result.isError, true);
    assert.match(call('flakeproof_explain', { test: 't::flip' }).result.content[0].text, /"id": "t::flip"/);
    assert.equal(call('flakeproof_explain', { test: 5 }).result.isError, true);
    assert.equal(call('flakeproof_explain', { test: 'nothing' }).result.isError, true);
    assert.equal(call('flakeproof_explain', null).result.isError, true);
    assert.equal(JSON.parse(call('flakeproof_near_timeouts', {}).result.content[0].text).length, 0);
    assert.equal(call('flakeproof_near_timeouts', { ratio: 5 }).result.isError, true);
    assert.deepEqual(JSON.parse(call('flakeproof_quarantine_list', {}).result.content[0].text), []);
    assert.deepEqual(JSON.parse(call('flakeproof_quarantine_cleanup_plan', {}).result.content[0].text), []);
  });
  it('tools never write: no quarantine/badge files appear', () => {
    call('flakeproof_quarantine_cleanup_plan', {});
    assert.deepEqual(fs.readdirSync(cwd).sort(), ['.flakeproof']);
  });
  it('serve: newline framing, batches, parse errors, oversize line, ends on EOF', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let got = '';
    output.on('data', (d) => { got += d; });
    const done = serve({ input, output, cwd, version: '1' });
    input.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n{bad json}\n');
    input.write('[{"jsonrpc":"2.0","id":2,"method":"ping"},{"jsonrpc":"2.0","method":"notifications/x"}]\n');
    input.write('x'.repeat(1100000));
    input.write('\n{"jsonrpc":"2.0","id":3,"method":"ping"}\n');
    input.end();
    await done;
    const lines = got.trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines[0].id, 1);
    assert.equal(lines[1].error.code, -32700);
    assert.ok(Array.isArray(lines[2]) && lines[2].length === 1);
    assert.equal(lines[3].error.message, 'Message too large');
    assert.equal(lines[4].id, 3);
  });
  it('cli mcp serves over injected streams', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let got = '';
    output.on('data', (d) => { got += d; });
    const p = cli(cwd, ['mcp'], { stdin: input, stdout: output });
    input.end('{"jsonrpc":"2.0","id":7,"method":"tools/list"}\n');
    assert.equal((await p).code, 0);
    assert.equal(JSON.parse(got).id, 7);
  });
});

describe('QA follow-ups', () => {
  it('CODEOWNERS: trailing single * does not own subdirectories; \\# is literal; last match wins', () => {
    const rules = parseCodeowners('docs/* @a\n\\#x.js @b\n');
    assert.deepEqual(ownersOf(rules, 'docs/a.md'), ['@a']);
    assert.deepEqual(ownersOf(rules, 'docs/sub/a.md'), []);
    assert.deepEqual(ownersOf(rules, '#x.js'), ['@b']);
  });
  it('badge: prototype-key colour falls back to gray', () => {
    assert.ok(!renderBadge({ label: 'a', message: 'b', color: 'constructor' }).includes('native code'));
  });
  it('explain output has no raw control characters', () => {
    assert.ok(!/\u001b/.test(renderExplain({ test: { id: 'a\u001b[31mb', status: 'flaky', flakeScore: 1, runs: 1, passed: 0, failed: 1, retriedPass: 0, skipped: 0, failRate: 1, failRateCI: [0, 1], signatures: [] }, quarantine: {}, advice: [], cooccurrence: { partners: [], targetFailRuns: 0 } })));
  });
});
