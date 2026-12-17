// OZ-006 shared helpers for reporters.
import { isQuarantined } from '../quarantine.js';
import { plural } from '../util/plural.js';

/** @param {any} v @returns {Date} */
export function toDate(v) {
  if (v instanceof Date && !isNaN(v)) return v;
  if (typeof v === 'string' || typeof v === 'number') {
    const d = new Date(v);
    if (!isNaN(d)) return d;
  }
  return new Date();
}

/**
 * Quarantine lookup: exact id, or entry id ending with `*` as prefix wildcard.
 * @returns {{quarantined:boolean, expired:boolean, entry:object|null}}
 */
export function lookupQuarantine(q, id, now) {
  // single source of truth: src/quarantine.js (expiry day inclusive, UTC)
  const r = isQuarantined(q && Array.isArray(q.tests) ? q : { tests: [] }, id, toDate(now));
  if (r.quarantined) return { quarantined: true, expired: false, entry: r.entry };
  if (r.expired) return { quarantined: true, expired: true, entry: r.entry };
  return { quarantined: false, expired: false, entry: null };
}

export { plural };

const ORDER = { flaky: 0, broken: 1, insufficient: 2, stable: 3, skipped: 4 };

/** Stable ordering: status group, score desc, fail rate desc, id. */
export function sortTests(tests) {
  return [...(tests || [])].sort((a, b) =>
    (ORDER[a.status] ?? 9) - (ORDER[b.status] ?? 9) ||
    (b.flakeScore || 0) - (a.flakeScore || 0) ||
    (b.failRate || 0) - (a.failRate || 0) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export const pct = (r) => `${Math.round((r || 0) * 1000) / 10}%`;
export const topSignature = (t) => (t.signatures && t.signatures[0]) || null;
export const hintOf = (t) => (topSignature(t) && topSignature(t).hint) || '';

export function truncate(s, n) {
  s = String(s ?? '');
  return s.length <= n ? s : s.slice(0, Math.max(1, n - 3)) + '...';
}

export function emptyMessage(summary) {
  const n = summary && summary.runs != null ? summary.runs : 0;
  return `No flaky tests found in ${plural(n, 'run')}`;
}

export function defaultSummary(tests) {
  const c = (s) => tests.filter((t) => t.status === s).length;
  return { runs: 0, tests: tests.length, flaky: c('flaky'), broken: c('broken'), stable: c('stable'),
    skipped: c('skipped'), insufficient: c('insufficient'), commits: 0, from: null, to: null };
}

export function normalizeInput(data) {
  const tests = (data && data.tests) || [];
  return { tests, summary: (data && data.summary) || defaultSummary(tests) };
}

/** Flaky + broken test counts per first code owner, largest first. Empty when no test has an owner. */
export function ownerSummary(tests) {
  const m = new Map();
  for (const t of tests || []) {
    if (t.status !== 'flaky' && t.status !== 'broken') continue;
    const o = t.owner || '(no owner)';
    m.set(o, (m.get(o) || 0) + 1);
  }
  if (![...(tests || [])].some((t) => t.owner)) return [];
  return [...m].map(([owner, count]) => ({ owner, count })).sort((a, b) => b.count - a.count || (a.owner < b.owner ? -1 : 1));
}
