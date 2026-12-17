// OZ-023 - quarantine cleanup: find entries that are expired, healed (clean for N runs) or point at tests that vanished.
import { isQuarantined } from '../quarantine.js';

const isBad = (c) => c.status === 'failed' || c.status === 'error' || (c.status === 'passed' && Number(c.attempts) > 0);
const match = (entryId, id) => entryId === id || (entryId.length > 1 && entryId.endsWith('*') && id.startsWith(entryId.slice(0, -1)));
const dayStart = (d) => Date.parse(`${d}T00:00:00.000Z`);

/**
 * @param {{tests: object[]}} quarantine
 * @param {object[]} runs history
 * @param {{now?: Date, stableRuns?: number}} [opts]
 * @returns {Array<{id: string, reason: 'expired'|'healed'|'missing', detail: string}>} removable entries
 */
export function planCleanup(quarantine, runs, opts = {}) {
  const now = opts.now instanceof Date ? opts.now : new Date();
  const stableRuns = opts.stableRuns ?? 10;
  const ordered = (runs || []).filter((r) => r && Array.isArray(r.cases))
    .map((r, i) => ({ r, i, t: Date.parse(r.at) }))
    .sort((a, b) => (a.t === b.t ? a.i - b.i : (a.t || 0) - (b.t || 0))).map((x) => x.r);
  const plan = [];
  for (const e of quarantine?.tests ?? []) {
    const st = isQuarantined({ tests: [e] }, e.id, now);
    const add = (item) => plan.push(Object.defineProperty(item, 'entry', { value: e }));
    if (st.expired) { add({ id: e.id, reason: 'expired', detail: `expired on ${e.expires}` }); continue; }
    const addedMs = e.added ? dayStart(e.added) : -Infinity;
    const since = Number.isFinite(addedMs) || !e.added ? addedMs : Infinity; // unparseable date: trust no history
    const after = ordered.filter((r) => !(Date.parse(r.at) < since));
    let seenSkipped = false;
    const perTest = new Map(); // id -> observations (non-skipped) after the entry was added
    for (const run of after) {
      for (const c of run.cases) {
        if (!c || typeof c.id !== 'string' || !match(e.id, c.id)) continue;
        if (c.status === 'skipped') { seenSkipped = true; continue; }
        if (!perTest.has(c.id)) perTest.set(c.id, []);
        perTest.get(c.id).push(isBad(c));
      }
    }
    if (!perTest.size) {
      if (!seenSkipped && after.length >= stableRuns) add({ id: e.id, reason: 'missing', detail: `not reported in the last ${after.length} runs since it was quarantined` });
      continue;
    }
    // every matching test must have its latest N observations clean
    const healed = [...perTest.values()].every((o) => o.length >= stableRuns && o.slice(-stableRuns).every((b) => !b));
    if (healed) add({ id: e.id, reason: 'healed', detail: `passed cleanly in its last ${stableRuns} runs` });
  }
  return plan;
}
