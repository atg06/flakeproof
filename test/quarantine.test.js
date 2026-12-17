import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadQuarantine, saveQuarantine, addEntry, removeEntry, isQuarantined, suggest } from '../src/quarantine.js';

describe('OZ-007 quarantine', () => {
  let root;
  before(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-q-')); });
  after(() => fs.rmSync(root, { recursive: true, force: true }));
  const NOW = new Date('2026-12-17T10:00:00Z');

  it('load: missing file -> empty quarantine', () => {
    assert.deepEqual(loadQuarantine(path.join(root, 'nope.json')), { version: 1, tests: [] });
  });
  it('load: corrupt JSON -> understandable error naming the file', () => {
    const f = path.join(root, 'bad.json');
    fs.writeFileSync(f, '{ "tests": [');
    assert.throws(() => loadQuarantine(f), (e) => /Invalid quarantine file/.test(e.message) && e.message.includes('bad.json'));
  });
  it('load: wrong shape / entry without id -> error', () => {
    const f = path.join(root, 'shape.json');
    fs.writeFileSync(f, '{"version":1}');
    assert.throws(() => loadQuarantine(f), /Invalid quarantine file/);
    fs.writeFileSync(f, '{"version":1,"tests":[{"reason":"x"}]}');
    assert.throws(() => loadQuarantine(f), /"id"/);
    fs.writeFileSync(f, '{"version":1,"tests":[{"id":"a","expires":"soon"}]}');
    assert.throws(() => loadQuarantine(f), /expires/);
  });
  it('save: sorted, 2-space, trailing newline, atomic (no tmp left), roundtrips', () => {
    const f = path.join(root, 'sub', 'q.json');
    let q = { version: 1, tests: [] };
    q = addEntry(q, { id: 'z::last', reason: 'r1' }, { now: NOW });
    q = addEntry(q, { id: 'a::first', reason: 'r2', owner: 'ali' }, { now: NOW, days: 30 });
    saveQuarantine(f, q);
    const text = fs.readFileSync(f, 'utf8');
    assert.ok(text.endsWith('}\n'));
    assert.ok(text.includes('\n  "tests": ['));
    assert.ok(text.indexOf('a::first') < text.indexOf('z::last'));
    assert.deepEqual(fs.readdirSync(path.dirname(f)), ['q.json']);
    const back = loadQuarantine(f);
    assert.equal(back.tests[0].id, 'a::first');
    assert.equal(back.tests[0].expires, '2027-01-16');
    assert.equal(back.tests[1].expires, null);
    saveQuarantine(f, back);
    assert.equal(fs.readFileSync(f, 'utf8'), text); // stable
  });
  it('addEntry: idempotent, updates by id, keeps added, does not mutate input', () => {
    const q0 = { version: 1, tests: [] };
    const q1 = addEntry(q0, { id: 't1', reason: 'a' }, { now: NOW });
    assert.equal(q0.tests.length, 0);
    const q2 = addEntry(q1, { id: 't1', reason: 'a' }, { now: new Date('2027-01-01T00:00:00Z') });
    assert.deepEqual(q2, q1);
    const q3 = addEntry(q2, { id: 't1', reason: 'b', owner: 'me' }, { now: NOW });
    assert.equal(q3.tests.length, 1);
    assert.equal(q3.tests[0].reason, 'b');
    assert.equal(q3.tests[0].owner, 'me');
    assert.equal(q3.tests[0].added, '2026-12-17');
    assert.throws(() => addEntry(q0, {}), /id/);
  });
  it('removeEntry: removes by id, no-op when absent', () => {
    let q = addEntry({ version: 1, tests: [] }, { id: 'x' }, { now: NOW });
    q = addEntry(q, { id: 'y' }, { now: NOW });
    const r = removeEntry(q, 'x');
    assert.deepEqual(r.tests.map((t) => t.id), ['y']);
    assert.deepEqual(removeEntry(r, 'nothing').tests.map((t) => t.id), ['y']);
    assert.equal(q.tests.length, 2);
  });
  it('isQuarantined: exact match and miss', () => {
    const q = addEntry({ version: 1, tests: [] }, { id: 'A::t', expires: null }, { now: NOW });
    const hit = isQuarantined(q, 'A::t', NOW);
    assert.equal(hit.quarantined, true);
    assert.equal(hit.expired, false);
    assert.equal(hit.entry.id, 'A::t');
    assert.deepEqual(isQuarantined(q, 'A::other', NOW), { quarantined: false, expired: false, entry: null });
  });
  it('isQuarantined: * prefix wildcard', () => {
    const q = addEntry({ version: 1, tests: [] }, { id: 'com.acme.Slow*' }, { now: NOW });
    assert.equal(isQuarantined(q, 'com.acme.SlowTest::a', NOW).quarantined, true);
    assert.equal(isQuarantined(q, 'com.acme.Fast::a', NOW).quarantined, false);
    const star = addEntry({ version: 1, tests: [] }, { id: '*' }, { now: NOW });
    assert.equal(isQuarantined(star, 'anything', NOW).quarantined, false); // bare * is not a catch-all
  });
  it('isQuarantined: expiry is valid through end of day UTC', () => {
    const q = addEntry({ version: 1, tests: [] }, { id: 'e', expires: '2026-12-17' }, { now: NOW });
    assert.equal(isQuarantined(q, 'e', new Date('2026-12-17T23:59:59.999Z')).quarantined, true);
    const after = isQuarantined(q, 'e', new Date('2026-12-18T00:00:00.000Z'));
    assert.equal(after.quarantined, false);
    assert.equal(after.expired, true);
    assert.equal(after.entry.id, 'e');
    // number / ISO string accepted
    assert.equal(isQuarantined(q, 'e', Date.parse('2026-12-17T12:00:00Z')).quarantined, true);
    assert.equal(isQuarantined(q, 'e', '2027-01-01T00:00:00Z').expired, true);
  });
  it('isQuarantined: a valid entry wins over an expired one that also matches', () => {
    let q = addEntry({ version: 1, tests: [] }, { id: 'p*', expires: '2020-01-01' }, { now: NOW });
    q = addEntry(q, { id: 'p1', expires: null }, { now: NOW });
    assert.equal(isQuarantined(q, 'p1', NOW).quarantined, true);
    assert.equal(isQuarantined(q, 'p2', NOW).expired, true);
  });
  it('suggest: flaky + score threshold + not already quarantined', () => {
    const stats = [
      { id: 'a', status: 'flaky', flakeScore: 80, failRate: 0.4, runs: 10 },
      { id: 'b', status: 'flaky', flakeScore: 20, failRate: 0.1, runs: 10 },
      { id: 'c', status: 'broken', flakeScore: 90, failRate: 1, runs: 10 },
      { id: 'd', status: 'flaky', flakeScore: 50, failRate: 0.2, runs: 10 },
      { id: 'e', status: 'flaky', flakeScore: 60, failRate: 0.3, runs: 10 },
    ];
    const q = addEntry({ version: 1, tests: [] }, { id: 'd' }, { now: NOW });
    const s = suggest({ tests: stats }, { minScore: 30, quarantine: q, now: NOW, days: 14 });
    assert.deepEqual(s.map((x) => x.id), ['a', 'e']);
    assert.equal(s[0].added, '2026-12-17');
    assert.equal(s[0].expires, '2026-12-31');
    assert.match(s[0].reason, /80/);
    assert.deepEqual(suggest(stats, { now: NOW }).map((x) => x.id), ['a', 'e', 'd']); // default minScore 30, array input
    // expired quarantine does not suppress suggestion
    const exp = addEntry({ version: 1, tests: [] }, { id: 'a', expires: '2020-01-01' }, { now: NOW });
    assert.ok(suggest(stats, { quarantine: exp, now: NOW }).some((x) => x.id === 'a'));
  });
});
