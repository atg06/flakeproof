// OZ-006 fake data generator in the TestStats/summary shape from docs/SPEC.md.

function tl(pattern, base = Date.UTC(2026, 11, 1)) {
  const map = { P: 'passed', F: 'failed', R: 'retried', S: 'skipped' };
  return [...pattern].map((ch, i) => ({
    at: new Date(base + i * 3600e3).toISOString(),
    commit: ch === 'F' || ch === 'R' ? 'abc12345' : 'abc12345',
    status: map[ch],
  }));
}

function make(id, status, pattern, extra = {}) {
  const t = tl(pattern);
  const failed = t.filter((x) => x.status === 'failed').length;
  const passed = t.filter((x) => x.status === 'passed' || x.status === 'retried').length;
  const skipped = t.filter((x) => x.status === 'skipped').length;
  return {
    id, file: id.split('::')[0].includes('/') ? id.split('::')[0] : null,
    runs: t.length, passed, failed, skipped,
    retriedPass: t.filter((x) => x.status === 'retried').length,
    flips: 0, sameCommitMixed: false,
    failRate: passed + failed ? failed / (passed + failed) : 0,
    failRateCI: [0, 1],
    durationMs: { mean: 120, p95: 300, cv: 0.4 },
    status, flakeScore: 0,
    lastSeen: t.length ? t[t.length - 1].at : '', lastStatus: t.length ? t[t.length - 1].status : 'passed',
    timeline: t, signatures: [],
    ...extra,
  };
}

export function fakeStats() {
  const tests = [
    make('tests/api.test.js::fetches user profile', 'flaky', 'PPFPPRPFPP', {
      flips: 5, sameCommitMixed: true, flakeScore: 78, failRate: 0.3, failRateCI: [0.1, 0.6],
      signatures: [
        { fingerprint: 'a1b2c3d4e5', normalized: 'connect ECONNREFUSED 127.0.0.1:<n>', sample: 'connect ECONNREFUSED 127.0.0.1:5432', count: 3, hint: 'network' },
        { fingerprint: 'f6a7b8c9d0', normalized: 'Timeout of <n>ms exceeded', sample: 'Timeout of 5000ms exceeded', count: 1, hint: 'timeout' },
      ] }),
    make('tests/cart.test.js::applies discount', 'flaky', 'PFPPPFPPRP', {
      flips: 4, flakeScore: 55, failRate: 0.2, retriedPass: 1,
      signatures: [{ fingerprint: '0011223344', normalized: 'expected <n> to equal <n>', sample: 'expected 99 to equal 100', count: 2, hint: 'async-race' }] }),
    make('com.acme.OrderTest::shouldRoundTotals', 'flaky', 'PPPFPPPPFP', { flips: 4, flakeScore: 41, failRate: 0.2, sameCommitMixed: true,
      signatures: [{ fingerprint: '5566778899', normalized: 'Rounding mismatch', sample: 'Rounding mismatch', count: 2, hint: null }] }),
    make('tests/legacy.test.js::old export is quarantined', 'flaky', 'FPFPFPFPPP', { flips: 8, flakeScore: 90, failRate: 0.4, sameCommitMixed: true,
      signatures: [{ fingerprint: 'deadbeef00', normalized: 'Date mismatch', sample: 'Date mismatch at midnight', count: 4, hint: 'time-dependent' }] }),
    make('tests/auth.test.js::login rejects bad password', 'broken', 'PPPPFFFF', { flips: 1, flakeScore: 0, failRate: 0.5, failRateCI: [0.2, 0.8],
      signatures: [{ fingerprint: '1122334455', normalized: 'Expected 401', sample: 'Expected 401 got 500', count: 4, hint: null }] }),
    make('tests/util.test.js::formats dates', 'stable', 'PPPPPPPPPP', {}),
    make('tests/util.test.js::parses ints', 'stable', 'PPPPPPPP', {}),
    make('tests/new.test.js::brand new test', 'insufficient', 'PF', { flips: 1 }),
    make('tests/skip.test.js::not on this OS', 'skipped', 'SSSS', {}),
  ];
  const c = (s) => tests.filter((t) => t.status === s).length;
  const summary = { runs: 10, tests: tests.length, flaky: c('flaky'), broken: c('broken'), stable: c('stable'),
    skipped: c('skipped'), insufficient: c('insufficient'), commits: 4, from: '2026-12-01T00:00:00.000Z', to: '2026-12-01T09:00:00.000Z' };
  return { tests, summary };
}

export function fakeQuarantine() {
  return { version: 1, tests: [
    { id: 'tests/legacy.test.js::old export is quarantined', reason: 'known midnight bug', added: '2026-12-10', expires: '2027-01-10', owner: 'qa', issue: null },
    { id: 'com.acme.*', reason: 'whole package', added: '2026-11-01', expires: '2026-11-30', owner: null, issue: null },
  ] };
}

export const NOW = new Date('2026-12-17T12:00:00Z');
