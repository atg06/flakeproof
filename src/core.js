// Shared read-only data access for the newer commands (explain, timeouts, badge, mcp).
import path from 'node:path';
import { loadConfig } from './config.js';
import { loadHistory } from './store.js';
import { analyze } from './analyze/score.js';
import { loadQuarantine, isQuarantined } from './quarantine.js';
import { loadCodeowners, annotateOwners } from './codeowners.js';
import { coFailures } from './analyze/cooccur.js';
import { nearTimeout } from './analyze/timeouts.js';
import { HINT_ADVICE } from './analyze/cluster.js';

/** Load config, history, quarantine and CODEOWNERS for `cwd`. Never writes. */
export function loadContext(cwd, { now = new Date(), onWarn = () => {}, minRuns } = {}) {
  const { config, warnings } = loadConfig(cwd);
  for (const w of warnings) onWarn(w);
  const runs = loadHistory(path.resolve(cwd, config.history), { onWarn });
  const stats = analyze(runs, { minRuns: minRuns ?? config.minRuns });
  let quarantine = { version: 1, tests: [] };
  try { quarantine = loadQuarantine(path.resolve(cwd, config.quarantine)); } catch (e) { onWarn(e.message); }
  const codeowners = loadCodeowners(cwd, config.codeowners);
  annotateOwners(stats, codeowners);
  return { cwd, config, runs, stats, quarantine, codeowners, now };
}

/** Find one test by exact id or unique case-insensitive substring. */
export function resolveTest(stats, query) {
  const q = String(query ?? '');
  const exact = stats.tests.find((t) => t.id === q);
  if (exact) return { test: exact };
  const lower = q.toLowerCase();
  const hits = q ? stats.tests.filter((t) => t.id.toLowerCase().includes(lower)) : [];
  if (hits.length === 1) return { test: hits[0] };
  return { candidates: hits.slice(0, 10).map((t) => t.id), total: hits.length };
}

/** Everything `explain` shows about one test. */
export function explainTest(ctx, test, { limitMs = ctx.config.testTimeoutMs } = {}) {
  const q = isQuarantined(ctx.quarantine, test.id, ctx.now);
  const co = coFailures(ctx.runs, test.id);
  const timing = nearTimeout(ctx.runs, { limitMs, ratio: 0.5, minSamples: 1 }).find((x) => x.id === test.id) ?? null;
  const hints = [...new Set((test.signatures || []).map((s) => s.hint).filter(Boolean))];
  return {
    test,
    quarantine: { quarantined: q.quarantined, expired: q.expired, entry: q.entry },
    advice: hints.map((h) => ({ hint: h, text: HINT_ADVICE[h] })),
    cooccurrence: co,
    timing,
    limitMs,
  };
}
