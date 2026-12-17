import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { normalizeMessage, clusterFailures, HINT_ADVICE, detectHint } from '../src/analyze/cluster.js';

describe('OZ-005 clustering', () => {
  describe('normalizeMessage', () => {
    it('handles null/empty', () => {
      assert.equal(normalizeMessage(null), '');
      assert.equal(normalizeMessage(undefined), '');
      assert.equal(normalizeMessage('   '), '');
    });
    it('replaces uuids', () => {
      assert.equal(normalizeMessage('user 123e4567-e89b-12d3-a456-426614174000 missing'), 'user <uuid> missing');
    });
    it('replaces iso dates and times', () => {
      assert.equal(normalizeMessage('at 2026-12-17T10:11:12.345Z boom'), 'at <ts> boom');
      assert.equal(normalizeMessage('on 2026-12-17 boom'), 'on <ts> boom');
      assert.equal(normalizeMessage('at 10:11:12 boom'), 'at <time> boom');
    });
    it('replaces ports', () => {
      assert.equal(normalizeMessage('connect ECONNREFUSED 127.0.0.1:54321'), 'connect ECONNREFUSED <ip>:<n>');
      assert.equal(normalizeMessage('listen localhost:8080'), 'listen localhost:<n>');
    });
    it('replaces absolute posix, windows and quoted temp paths', () => {
      assert.equal(normalizeMessage('ENOENT /var/folders/ab/T/x1/file.txt not found'), 'ENOENT <path> not found');
      assert.equal(normalizeMessage('cannot open C:\\Users\\me\\AppData\\Local\\Temp\\a.txt now'), 'cannot open <path> now');
      assert.equal(normalizeMessage("missing 'relative/tmp/abc123/out.log' here"), 'missing <path> here');
      assert.equal(normalizeMessage('missing "/home/me/my dir/a.txt" here'), 'missing <path> here');
    });
    it('keeps URLs intact (not treated as absolute paths)', () => {
      assert.equal(normalizeMessage('GET https://example.com/api/users failed'), 'GET https://example.com/api/users failed');
    });
    it('replaces hex and memory addresses', () => {
      assert.equal(normalizeMessage('ptr 0x7ffd1234abcd bad'), 'ptr <hex> bad');
      assert.equal(normalizeMessage('Object@1a2b3c4d dead'), 'Object@<hex> dead');
      assert.equal(normalizeMessage('commit a1b2c3d4e5 broke'), 'commit <hex> broke');
    });
    it('replaces numbers but keeps identifiers', () => {
      assert.equal(normalizeMessage('Timeout of 5000ms exceeded after 3 retries'), 'Timeout of <n>ms exceeded after <n> retries');
      assert.equal(normalizeMessage('expected 1.5 got 2'), 'expected <n> got <n>');
      assert.equal(normalizeMessage('utf8 sha256 mismatch'), 'utf8 sha256 mismatch');
    });
    it('collapses whitespace and trims to 300 chars', () => {
      assert.equal(normalizeMessage('  a \n\t b   c '), 'a b c');
      assert.equal(normalizeMessage('x'.repeat(1000)).length, 300);
    });
  });

  describe('clusterFailures', () => {
    it('merges the same root cause with different numbers into one signature', () => {
      const sigs = clusterFailures([
        'Timeout of 5000ms exceeded for request 17',
        'Timeout of 5001ms exceeded for request 99',
        { message: 'Timeout of 4999ms exceeded for request 3' },
        'Expected 1 to equal 2',
      ]);
      assert.equal(sigs.length, 2);
      assert.equal(sigs[0].count, 3);
      assert.equal(sigs[0].normalized, 'Timeout of <n>ms exceeded for request <n>');
      assert.equal(sigs[0].sample, 'Timeout of 5000ms exceeded for request 17');
      assert.equal(sigs[1].count, 1);
    });
    it('computes fingerprint as first 10 hex of sha1(normalized)', () => {
      const [s] = clusterFailures(['boom 42']);
      assert.equal(s.normalized, 'boom <n>');
      assert.equal(s.fingerprint, createHash('sha1').update('boom <n>').digest('hex').slice(0, 10));
      assert.match(s.fingerprint, /^[0-9a-f]{10}$/);
    });
    it('sorts by count desc and handles empty / missing messages', () => {
      const sigs = clusterFailures(['a', 'b', 'b', 'b', null, { message: null, details: '\nfirst line\nsecond' }, { message: '' }]);
      assert.equal(sigs[0].normalized, 'b');
      assert.equal(sigs[0].count, 3);
      const nm = sigs.find((s) => s.normalized === '(no message)');
      assert.equal(nm.count, 2);
      assert.ok(sigs.find((s) => s.normalized === 'first line second' || s.sample === 'first line'));
    });
    it('returns [] for empty input', () => {
      assert.deepEqual(clusterFailures([]), []);
      assert.deepEqual(clusterFailures(undefined), []);
    });
  });

  describe('hints', () => {
    const cases = {
      timeout: 'Timeout of 5000ms exceeded',
      'async-race': 'state not yet updated, race with flush',
      network: 'connect ECONNREFUSED 127.0.0.1:3000',
      'time-dependent': 'expected Date to be before midnight in timezone UTC',
      randomness: 'failed with random seed 4242',
      'resource-leak': 'listen EADDRINUSE: address already in use :::3000',
      'order-dependent': 'state leaked from previous test',
      'external-service': 'Request failed with status 503 Service Unavailable',
    };
    for (const [hint, msg] of Object.entries(cases)) {
      it(`detects ${hint}`, () => {
        assert.equal(clusterFailures([msg])[0].hint, hint);
        assert.equal(detectHint(msg), hint);
      });
    }
    it('has advice for every hint', () => {
      assert.deepEqual(Object.keys(HINT_ADVICE).sort(), Object.keys(cases).sort());
      for (const v of Object.values(HINT_ADVICE)) assert.ok(typeof v === 'string' && v.length > 10);
    });
    it('covers extra keywords', () => {
      assert.equal(detectHint('socket hang up'), 'network');
      assert.equal(detectHint('too many open files, EMFILE'), 'resource-leak');
      assert.equal(detectHint('rate limit hit (429)'), 'external-service');
      assert.equal(detectHint('deadlock detected'), 'async-race');
      assert.equal(detectHint('DST transition'), 'time-dependent');
      assert.equal(detectHint('shuffle order broke'), 'randomness');
      assert.equal(detectHint('operation timed out'), 'timeout');
    });
    it('returns null when nothing matches', () => {
      assert.equal(clusterFailures(['expected 1 to equal 2'])[0].hint, null);
      assert.equal(detectHint('validate updated'), null);
    });
  });
});
