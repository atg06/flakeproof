// OZ-004: per-test statistics, flaky/broken classification and flakeScore.
import { clusterFailures } from './cluster.js';

const Z = 1.96;
const STATUS_ORDER = { flaky: 0, broken: 1, insufficient: 2, stable: 3, skipped: 4 };
const r = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

/** Binary entropy (bits) of probability p: 0 at 0 and 1, 1 at 0.5. */
export function binaryEntropy(p) {
  if (!(p > 0) || !(p < 1)) return 0;
  return -p * Math.log2(p) - (1 - p) * Math.log2(1 - p);
}

/** Wilson 95% score interval for k successes out of n, rounded to 4 decimals. */
export function wilson(k, n) {
  if (!(n > 0)) return [0, 0];
  const p = k / n;
  const z2 = Z * Z;
  const denom = 1 + z2 / n;
  const centre = p + z2 / (2 * n);
  const margin = Z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  let lo = (centre - margin) / denom;
  let hi = (centre + margin) / denom;
  if (k === 0) lo = 0;
  if (k === n) hi = 1;
  return [r(Math.min(1, Math.max(0, lo)), 4), r(Math.min(1, Math.max(0, hi)), 4)];
}

function durationStats(values) {
  const v = values.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return { mean: null, p95: null, cv: null };
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  const p95 = v[Math.max(0, Math.ceil(0.95 * v.length) - 1)]; // nearest rank
  const variance = v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length;
  return { mean: r(mean, 2), p95: r(p95, 2), cv: mean > 0 ? r(Math.sqrt(variance) / mean, 4) : null };
}

/**
 * @param {Array<object>} runs history records (see SPEC Run)
 * @param {{minRuns?:number}} [opts]
 */
export function analyze(runs, opts = {}) {
  const minRuns = Number.isInteger(opts.minRuns) && opts.minRuns > 0 ? opts.minRuns : 3;
  const ms = (run) => { const t = Date.parse(run?.at); return Number.isFinite(t) ? t : -Infinity; };
  const ordered = (runs || []).map((run, i) => ({ run, i })).filter((x) => x.run && Array.isArray(x.run.cases))
    .sort((a, b) => (ms(a.run) === ms(b.run) ? a.i - b.i : ms(a.run) < ms(b.run) ? -1 : 1)).map((x) => x.run);

  const byId = new Map();
  for (const run of ordered) {
    for (const c of run.cases) {
      if (!c || typeof c.id !== 'string') continue;
      let list = byId.get(c.id);
      if (!list) byId.set(c.id, (list = []));
      list.push({ run, c });
    }
  }

  const tests = [];
  for (const [id, obsList] of byId) {
    let file = null, passed = 0, failed = 0, skipped = 0, retriedPass = 0;
    const seq = []; // non-skipped outcomes in time order: true = pass
    const commitState = new Map(); // commit -> {pass, fail}
    const timeline = [];
    const failureObs = [];
    const durations = [];
    let allCommitNull = true;

    for (const { run, c } of obsList) {
      if (c.file) file = c.file;
      const attempts = Number(c.attempts) > 0 ? Number(c.attempts) : 0;
      const attemptMessages = Array.isArray(c.attemptMessages) ? c.attemptMessages : [];
      if (run.commit != null) allCommitNull = false;
      if (typeof c.durationMs === 'number') durations.push(c.durationMs);
      const isFail = c.status === 'failed' || c.status === 'error';
      const isPass = c.status === 'passed';
      let tl;
      if (isPass) {
        passed++;
        seq.push(true);
        if (attempts > 0) { retriedPass++; tl = 'retried'; } else tl = 'passed';
      } else if (isFail) {
        failed++;
        seq.push(false);
        tl = 'failed';
        failureObs.push({ message: c.message, details: c.details });
      } else {
        skipped++;
        tl = 'skipped';
      }
      for (const m of attemptMessages) failureObs.push({ message: typeof m === 'string' ? m : null });
      if (run.commit != null && tl !== 'skipped') {
        const st = commitState.get(run.commit) || { pass: false, fail: false };
        if (tl === 'passed') st.pass = true;
        else if (tl === 'failed') st.fail = true;
        else st.pass = st.fail = true; // retried pass = pass + failed attempt
        commitState.set(run.commit, st);
      }
      timeline.push({ at: run.at, commit: run.commit ?? null, status: tl });
    }

    let flips = 0;
    for (let i = 1; i < seq.length; i++) if (seq[i] !== seq[i - 1]) flips++;
    const sameCommitMixed = [...commitState.values()].some((s) => s.pass && s.fail);
    const n = passed + failed;
    const failRate = n ? failed / n : 0;

    let status;
    if (n === 0) status = 'skipped';
    else if (n < minRuns && retriedPass === 0 && !sameCommitMixed) status = 'insufficient';
    else if (retriedPass > 0 || sameCommitMixed || (flips >= 2 && allCommitNull)) status = 'flaky';
    else if (seq.length >= 3 && seq.slice(-3).every((x) => !x)) status = 'broken';
    else status = 'stable';

    let flakeScore = 0;
    if (status === 'flaky' || status === 'broken') {
      const flipTerm = n > 1 ? Math.min(1, flips / (n - 1)) : 0;
      flakeScore = Math.round(100 * Math.min(1, 0.5 * binaryEntropy(failRate) + 0.3 * flipTerm + 0.2 * (retriedPass > 0 ? 1 : 0)));
    }

    const last = obsList[obsList.length - 1];
    tests.push({
      id, file,
      runs: obsList.length, passed, failed, skipped, retriedPass, flips, sameCommitMixed,
      failRate: r(failRate, 4),
      failRateCI: wilson(failed, n),
      durationMs: durationStats(durations),
      status, flakeScore,
      lastSeen: last.run.at, lastStatus: last.c.status,
      timeline: timeline.slice(-50),
      signatures: clusterFailures(failureObs),
    });
  }

  tests.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.flakeScore - a.flakeScore || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const valid = ordered.filter((x) => Number.isFinite(ms(x)));
  const count = (s) => tests.filter((t) => t.status === s).length;
  const summary = {
    runs: ordered.length,
    tests: tests.length,
    flaky: count('flaky'), broken: count('broken'), stable: count('stable'),
    skipped: count('skipped'), insufficient: count('insufficient'),
    commits: new Set(ordered.map((x) => x.commit).filter((x) => x != null)).size,
    from: valid.length ? valid[0].at : null,
    to: valid.length ? valid[valid.length - 1].at : null,
  };
  return { tests, summary };
}
