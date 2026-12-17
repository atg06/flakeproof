// OZ-006 JSON reporter: { version: 1, generatedAt, summary, tests } with stable ordering.
import { sortTests, toDate, normalizeInput } from './common.js';

function stable(v) {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v).sort()) o[k] = stable(v[k]);
    return o;
  }
  return v;
}

export function render(data, opts = {}) {
  const { tests, summary } = normalizeInput(data);
  const top = Number.isFinite(opts.top) && opts.top > 0 ? opts.top : null;
  const list = sortTests(tests);
  const out = {
    version: 1,
    generatedAt: toDate(opts.now).toISOString(),
    summary,
    tests: top ? list.slice(0, top) : list,
  };
  return JSON.stringify(stable(out), null, 2) + '\n';
}
