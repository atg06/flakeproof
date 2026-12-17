// OZ-002 - run history store: loadHistory / appendRun / buildRun (+ commit/branch detection).
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { plural } from './util/plural.js';
import { parseReport } from './parsers/index.js';

const DETAILS_MAX = 4000;
const MESSAGE_MAX = 1000;
const MAX_REPORT_BYTES = 64 * 1024 * 1024;

const defaultWarn = (msg) => process.stderr.write(`flakeproof: warning: ${msg}\n`);

const isRunLike = (o) =>
  o && typeof o === 'object' && !Array.isArray(o) && typeof o.runId === 'string' && Array.isArray(o.cases);

/**
 * Load the history file. Missing file -> []. Corrupt lines are skipped with a warning, never thrown.
 * @param {string} file
 * @param {{onWarn?: (msg: string) => void}} [opts]
 * @returns {object[]}
 */
export function loadHistory(file, opts = {}) {
  const warn = opts.onWarn || defaultWarn;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw new Error(`Cannot read history file ${file}: ${e.message}`);
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const runs = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      warn(`skipped corrupt line ${i + 1} in ${file} (not valid JSON)`);
      continue;
    }
    if (!isRunLike(obj)) {
      warn(`skipped invalid record on line ${i + 1} in ${file} (not a run)`);
      continue;
    }
    runs.push(obj);
  }
  return runs;
}

/**
 * Append a run (idempotent by runId). Creates the directory.
 * @returns {{appended: boolean}}
 */
export function appendRun(file, run) {
  if (!isRunLike(run)) throw new Error('appendRun: run must have a runId and a cases array');
  const existing = loadHistory(file, { onWarn: () => {} });
  if (existing.some((r) => r.runId === run.runId)) return { appended: false };
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  let prefix = '';
  try {
    const st = fs.statSync(file);
    if (st.size > 0) {
      const fd = fs.openSync(file, 'r');
      try {
        const b = Buffer.alloc(1);
        fs.readSync(fd, b, 0, 1, st.size - 1);
        if (b[0] !== 0x0a) prefix = '\n'; // repair a truncated last line
      } finally {
        fs.closeSync(fd);
      }
    }
  } catch { /* no file yet */ }
  fs.appendFileSync(file, prefix + JSON.stringify(run) + '\n', 'utf8');
  return { appended: true };
}

function git(args, cwd) {
  try {
    const out = execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, encoding: 'utf8' });
    const v = out.trim();
    return v || null;
  } catch {
    return null;
  }
}

/**
 * Detect commit and branch. Explicit values win, then CI env vars, then git. Never throws.
 * @param {{commit?: string|null, branch?: string|null, cwd?: string, env?: NodeJS.ProcessEnv}} [o]
 */
export function detectGit(o = {}) {
  const env = o.env || process.env;
  const cwd = o.cwd || process.cwd();
  let commit = o.commit || env.GITHUB_SHA || env.CI_COMMIT_SHA || null;
  let branch = o.branch || env.GITHUB_HEAD_REF || env.GITHUB_REF_NAME || env.CI_COMMIT_REF_NAME || null;
  if (!commit) commit = git(['rev-parse', 'HEAD'], cwd);
  if (!branch) {
    const b = git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
    branch = b && b !== 'HEAD' ? b : null;
  }
  return { commit: commit || null, branch: branch || null };
}

const isFail = (s) => s === 'failed' || s === 'error';
const clip = (s, n) => (typeof s === 'string' ? (s.length > n ? s.slice(0, n) : s) : null);

function toRunCase(tc) {
  const failed = isFail(tc.status);
  const msgs = (tc.attempts || []).map((a) => clip(a.message, MESSAGE_MAX)).filter((m) => m);
  return {
    id: tc.id,
    file: tc.file ?? null,
    status: tc.status,
    durationMs: tc.durationMs ?? null,
    message: clip(tc.message, MESSAGE_MAX),
    details: failed ? clip(tc.details, DETAILS_MAX) : null,
    attempts: (tc.attempts || []).length,
    attemptMessages: msgs,
  };
}

const RANK = { error: 3, failed: 2, passed: 1, skipped: 0 };

/**
 * Same id in two different report FILES of one run: these are separate executions or shards, not retries.
 * Keep the worst status (a failure is never hidden) and do not count attempts from the other file.
 */
function mergeAcrossFiles(prev, next) {
  const keep = (RANK[next.status] ?? 0) > (RANK[prev.status] ?? 0) ? next : prev;
  const other = keep === next ? prev : next;
  return { ...keep, file: keep.file || other.file };
}

/** Merge a duplicate id inside one file/run source: last status wins, earlier failures become attempts. */
function mergeCase(prev, next) {
  const out = { ...next };
  out.attempts = prev.attempts + next.attempts;
  out.attemptMessages = [...prev.attemptMessages, ...next.attemptMessages];
  if (isFail(prev.status)) {
    out.attempts += 1;
    if (prev.message) out.attemptMessages.push(prev.message);
  }
  if (!out.file && prev.file) out.file = prev.file;
  return out;
}

/**
 * Build a Run from JUnit files.
 * @param {{files: string[], commit?: string|null, branch?: string|null, label?: string|null, cwd?: string,
 *   now?: Date|number|string, env?: NodeJS.ProcessEnv, salt?: string, strict?: boolean,
 *   onWarn?: (msg: string) => void}} o
 *   strict: throw on an unreadable/invalid report instead of skipping it with a warning.
 *   salt: mixed into runId (hunt uses it so identical reports from separate executions stay separate runs).
 */
export function buildRun(o) {
  const cwd = path.resolve(o.cwd || process.cwd());
  const warn = o.onWarn || defaultWarn;
  const files = [...new Set(o.files || [])].sort();
  const digests = [];
  const sources = [];
  const byId = new Map();
  const owner = new Map();
  const dupIds = new Set();
  for (const f of files) {
    const abs = path.resolve(cwd, f);
    let buf;
    try {
      const size = fs.statSync(abs).size;
      if (size > MAX_REPORT_BYTES) throw new Error(`file is larger than ${MAX_REPORT_BYTES / 1048576} MiB`);
      buf = fs.readFileSync(abs);
    } catch (e) {
      if (o.strict) throw new Error(`Cannot read report ${f}: ${e.message}`);
      warn(`cannot read ${f}: ${e.message}`);
      continue;
    }
    let text = buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe ? buf.toString('utf16le') : buf.toString('utf8');
    text = text.replace(/^\uFEFF/, '');
    let parsed;
    try {
      parsed = parseReport(text, { sourceName: f });
    } catch (e) {
      if (o.strict) throw new Error(`${e.message} (${f})`);
      warn(`skipped ${f}: ${e.message}`);
      continue;
    }
    for (const w of parsed.warnings) warn(w);
    digests.push(createHash('sha256').update(buf).digest('hex'));
    sources.push(path.relative(cwd, abs).replace(/\\/g, '/') || f);
    for (const tc of parsed.cases) {
      const rc = toRunCase(tc);
      const prev = byId.get(rc.id);
      if (!prev) { byId.set(rc.id, rc); owner.set(rc.id, f); continue; }
      if (owner.get(rc.id) !== f) {
        dupIds.add(rc.id);
        byId.set(rc.id, mergeAcrossFiles(prev, rc));
      } else {
        byId.set(rc.id, mergeCase(prev, rc));
      }
    }
  }
  if (dupIds.size) {
    const sample = [...dupIds].slice(0, 3).join(', ');
    const handler = o.onDuplicates || ((n, s) => warn(`${plural(n, 'test id')} ${Number(n) === 1 ? 'appears' : 'appear'} in more than one report file (e.g. ${s}); treated as one test, not as retries`));
    handler(dupIds.size, sample);
  }
  digests.sort();
  const h = createHash('sha256').update(digests.join('\n'));
  if (o.salt) h.update('\0' + o.salt);
  const g = detectGit({ commit: o.commit, branch: o.branch, cwd, env: o.env });
  const now = o.now === undefined ? new Date() : new Date(o.now);
  return {
    v: 1,
    runId: h.digest('hex').slice(0, 16),
    at: now.toISOString(),
    commit: g.commit,
    branch: g.branch,
    label: o.label ?? null,
    sources,
    cases: [...byId.values()],
  };
}
