// OZ-001 — tests for src/parsers/junit.js
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseJUnit, parseJUnitFile } from '../src/parsers/junit.js';

const FIX = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'junit');
const load = (n) => parseJUnitFile(join(FIX, n));
const byName = (res, name) => {
  const c = res.cases.find((x) => x.name === name);
  assert.ok(c, `case ${name} not found`);
  return c;
};

describe('OZ-001 junit parser', () => {
  describe('contract', () => {
    it('every fixture parses and every case obeys the TestCase shape', () => {
      const files = readdirSync(FIX).filter((f) => f.endsWith('.xml'));
      assert.ok(files.length >= 13);
      for (const f of files) {
        const { cases, warnings } = load(f);
        assert.ok(Array.isArray(warnings));
        assert.ok(cases.length > 0, f);
        for (const c of cases) {
          assert.equal(typeof c.id, 'string');
          // OZ-001 id rule: classname::name; generic classname ("test"/empty) -> suite path; classname == name -> name
          if (c.classname && c.classname !== c.name && c.classname !== 'test') assert.equal(c.id, `${c.classname}::${c.name}`, f);
          else assert.ok(c.id === c.name || c.id.endsWith(`::${c.name}`), `${f}: ${c.id}`);
          assert.ok(['passed', 'failed', 'error', 'skipped'].includes(c.status), f);
          assert.ok(c.durationMs === null || (typeof c.durationMs === 'number' && c.durationMs >= 0));
          assert.ok(c.file === null || typeof c.file === 'string');
          assert.ok(c.message === null || typeof c.message === 'string');
          assert.ok(c.details === null || c.details.length <= 8000);
          assert.ok(Array.isArray(c.attempts));
          assert.equal(typeof c.suite, 'string');
        }
      }
    });
    it('id collapses whitespace and works without classname', () => {
      const { cases } = parseJUnit('<testsuite><testcase name="  a   b\n c "/><testcase classname=" x . y " name="n  1"/></testsuite>');
      assert.equal(cases[0].id, 'a b c');
      assert.equal(cases[0].classname, '');
      assert.equal(cases[1].id, 'x . y::n 1');
    });
    it('accepts <testsuite> root and <testsuites> root; Buffer input', () => {
      assert.equal(parseJUnit('<testsuite name="s"><testcase name="a"/></testsuite>').cases[0].suite, 's');
      assert.equal(parseJUnit(Buffer.from('<testsuites><testsuite name="s"><testcase name="a"/></testsuite></testsuites>')).cases.length, 1);
    });
    it('testcase without name and classname is skipped with a warning', () => {
      const r = parseJUnit('<testsuite><testcase/><testcase name="ok"/></testsuite>', { sourceName: 'x.xml' });
      assert.equal(r.cases.length, 1);
      assert.match(r.warnings[0], /x\.xml/);
    });
    it('empty suite yields a warning, not an error', () => {
      const r = parseJUnit('<testsuites/>');
      assert.deepEqual(r.cases, []);
      assert.equal(r.warnings.length, 1);
    });
    it('wrong root element throws Invalid JUnit XML', () => {
      assert.throws(() => parseJUnit('<html><body/></html>'), /^Error: Invalid JUnit XML/);
    });
  });

  describe('formats', () => {
    it('pytest (real --junitxml output): failure, error, skipped, properties', () => {
      const r = load('pytest-real.xml');
      assert.equal(r.cases.length, 6);
      assert.equal(byName(r, 'test_ok').status, 'passed');
      const f = byName(r, 'test_fail');
      assert.equal(f.status, 'failed');
      assert.equal(f.classname, 'test_sample');
      assert.equal(f.id, 'test_sample::test_fail');
      assert.match(f.message, /AssertionError/);
      assert.match(f.details, /test_sample\.py:\d+: AssertionError/);
      assert.match(f.details, /assert "a" \* 3 == "aab"/); // &gt;/&quot; decoded
      const e = byName(r, 'test_error');
      assert.equal(e.status, 'error');
      assert.match(e.message, /failed on setup with "RuntimeError: fixture exploded"/);
      const s = byName(r, 'test_skipped');
      assert.equal(s.status, 'skipped');
      assert.equal(byName(r, 'test_param[1]').status, 'passed');
      assert.equal(byName(r, 'test_param[2]').status, 'failed');
      assert.equal(r.cases[0].suite, 'pytest');
    });
    it('pytest synthetic rerun file: same id repeated', () => {
      const r = load('pytest-rerun.xml');
      assert.equal(r.cases.length, 2);
    });
    it('jest-junit', () => {
      const r = load('jest-junit.xml');
      assert.equal(r.cases.length, 4);
      const c = byName(r, 'Cart totals rounds & caps');
      assert.equal(c.status, 'failed');
      assert.equal(c.suite, 'Cart totals');
      assert.equal(c.message, 'Error: expect(received).toBe(expected) // Object.is equality');
      assert.match(c.details, /Object\.<anonymous>/);
      assert.equal(byName(r, 'Cart totals todo').status, 'skipped');
      assert.equal(byName(r, 'Login works').suite, 'Login');
      assert.equal(byName(r, 'Cart totals adds tax').durationMs, 4);
    });
    it('vitest', () => {
      const r = load('vitest.xml');
      assert.equal(r.cases.length, 3);
      const c = byName(r, 'sum > subtracts');
      assert.equal(c.status, 'failed');
      assert.equal(c.message, 'expected 1 to be 2 // Object.is equality');
      assert.equal(c.file, null);
      assert.equal(byName(r, 'sum > later').status, 'skipped');
    });
    it('go-junit-report (properties, subtests, numeric char refs)', () => {
      const r = load('go-junit-report.xml');
      assert.equal(r.cases.length, 4);
      const c = byName(r, 'TestExpire');
      assert.equal(c.status, 'failed');
      assert.equal(c.message, 'Failed');
      assert.match(c.details, /got value "x"\n--- FAIL: TestExpire/);
      assert.equal(byName(r, 'TestGet/miss').id, 'github.com/acme/app/pkg/cache::TestGet/miss');
      assert.equal(byName(r, 'TestSkipMe').status, 'skipped');
    });
    it('Maven Surefire: flakyFailure/flakyError/rerunFailure/rerunError/system-out', () => {
      const r = load('surefire-flaky.xml');
      assert.equal(r.cases.length, 5);
      const flaky = byName(r, 'testAsync');
      assert.equal(flaky.status, 'passed');
      assert.deepEqual(flaky.attempts.map((a) => a.status), ['failed', 'error']);
      assert.equal(flaky.attempts[0].message, 'expected:<1> but was:<0>');
      assert.match(flaky.attempts[0].details, /OrderServiceTest\.java:55/);
      assert.equal(flaky.attempts[1].message, 'connect timed out');
      assert.equal(flaky.details, null); // system-out is not a failure body
      const hard = byName(r, 'testHard');
      assert.equal(hard.status, 'failed');
      assert.equal(hard.message, 'nope');
      assert.deepEqual(hard.attempts.map((a) => a.status), ['failed', 'error']);
      assert.equal(byName(r, 'testCrash').status, 'error');
      assert.equal(byName(r, 'testSkipped').status, 'skipped');
      assert.equal(byName(r, 'testPlace').attempts.length, 0);
    });
    it('Gradle', () => {
      const r = load('gradle.xml');
      assert.equal(r.cases.length, 3);
      assert.equal(byName(r, 'divides()').status, 'failed');
      assert.match(byName(r, 'divides()').message, /expected: <2> but was: <3>/);
      assert.equal(byName(r, 'ignored()').status, 'skipped');
      assert.equal(byName(r, 'adds()').suite, 'com.acme.CalcTest');
    });
    it('PHPUnit: nested testsuites, file attr from testcase and from suite', () => {
      const r = load('phpunit-nested.xml');
      assert.equal(r.cases.length, 4);
      const add = byName(r, 'testAdd');
      assert.equal(add.file, '/srv/app/tests/MoneyTest.php');
      assert.equal(add.suite, 'App\\Tests\\MoneyTest');
      assert.equal(add.id, 'App.Tests.MoneyTest::testAdd');
      assert.equal(byName(r, 'testRound').status, 'failed');
      assert.equal(byName(r, 'testRound').message, 'App\\Tests\\MoneyTest::testRound');
      assert.equal(byName(r, 'testLater').status, 'skipped');
      const api = byName(r, 'testApi'); // no file on testcase -> suite file
      assert.equal(api.status, 'error');
      assert.equal(api.file, '/srv/app/tests/Feature/ApiTest.php');
      assert.equal(api.suite, 'Feature');
    });
    it('node --test --test-reporter=junit (real output)', () => {
      const r = load('node-test-real.xml');
      assert.ok(r.cases.length >= 5);
      const adds = byName(r, 'adds');
      assert.equal(adds.status, 'passed');
      assert.equal(adds.suite, 'math');
      assert.equal(byName(r, 'fails').status, 'failed');
      assert.equal(byName(r, 'fails').message, '2 == 3');
      assert.equal(byName(r, 'skips').status, 'skipped');
      const th = byName(r, 'throws');
      assert.equal(th.status, 'failed');
      assert.match(th.details, /kaboom <&> "q"/);
      assert.equal(byName(r, 'top level').status, 'passed');
    });
    it('dotnet JunitXml logger: comma decimals, CDATA, numeric refs in attrs', () => {
      const r = load('dotnet-junitxml.xml');
      assert.equal(r.cases.length, 3);
      assert.equal(byName(r, 'Total_IsSum').durationMs, 15);
      const c = byName(r, 'Discount_Applies');
      assert.equal(c.durationMs, 120);
      assert.equal(c.status, 'failed');
      assert.equal(c.message, 'Assert.Equal() Failure\nExpected: 9\nActual:   10');
      assert.match(c.details, /C:\\src\\CartTests\.cs:line 33/);
    });
    it('BOM file is parsed (parseJUnitFile) and BOM string is parsed (parseJUnit)', () => {
      const r = load('bom.xml');
      assert.equal(r.cases.length, 2);
      assert.equal(byName(r, 'bad').status, 'failed');
      const raw = '\uFEFF<?xml version="1.0"?><testsuite><testcase name="a"/></testsuite>';
      assert.equal(parseJUnit(raw).cases.length, 1);
    });
    it('UTF-16LE file with BOM', () => {
      const dir = mkdtempSync(join(tmpdir(), 'fp-'));
      const p = join(dir, 'u16.xml');
      const xml = '<?xml version="1.0" encoding="UTF-16"?><testsuite><testcase name="ü"/></testsuite>';
      writeFileSync(p, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, 'utf16le')]));
      assert.equal(parseJUnitFile(p).cases[0].name, 'ü');
    });
    it('CDATA stack trace stays raw (no entity decoding inside CDATA), empty message falls back to first body line', () => {
      const r = load('cdata-stacktrace.xml');
      const c = r.cases[0];
      assert.equal(c.name, 'parses angle <brackets>');
      assert.equal(c.message, 'Error: Unexpected token < in JSON at position 0');
      assert.match(c.details, /at parse \(a & b\.js:1:1\) &amp; literal text kept raw in CDATA/);
      assert.match(c.details, /<anonymous>/);
    });
  });

  describe('merge rule (same id in one file)', () => {
    it('pytest-rerunfailures style: fail, fail, pass -> passed with 2 attempts', () => {
      const c = load('pytest-rerun.xml').cases.find((x) => x.name === 'test_fetch');
      assert.equal(c.status, 'passed');
      assert.equal(c.attempts.length, 2);
      assert.deepEqual(c.attempts.map((a) => a.status), ['failed', 'failed']);
      assert.equal(c.attempts[0].message, 'TimeoutError: timed out');
      assert.match(c.attempts[0].details, /tests\/test_net\.py/);
      assert.equal(c.attempts[1].message, 'TimeoutError: timed out again');
      assert.equal(c.durationMs, 150);
      assert.equal(c.message, null);
    });
    it('last occurrence wins when it fails; earlier failure goes to attempts', () => {
      const c = load('pytest-rerun.xml').cases.find((x) => x.name === 'test_always_bad');
      assert.equal(c.status, 'failed');
      assert.equal(c.message, 'boom 2');
      assert.deepEqual(c.attempts.map((a) => a.message), ['boom']);
    });
    it('earlier passes are not attempts; error then pass; order preserved; across nested suites', () => {
      const xml = `<testsuites>
        <testsuite name="A"><testcase classname="k" name="t"><error message="e1"/></testcase><testcase classname="k" name="other"/></testsuite>
        <testsuite name="B"><testcase classname="k" name="t"/><testcase classname="k" name="t"><skipped/></testcase><testcase classname="k" name="p"/><testcase classname="k" name="p"><failure message="late"/></testcase></testsuite>
      </testsuites>`;
      const { cases } = parseJUnit(xml);
      assert.deepEqual(cases.map((c) => c.id), ['k::t', 'k::other', 'k::p']);
      const t = cases[0];
      assert.equal(t.status, 'skipped');
      assert.deepEqual(t.attempts.map((a) => [a.status, a.message]), [['error', 'e1']]);
      assert.equal(cases[2].status, 'failed');
      assert.equal(cases[2].attempts.length, 0);
    });
    it('keeps tool-reported attempts from each occurrence', () => {
      const xml = `<testsuite><testcase classname="a" name="b"><flakyFailure message="x"/></testcase><testcase classname="a" name="b"><rerunError message="y"/><failure message="z"/></testcase></testsuite>`;
      const c = parseJUnit(xml).cases[0];
      assert.equal(c.status, 'failed');
      assert.deepEqual(c.attempts.map((a) => [a.status, a.message]), [['failed', 'x'], ['error', 'y']]);
    });
  });

  describe('durationMs', () => {
    it('converts seconds, comma decimals, thousands, h:m:s; invalid -> null', () => {
      const r = load('times.xml');
      const d = Object.fromEntries(r.cases.map((c) => [c.name, c.durationMs]));
      assert.deepEqual(d, {
        no_time: null,
        comma: 1234,
        seconds: 2500,
        thousands: 1234500,
        garbage: null,
        hms: 62500,
        empty: null,
        negative: null,
      });
    });
    it('sub-millisecond precision survives and no float noise', () => {
      const { cases } = parseJUnit('<testsuite><testcase name="a" time="0.000493"/><testcase name="b" time="0.1"/><testcase name="c" time="1.005"/></testsuite>');
      assert.deepEqual(cases.map((c) => c.durationMs), [0.493, 100, 1005]);
    });
  });

  describe('details truncation', () => {
    it('truncates to 8000 chars, keeps short bodies intact', () => {
      const big = 'x'.repeat(20000);
      const { cases } = parseJUnit(`<testsuite><testcase name="a"><failure message="m">${big}</failure></testcase><testcase name="b"><failure message="m">short</failure></testcase></testsuite>`);
      assert.equal(cases[0].details.length, 8000);
      assert.equal(cases[1].details, 'short');
    });
    it('truncates attempt details too, and CDATA bodies', () => {
      const big = 'y'.repeat(9000);
      const { cases } = parseJUnit(`<testsuite><testcase name="a"><rerunFailure message="m"><stackTrace><![CDATA[${big}]]></stackTrace></rerunFailure><failure><![CDATA[${big}]]></failure></testcase></testsuite>`);
      assert.equal(cases[0].details.length, 8000);
      assert.equal(cases[0].attempts[0].details.length, 8000);
    });
  });

  describe('entity handling and security', () => {
    it('decodes the 5 builtin entities and numeric refs exactly once', () => {
      const { cases } = parseJUnit('<testsuite><testcase name="&lt;a&gt; &amp;amp; &quot;q&quot; &apos;s&apos; &#65;&#x42; &#xD800; &unknown;"/></testsuite>');
      assert.equal(cases[0].name, '<a> &amp; "q" \'s\' AB &#xD800; &unknown;');
    });
    it('billion laughs finishes in < 1s and is not expanded', () => {
      let bomb = '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol">';
      for (let i = 1; i <= 9; i++) bomb += `<!ENTITY lol${i} "${`&lol${i - 1};`.repeat(10).replace('&lol0;', '&lol;')}">`;
      bomb += ']><testsuite name="&lol9;"><testcase classname="&lol9;" name="n"><failure message="&lol9;">&lol9;</failure></testcase></testsuite>';
      const t = process.hrtime.bigint();
      const { cases } = parseJUnit(bomb);
      const ms = Number(process.hrtime.bigint() - t) / 1e6;
      assert.ok(ms < 1000, `took ${ms}ms`);
      assert.equal(cases.length, 1);
      assert.ok(cases[0].message.length < 100);
      assert.equal(cases[0].message, '&lol9;');
    });
    it('quadratic blowup (huge entity reused many times) is not expanded', () => {
      const big = 'A'.repeat(50000);
      const refs = '&a;'.repeat(20000);
      const xml = `<!DOCTYPE x [<!ENTITY a "${big}">]><testsuite><testcase name="n"><failure>${refs}</failure></testcase></testsuite>`;
      const t = process.hrtime.bigint();
      const { cases } = parseJUnit(xml);
      assert.ok(Number(process.hrtime.bigint() - t) / 1e6 < 1000);
      assert.equal(cases[0].details.length, 8000);
      assert.ok(!cases[0].details.includes('AAAA'));
    });
    it('external entities (file:// and http://) are not resolved', () => {
      const xml = `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY xxe SYSTEM "file:///etc/passwd"><!ENTITY rem SYSTEM "http://127.0.0.1:1/x">]>
        <testsuite name="&xxe;"><testcase name="t"><failure message="&xxe;">&xxe; &rem;</failure></testcase></testsuite>`;
      const { cases } = parseJUnit(xml);
      assert.equal(cases[0].suite, '&xxe;');
      assert.equal(cases[0].message, '&xxe;');
      assert.ok(!/root:/.test(JSON.stringify(cases)));
    });
    it('parameter entities and internal subset junk do not break or leak', () => {
      const xml = `<!DOCTYPE r [<!ENTITY % p SYSTEM "file:///etc/hostname"> %p;]><testsuite><testcase name="t"/></testsuite>`;
      assert.equal(parseJUnit(xml).cases.length, 1);
    });
    it('unterminated DOCTYPE is rejected as Invalid JUnit XML', () => {
      assert.throws(() => parseJUnit('<!DOCTYPE r [<!ENTITY a "b"><testsuite/>'), /^Error: Invalid JUnit XML/);
    });
    it('deeply nested documents are rejected with Invalid JUnit XML, not a stack overflow', () => {
      const n = 20000;
      const xml = '<testsuites>' + '<testsuite>'.repeat(n) + '</testsuite>'.repeat(n) + '</testsuites>';
      assert.throws(() => parseJUnit(xml), /^Error: Invalid JUnit XML/);
    });
    it('large report (20k cases) parses quickly', () => {
      let s = '<testsuite name="big">';
      for (let i = 0; i < 20000; i++) s += `<testcase classname="c${i % 50}" name="t${i}" time="0.01">${i % 97 === 0 ? '<failure message="m">d</failure>' : ''}</testcase>`;
      s += '</testsuite>';
      const t = Date.now();
      const { cases } = parseJUnit(s);
      assert.equal(cases.length, 20000);
      assert.ok(Date.now() - t < 5000);
    });
  });

  describe('malformed input', () => {
    const bad = {
      empty: '',
      whitespace: '   \n ',
      'plain text': 'hello',
      'unclosed tag': '<testsuite><testcase name="a">',
      'mismatched tags': '<testsuite><testcase name="a"></testsuite></testcase>',
      'attribute without quotes': '<testsuite><testcase name=a/></testsuite>',
      'duplicate attribute': '<testsuite><testcase name="a" name="b"/></testsuite>',
      'trailing garbage': '<testsuite/>garbage',
      truncated: '<testsuite name="x"><testcase name="a" time="1.0"><failure message="boo',
    };
    for (const [label, xml] of Object.entries(bad)) {
      it(`throws "Invalid JUnit XML" for ${label}`, () => {
        assert.throws(() => parseJUnit(xml), (e) => e instanceof Error && e.message.startsWith('Invalid JUnit XML'));
      });
    }
    it('non-string input throws', () => {
      assert.throws(() => parseJUnit(null), /^Error: Invalid JUnit XML/);
      assert.throws(() => parseJUnit(42), /^Error: Invalid JUnit XML/);
    });
    it('sourceName appears in the error message', () => {
      assert.throws(() => parseJUnit('<a>', { sourceName: 'reports/x.xml' }), /^Error: Invalid JUnit XML \(reports\/x\.xml\)/);
    });
    it('parseJUnitFile: bad file includes path, missing file throws ENOENT', () => {
      const dir = mkdtempSync(join(tmpdir(), 'fp-'));
      const p = join(dir, 'bad.xml');
      writeFileSync(p, '<testsuite>');
      assert.throws(() => parseJUnitFile(p), (e) => e.message.startsWith('Invalid JUnit XML') && e.message.includes('bad.xml'));
      assert.throws(() => parseJUnitFile(join(dir, 'nope.xml')), (e) => e.code === 'ENOENT');
    });
  });
});
