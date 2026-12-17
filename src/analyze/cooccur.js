// OZ-027 - co-occurrence analysis: which other tests tend to fail in the same runs as a given test.
const isBad = (c) => c.status === 'failed' || c.status === 'error' || (c.status === 'passed' && Number(c.attempts) > 0);

/**
 * @param {object[]} runs history records
 * @param {string} id target test id
 * @param {{minShared?: number, limit?: number}} [opts]
 * @returns {{targetFailRuns: number, runsWithTarget: number, partners: Array<{id: string, shared: number,
 *   jaccard: number, given: number, baseline: number, lift: number}>}}
 */
export function coFailures(runs, id, opts = {}) {
  const minShared = opts.minShared ?? 2;
  const limit = opts.limit ?? 5;
  const failSets = new Map(); // other id -> Set(run index) where it was bad
  const seenIn = new Map(); // other id -> Set(run index) where it was observed (not skipped)
  const targetFail = new Set();
  const targetSeen = new Set();
  (runs || []).forEach((run, ri) => {
    for (const c of run?.cases || []) {
      if (!c || typeof c.id !== 'string' || c.status === 'skipped') continue;
      const bad = isBad(c);
      if (c.id === id) { targetSeen.add(ri); if (bad) targetFail.add(ri); continue; }
      if (!seenIn.has(c.id)) seenIn.set(c.id, new Set());
      seenIn.get(c.id).add(ri);
      if (bad) {
        if (!failSets.has(c.id)) failSets.set(c.id, new Set());
        failSets.get(c.id).add(ri);
      }
    }
  });
  const partners = [];
  if (targetFail.size) {
    for (const [other, fs] of failSets) {
      let shared = 0;
      for (const ri of fs) if (targetFail.has(ri)) shared++;
      if (shared < minShared) continue;
      const union = fs.size + targetFail.size - shared;
      // chance the partner is bad when the target is bad, versus when the target is fine (same runs only)
      const given = shared / targetFail.size;
      let okRuns = 0; let okBad = 0;
      for (const ri of seenIn.get(other)) if (targetSeen.has(ri) && !targetFail.has(ri)) { okRuns++; if (fs.has(ri)) okBad++; }
      const baseline = okRuns ? okBad / okRuns : 0;
      partners.push({
        id: other, shared, jaccard: Math.round((shared / union) * 1000) / 1000,
        given: Math.round(given * 1000) / 1000, baseline: Math.round(baseline * 1000) / 1000,
        lift: Math.round((given / Math.max(baseline, 0.01)) * 10) / 10,
      });
    }
  }
  partners.sort((a, b) => b.jaccard - a.jaccard || b.shared - a.shared || (a.id < b.id ? -1 : 1));
  return { targetFailRuns: targetFail.size, runsWithTarget: targetSeen.size, partners: partners.slice(0, limit) };
}
