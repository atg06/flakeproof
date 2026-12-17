import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { render as terminal } from '../src/report/terminal.js';
import { render as markdown } from '../src/report/markdown.js';
import { render as json } from '../src/report/json.js';
import { render as html } from '../src/report/html.js';
import { fakeStats, fakeQuarantine, NOW } from './helpers/fake-stats.js';

const opts = () => ({ quarantine: fakeQuarantine(), now: NOW, top: 20 });
const LOCK = '\u{1F512}';

describe('OZ-006 reports', () => {
  it('terminal: no color when color=false / NO_COLOR / non-TTY, truncates, shows quarantine', () => {
    const out = terminal(fakeStats(), { ...opts(), color: false });
    assert.ok(!out.includes('\u001b['));
    assert.match(out, /Flaky tests \(4\)/);
    assert.match(out, /Broken tests \(1\)/);
    assert.match(out, /\[quarantined\]/);
    assert.match(out, /\[quarantine expired\]/); // com.acme.* expired
    const prev = process.env.NO_COLOR; process.env.NO_COLOR = '1';
    try { assert.ok(!terminal(fakeStats(), opts()).includes('\u001b[')); } finally { if (prev === undefined) delete process.env.NO_COLOR; else process.env.NO_COLOR = prev; }
    assert.ok(!terminal(fakeStats(), opts()).includes('\u001b[')); // test runner stdout is not a TTY
    assert.ok(terminal(fakeStats(), { ...opts(), color: true }).includes('\u001b['));
  });

  it('terminal: long ids are truncated and top limits rows', () => {
    const d = fakeStats(); d.tests[0].id = 'x'.repeat(200);
    const out = terminal(d, { ...opts(), color: false, top: 2 });
    assert.ok(!out.includes('x'.repeat(100)));
    assert.match(out, /\.\.\./);
    assert.match(out, /and 2 more/);
  });

  it('terminal/markdown/html: empty state message', () => {
    const d = { tests: [], summary: { runs: 7, tests: 0, flaky: 0, broken: 0, stable: 0, skipped: 0, insufficient: 0, commits: 0, from: null, to: null } };
    assert.match(terminal(d, { color: false }), /No flaky tests found in 7 runs/);
    assert.match(markdown(d, {}), /No flaky tests found in 7 runs/);
    assert.match(html(d, {}), /No flaky tests found in 7 runs/);
    assert.equal(JSON.parse(json(d, { now: NOW })).tests.length, 0);
  });

  it('markdown: summary table, details, lock only for active quarantine', () => {
    const md = markdown(fakeStats(), opts());
    assert.match(md, /\| Runs \| Tests \| Flaky/);
    assert.match(md, /<details>/);
    const legacy = md.split('\n').find((l) => l.includes('old export is quarantined'));
    assert.ok(legacy.includes(LOCK));
    const order = md.split('\n').find((l) => l.includes('OrderTest'));
    assert.ok(!order.includes(LOCK)); // expired
    const cart = md.split('\n').find((l) => l.includes('applies discount'));
    assert.ok(!cart.includes(LOCK));
    assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(md.replaceAll(LOCK, '')));
  });

  it('markdown: pipes and html in ids are neutralized', () => {
    const d = fakeStats(); d.tests[0].signatures[0].hint = 'a|b<x>';
    const md = markdown(d, opts());
    assert.ok(!md.includes('<x>'));
  });

  it('json: stable, sorted, deterministic, null quarantine ok', () => {
    const a = json(fakeStats(), opts());
    const shuffled = fakeStats(); shuffled.tests.reverse();
    assert.equal(json(shuffled, opts()), a);
    const p = JSON.parse(a);
    assert.equal(p.version, 1);
    assert.equal(p.generatedAt, NOW.toISOString());
    assert.equal(p.tests[0].status, 'flaky');
    assert.ok(p.tests[0].flakeScore >= p.tests[1].flakeScore);
    assert.deepEqual(Object.keys(p), ['generatedAt', 'summary', 'tests', 'version']);
    assert.doesNotThrow(() => json(fakeStats(), { quarantine: null, now: NOW }));
  });

  it('html: self-contained with no external references', () => {
    const out = html(fakeStats(), { ...opts(), hintAdvice: { network: 'Mock the network.' } });
    assert.match(out, /^<!doctype html>/i);
    assert.ok(!/https?:\/\//i.test(out));
    assert.ok(!/\ssrc\s*=/i.test(out));
    assert.ok(!/<link\b/i.test(out));
    assert.ok(!/@import|url\(/i.test(out));
    assert.match(out, /prefers-color-scheme:dark/);
    assert.match(out, /id="st"/);
    assert.match(out, /id="q"/);
    assert.match(out, /class="passed"/);
    assert.match(out, /class="failed"/);
    assert.match(out, /class="retried"/);
    assert.match(out, /class="skipped"/);
    assert.match(out, /Mock the network\./);
    assert.match(out, /<details>/);
    assert.match(out, /quarantined/);
  });

  it('html: XSS payloads in test names, messages, files, quarantine are escaped', () => {
    const evil = '</script><img src=x onerror=alert(1)>';
    const d = fakeStats();
    d.tests[0].id = evil + '::t';
    d.tests[0].file = '"><svg onload=alert(2)>';
    d.tests[0].signatures[0].sample = evil;
    d.tests[0].signatures[0].normalized = evil + "'\"`";
    d.tests[0].signatures[0].hint = '<b>hint</b>';
    d.tests[0].timeline[0].commit = evil;
    d.summary.from = evil; d.summary.to = evil;
    const q = { version: 1, tests: [{ id: evil + '*', reason: evil, expires: null, owner: evil, issue: evil }] };
    const out = html(d, { quarantine: q, now: NOW, hintAdvice: { '<b>hint</b>': evil } });
    assert.ok(!out.includes('<img'));
    assert.ok(!out.includes('<svg'));
    assert.ok(!out.includes('<b>hint'));
    assert.equal(out.split('</script>').length - 1, 2, 'only the two real script closers');
    assert.equal((out.match(/<script/g) || []).length, 2);
    // embedded JSON is parseable and contains no raw '<'
    const m = out.match(/<script type="application\/json" id="fp-data">([\s\S]*?)<\/script>/);
    assert.ok(m);
    assert.ok(!m[1].includes('<'));
    const data = JSON.parse(m[1]);
    assert.equal(data.summary.from, evil); // round-trips through \u003c
    // no unescaped attribute breakout
    const noAttrValues = out.replace(/"[^"<>]*"/g, '""');
    assert.ok(!/<[a-z][^>]*\son\w+=/i.test(noAttrValues));
  });

  it('html: sort and filter hooks exist per row', () => {
    const out = html(fakeStats(), opts());
    assert.equal((out.match(/class="row"/g) || []).length, 9);
    assert.match(out, /data-status="flaky"/);
    assert.match(out, /data-k="score"/);
  });
});
