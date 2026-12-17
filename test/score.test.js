import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyze, wilson, binaryEntropy } from '../src/analyze/score.js';

let seq = 0;
const T0 = Date.parse('2026-12-01T00:00:00Z');
const at = (i) => new Date(T0 + i * 60000).toISOString();
const kase = (id, status, extra = {}) => ({ id, file: null, status, durationMs: null, message: status === 'failed' || status === 'error' ? 'boom' : null, details: null, attempts: 0, attemptMessages: [], ...extra });
const run = (i, commit, cases) => ({ v: 1, runId: `r${seq++}`, at: at(i), commit, branch: null, label: null, sources: [], cases });
const one = (runs, id = 't', opts) => analyze(runs, opts).tests.find((t) => t.id === id);

describe('OZ-004 scoring', () => {
  it('flaky: same commit with mixed results', () => {
    const t = one([
      run(0, 'A', [kase('t', 'passed')]),
      run(1, 'A', [kase('t', 'failed')]),
      run(2, 'B', [kase('t', 'passed')]),
    ]);
    assert.equal(t.status, 'flaky');
    assert.equal(t.sameCommitMixed, true);
    assert.equal(t.flips, 2);
    assert.equal(t.runs, 3);
    assert.equal(t.failed, 1);
    assert.ok(t.flakeScore > 0);
  });

  it('flaky: retriedPass even in a single run, with attempt messages clustered', () => {
    const t = one([run(0, 'A', [kase('t', 'passed', { attempts: 2, attemptMessages: ['Timeout of 100ms exceeded', 'Timeout of 200ms exceeded'] })])]);
    assert.equal(t.status, 'flaky');
    assert.equal(t.retriedPass, 1);
    assert.equal(t.sameCommitMixed, true);
    assert.equal(t.timeline[0].status, 'retried');
    assert.equal(t.signatures.length, 1);
    assert.equal(t.signatures[0].count, 2);
    assert.equal(t.signatures[0].hint, 'timeout');
    assert.equal(t.flakeScore, 20); // only the retried term
  });

  it('flaky: commit null everywhere with >=2 flips', () => {
    const t = one([0, 1, 2].map((i) => run(i, null, [kase('t', i === 1 ? 'failed' : 'passed')])));
    assert.equal(t.status, 'flaky');
    assert.equal(t.flips, 2);
    assert.equal(t.sameCommitMixed, false);
  });

  it('flips with known distinct commits are a regression/fix, not flaky', () => {
    const t = one([
      run(0, 'A', [kase('t', 'passed')]),
      run(1, 'B', [kase('t', 'failed')]),
      run(2, 'C', [kase('t', 'passed')]),
    ]);
    assert.equal(t.flips, 2);
    assert.equal(t.status, 'stable');
    assert.equal(t.flakeScore, 0);
  });

  it('commit null with a single flip is not flaky', () => {
    const t = one([0, 1, 2].map((i) => run(i, null, [kase('t', i === 0 ? 'passed' : 'failed')])));
    assert.equal(t.flips, 1);
    assert.equal(t.status, 'stable');
  });

  it('broken: last 3 non-skipped all failed, error counts as failed', () => {
    const t = one([
      run(0, 'A', [kase('t', 'passed')]),
      run(1, 'B', [kase('t', 'failed')]),
      run(2, 'C', [kase('t', 'skipped')]),
      run(3, 'D', [kase('t', 'error')]),
      run(4, 'E', [kase('t', 'failed')]),
    ]);
    assert.equal(t.status, 'broken');
    assert.equal(t.failed, 3);
    assert.equal(t.skipped, 1);
    assert.equal(t.lastStatus, 'failed');
  });

  it('stable', () => {
    const t = one([0, 1, 2, 3].map((i) => run(i, `c${i}`, [kase('t', 'passed', { durationMs: 10 })])));
    assert.equal(t.status, 'stable');
    assert.equal(t.flakeScore, 0);
    assert.equal(t.failRate, 0);
    assert.deepEqual(t.signatures, []);
  });

  it('insufficient: fewer than minRuns and no signal; decided per minRuns option', () => {
    const runs = [0, 1].map((i) => run(i, `c${i}`, [kase('t', 'passed')]));
    assert.equal(one(runs).status, 'insufficient');
    assert.equal(one(runs, 't', { minRuns: 2 }).status, 'stable');
    const failing = [0, 1].map((i) => run(i, `c${i}`, [kase('t', 'failed')]));
    assert.equal(one(failing).status, 'insufficient'); // a single failing run never convicts
    assert.equal(one([run(0, 'A', [kase('t', 'failed')])]).status, 'insufficient');
  });

  it('skipped: every observation skipped', () => {
    const t = one([0, 1].map((i) => run(i, 'A', [kase('t', 'skipped')])));
    assert.equal(t.status, 'skipped');
    assert.equal(t.flakeScore, 0);
    assert.deepEqual(t.failRateCI, [0, 0]);
    assert.equal(t.failRate, 0);
  });

  it('orders runs by time (at), not by input order', () => {
    const runs = [
      run(2, null, [kase('t', 'passed')]),
      run(0, null, [kase('t', 'passed')]),
      run(1, null, [kase('t', 'failed')]),
    ];
    const t = one(runs);
    assert.equal(t.flips, 2);
    assert.equal(t.lastSeen, at(2));
    assert.deepEqual(t.timeline.map((x) => x.at), [at(0), at(1), at(2)]);
  });

  describe('Wilson and entropy', () => {
    it('Wilson bounds for 0/n and n/n', () => {
      assert.deepEqual(wilson(0, 10), [0, 0.2775]);
      assert.deepEqual(wilson(10, 10), [0.7225, 1]);
      assert.deepEqual(wilson(0, 0), [0, 0]);
      const [lo, hi] = wilson(5, 10);
      assert.ok(Math.abs(lo - 0.2366) < 1e-3 && Math.abs(hi - 0.7634) < 1e-3);
    });
    it('failRateCI reflects stats', () => {
      const t = one([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => run(i, `c${i}`, [kase('t', 'passed')])));
      assert.deepEqual(t.failRateCI, [0, 0.2775]);
      const b = one([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => run(i, `c${i}`, [kase('t', 'failed')])));
      assert.deepEqual(b.failRateCI, [0.7225, 1]);
    });
    it('binary entropy', () => {
      assert.equal(binaryEntropy(0), 0);
      assert.equal(binaryEntropy(1), 0);
      assert.equal(binaryEntropy(0.5), 1);
      assert.ok(Math.abs(binaryEntropy(0.25) - 0.8113) < 1e-3);
    });
    it('flakeScore formula: 50% fail rate, alternating, same commit => 80', () => {
      const t = one(['passed', 'failed', 'passed', 'failed'].map((s, i) => run(i, 'A', [kase('t', s)])));
      assert.equal(t.failRate, 0.5);
      assert.equal(t.flips, 3);
      assert.equal(t.flakeScore, 80); // 100 * (0.5*1 + 0.3*1 + 0)
    });
    it('flakeScore is capped at 100', () => {
      const t = one(['passed', 'failed', 'passed', 'failed'].map((s, i) => run(i, 'A', [kase('t', s, { attempts: s === 'passed' ? 1 : 0 })])));
      assert.equal(t.flakeScore, 100);
    });
  });

  it('duration stats: mean, nearest-rank p95, cv (population)', () => {
    const t = one([100, 200, 300, 400].map((d, i) => run(i, `c${i}`, [kase('t', 'passed', { durationMs: d })])));
    assert.equal(t.durationMs.mean, 250);
    assert.equal(t.durationMs.p95, 400);
    assert.ok(Math.abs(t.durationMs.cv - 0.4472) < 1e-3);
    const n = one([run(0, 'A', [kase('t', 'passed')])]);
    assert.deepEqual(n.durationMs, { mean: null, p95: null, cv: null });
  });

  it('timeline keeps only the last 50 observations', () => {
    const t = one(Array.from({ length: 60 }, (_, i) => run(i, `c${i}`, [kase('t', 'passed')])));
    assert.equal(t.timeline.length, 50);
    assert.equal(t.timeline[0].at, at(10));
    assert.equal(t.timeline[49].at, at(59));
    assert.equal(t.runs, 60);
  });

  it('signatures cluster failed observations by root cause, sorted by count', () => {
    const msgs = ['Timeout 100ms', 'Timeout 200ms', 'Timeout 300ms', 'Other 1'];
    const t = one(msgs.map((m, i) => run(i, 'A', [kase('t', i % 2 ? 'failed' : 'passed', { message: m })]))
      .concat([run(9, 'A', [kase('t', 'failed', { message: 'Timeout 7ms' })])]));
    assert.ok(t.signatures.length >= 1);
    for (let i = 1; i < t.signatures.length; i++) assert.ok(t.signatures[i - 1].count >= t.signatures[i].count);
  });

  it('sorts tests: status priority, then score desc, then id; summary counts', () => {
    const mk = (id, statuses, commit = 'A') => statuses.map((s, i) => ({ id, s, i, commit }));
    const defs = [
      ...mk('z-stable', ['passed', 'passed', 'passed']),
      ...mk('b-flaky-low', ['passed', 'failed', 'passed', 'passed', 'passed', 'passed', 'passed', 'passed']),
      ...mk('a-flaky-high', ['passed', 'failed', 'passed', 'failed']),
      ...mk('m-broken', ['failed', 'failed', 'failed']),
      ...mk('i-insuff', ['passed']),
      ...mk('s-skip', ['skipped', 'skipped']),
    ];
    const maxI = Math.max(...defs.map((d) => d.i));
    const runs = [];
    for (let i = 0; i <= maxI; i++) {
      const cases = defs.filter((d) => d.i === i).map((d) => kase(d.id, d.s));
      runs.push(run(i, i < 4 ? 'A' : `c${i}`, cases));
    }
    // b-flaky-low and a-flaky-high share commit A for runs 0-3 => same-commit mixed
    const { tests, summary } = analyze(runs);
    assert.deepEqual(tests.map((t) => t.id), ['a-flaky-high', 'b-flaky-low', 'm-broken', 'i-insuff', 'z-stable', 's-skip']);
    assert.ok(tests[0].flakeScore > tests[1].flakeScore);
    assert.equal(summary.runs, 8);
    assert.equal(summary.tests, 6);
    assert.equal(summary.flaky, 2);
    assert.equal(summary.broken, 1);
    assert.equal(summary.insufficient, 1);
    assert.equal(summary.stable, 1);
    assert.equal(summary.skipped, 1);
    assert.equal(summary.commits, 5);
    assert.equal(summary.from, at(0));
    assert.equal(summary.to, at(7));
  });

  it('handles empty input and tests missing from some runs', () => {
    const e = analyze([]);
    assert.deepEqual(e.tests, []);
    assert.equal(e.summary.from, null);
    assert.equal(e.summary.to, null);
    const t = one([run(0, 'A', [kase('t', 'passed'), kase('u', 'passed')]), run(1, 'A', [kase('u', 'passed')])]);
    assert.equal(t.runs, 1);
  });
});
