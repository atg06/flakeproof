// OZ-028 - tests running close to the timeout limit: not failing yet, but one slow CI machine away.
const r1 = (x) => Math.round(x * 10) / 10;

function p95(sorted) { return sorted[Math.max(0, Math.ceil(0.95 * sorted.length) - 1)]; }

/**
 * @param {object[]} runs history records
 * @param {{limitMs?: number, ratio?: number, minSamples?: number}} [opts]
 * @returns {Array<{id: string, file: string|null, samples: number, p95Ms: number, maxMs: number, limitMs: number,
 *   usage: number, exceeded: boolean}>} worst first
 */
export function nearTimeout(runs, opts = {}) {
  const limitMs = opts.limitMs ?? 5000;
  const ratio = opts.ratio ?? 0.8;
  const minSamples = opts.minSamples ?? 3;
  const byId = new Map();
  for (const run of runs || []) {
    for (const c of run?.cases || []) {
      if (!c || typeof c.id !== 'string' || c.status === 'skipped') continue;
      if (typeof c.durationMs !== 'number' || !Number.isFinite(c.durationMs) || c.durationMs < 0) continue;
      let e = byId.get(c.id);
      if (!e) byId.set(c.id, (e = { file: null, d: [] }));
      if (c.file) e.file = c.file;
      e.d.push(c.durationMs);
    }
  }
  const out = [];
  for (const [id, e] of byId) {
    if (e.d.length < minSamples) continue;
    const sorted = [...e.d].sort((a, b) => a - b);
    const p = p95(sorted);
    const max = sorted[sorted.length - 1];
    if (p < ratio * limitMs && max < limitMs) continue;
    out.push({ id, file: e.file, samples: sorted.length, p95Ms: r1(p), maxMs: r1(max), limitMs, usage: Math.round((p / limitMs) * 1000) / 1000, exceeded: max >= limitMs });
  }
  out.sort((a, b) => b.usage - a.usage || (a.id < b.id ? -1 : 1));
  return out;
}
