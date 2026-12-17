// OZ-007 - quarantine file: load/save/add/remove/match/suggest.
import fs from 'node:fs';
import { plural } from './util/plural.js';
import path from 'node:path';

const KEY_ORDER = ['id', 'reason', 'added', 'expires', 'owner', 'issue'];
const DAY_MS = 86400000;

const toDate = (now) => (now instanceof Date ? now : now === undefined || now === null ? new Date() : new Date(now));
const dayUTC = (d) => d.toISOString().slice(0, 10);

function normalizeEntry(e, where) {
  if (!e || typeof e !== 'object' || typeof e.id !== 'string' || e.id.trim() === '') {
    throw new Error(`Invalid quarantine file${where}: every test needs a non-empty string "id"`);
  }
  if (e.expires != null && !/^\d{4}-\d{2}-\d{2}$/.test(String(e.expires))) {
    throw new Error(`Invalid quarantine file${where}: "expires" of "${e.id}" must be YYYY-MM-DD or null`);
  }
  const { id, reason, added, expires, owner, issue, ...rest } = e;
  return {
    id,
    reason: typeof reason === 'string' ? reason : '',
    added: typeof added === 'string' ? added : null,
    expires: expires ?? null,
    owner: owner ?? null,
    issue: issue ?? null,
    ...rest,
  };
}

/** Load a quarantine file; missing file -> empty quarantine. */
export function loadQuarantine(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { version: 1, tests: [] };
    throw new Error(`Cannot read quarantine file ${file}: ${e.message}`);
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const where = ` (${file})`;
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new Error(`Invalid quarantine file${where}: not valid JSON: ${e.message}`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.tests)) {
    throw new Error(`Invalid quarantine file${where}: expected {"version":1,"tests":[...]}`);
  }
  if (raw.version !== undefined && raw.version !== 1) {
    throw new Error(`Invalid quarantine file${where}: unsupported version ${JSON.stringify(raw.version)}`);
  }
  return { version: 1, tests: raw.tests.map((t) => normalizeEntry(t, where)) };
}

function orderEntry(e) {
  const out = {};
  for (const k of KEY_ORDER) out[k] = e[k] === undefined ? null : e[k];
  for (const k of Object.keys(e).sort()) if (!(k in out)) out[k] = e[k];
  return out;
}

/** Atomic, stable, 2-space JSON with trailing newline. */
export function saveQuarantine(file, q) {
  const tests = [...(q?.tests ?? [])]
    .map(orderEntry)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const text = JSON.stringify({ version: 1, tests }, null, 2) + '\n';
  const dir = path.dirname(path.resolve(file));
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw e;
  }
}

/**
 * Add or update an entry (matched by exact id). Returns a NEW quarantine object. Idempotent.
 * Provided fields overwrite; omitted fields keep the existing value; `added` is never overwritten by default.
 * @param {{expires?: string|null}} entry
 * @param {{now?: Date|number|string, days?: number}} [opts] days -> expires when entry.expires undefined and entry is new
 */
export function addEntry(q, entry, opts = {}) {
  if (!entry || typeof entry.id !== 'string' || entry.id.trim() === '') throw new Error('addEntry: entry.id is required');
  const now = toDate(opts.now);
  const tests = (q?.tests ?? []).map((t) => ({ ...t }));
  const idx = tests.findIndex((t) => t.id === entry.id);
  const defined = Object.fromEntries(Object.entries(entry).filter(([, v]) => v !== undefined));
  if (idx >= 0) {
    tests[idx] = { ...tests[idx], ...defined };
  } else {
    let expires = defined.expires;
    if (expires === undefined) expires = typeof opts.days === 'number' ? dayUTC(new Date(now.getTime() + opts.days * DAY_MS)) : null;
    tests.push(normalizeEntry({ reason: '', added: dayUTC(now), owner: null, issue: null, ...defined, expires }, ''));
  }
  return { version: 1, tests };
}

/** Remove an entry by exact id. Returns a NEW quarantine object (unchanged contents if absent). */
export function removeEntry(q, id) {
  return { version: 1, tests: (q?.tests ?? []).filter((t) => t.id !== id).map((t) => ({ ...t })) };
}

function entryMatches(entry, id) {
  if (entry.id === id) return true;
  return entry.id.length > 1 && entry.id.endsWith('*') && id.startsWith(entry.id.slice(0, -1));
}

function isExpired(entry, now) {
  if (!entry.expires) return false;
  const end = Date.parse(`${entry.expires}T23:59:59.999Z`);
  return Number.isFinite(end) && now.getTime() > end;
}

/** @returns {{quarantined: boolean, expired: boolean, entry: object|null}} */
export function isQuarantined(q, id, now) {
  const d = toDate(now);
  let expiredHit = null;
  for (const entry of q?.tests ?? []) {
    if (!entryMatches(entry, id)) continue;
    if (!isExpired(entry, d)) return { quarantined: true, expired: false, entry };
    expiredHit = expiredHit ?? entry;
  }
  if (expiredHit) return { quarantined: false, expired: true, entry: expiredHit };
  return { quarantined: false, expired: false, entry: null };
}

/**
 * Suggest entries for flaky tests that are not (validly) quarantined.
 * @param {Array|{tests:Array}} stats TestStats[] or analyze() result
 * @param {{minScore?: number, quarantine?: object, now?: Date|number|string, days?: number}} [opts]
 */
export function suggest(stats, opts = {}) {
  const { minScore = 30, quarantine = { tests: [] }, days = 30 } = opts;
  const now = toDate(opts.now);
  const list = Array.isArray(stats) ? stats : stats?.tests ?? [];
  return list
    .filter((t) => t.status === 'flaky' && t.flakeScore >= minScore && !isQuarantined(quarantine, t.id, now).quarantined)
    .sort((a, b) => b.flakeScore - a.flakeScore || (a.id < b.id ? -1 : 1))
    .map((t) => ({
      id: t.id,
      reason: `flaky: score ${t.flakeScore}, fail rate ${Math.round((t.failRate ?? 0) * 100)}% over ${plural(t.runs, 'run')}`,
      added: dayUTC(now),
      expires: dayUTC(new Date(now.getTime() + days * DAY_MS)),
      owner: t.owner ?? null,
      issue: null,
    }));
}
