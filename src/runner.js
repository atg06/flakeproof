// OZ-003 (hunt) + OZ-008 (guard) - process execution around a user's test command.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { findFiles, DEFAULT_IGNORE } from './util/glob.js';
import { buildRun, appendRun, detectGit } from './store.js';
import { loadQuarantine, isQuarantined } from './quarantine.js';
import { plural } from './util/plural.js';
import { annotation, isGitHubActions, writeStepSummary } from './ci.js';

const MTIME_SLACK_MS = 1000;
const TAIL_BYTES = 4096;
const isWin = () => process.platform === 'win32';

/**
 * Join argv tokens into one shell command string, quoting tokens that contain shell-special characters.
 * A single token is treated as a ready-made shell command and passed through unchanged.
 * @param {string[]} tokens
 * @param {boolean} [win]
 */
export function quoteCommand(tokens, win = isWin()) {
  if (tokens.length === 1) return tokens[0];
  const safe = /^[A-Za-z0-9_@%+=:,.\/\\{}-]+$/;
  return tokens
    .map((t) => {
      if (safe.test(t)) return t;
      if (win) return '"' + t.replace(/"/g, '\\"') + '"';
      return "'" + t.replace(/'/g, `'\\''`) + "'";
    })
    .join(' ');
}

/** Kill a child and everything it spawned. */
export function killTree(child, { detached } = {}) {
  if (!child || child.pid == null) return;
  if (isWin()) {
    try { spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* ignore */ }
    return;
  }
  const sig = (s) => {
    try { process.kill(detached ? -child.pid : child.pid, s); } catch { try { child.kill(s); } catch { /* gone */ } }
  };
  sig('SIGTERM');
  const t = setTimeout(() => sig('SIGKILL'), 1000);
  t.unref();
  child.once('exit', () => clearTimeout(t));
  // a stubborn tree: make sure it dies even if the leader already exited
  const t2 = setTimeout(() => sig('SIGKILL'), 1200);
  t2.unref();
}

/**
 * Run a shell command.
 * @param {string} command
 * @param {{cwd?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number, mode?: 'inherit'|'quiet'|'stdin-inherit'}} [o]
 *   mode inherit: all stdio passes through (guard). quiet: output captured (tail kept) (hunt).
 * @returns {Promise<{code: number|null, signal: string|null, timedOut: boolean, interrupted: boolean, spawnError: string|null, durationMs: number, tail: string}>}
 */
export function runCommand(command, o = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const quiet = o.mode === 'quiet';
    const timeoutMs = o.timeoutMs && o.timeoutMs > 0 ? o.timeoutMs : 0;
    const detached = !isWin() && (timeoutMs > 0 || quiet);
    let child;
    try {
      child = spawn(command, {
        cwd: o.cwd,
        env: o.env,
        shell: true,
        detached,
        windowsHide: true,
        stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit',
      });
    } catch (e) {
      resolve({ code: null, signal: null, timedOut: false, interrupted: false, spawnError: e.message, durationMs: 0, tail: '' });
      return;
    }
    let tail = '';
    const onData = (b) => {
      tail += b.toString('utf8');
      if (tail.length > TAIL_BYTES * 2) tail = tail.slice(-TAIL_BYTES);
    };
    if (quiet) { child.stdout.on('data', onData); child.stderr.on('data', onData); }

    let timedOut = false;
    let interrupted = false;
    let settled = false;
    let spawnError = null;
    let timer = null;
    const onSig = () => { interrupted = true; killTree(child, { detached }); };
    process.on('SIGINT', onSig);
    process.on('SIGTERM', onSig);

    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      process.off('SIGINT', onSig);
      process.off('SIGTERM', onSig);
      resolve({ code, signal, timedOut, interrupted, spawnError, durationMs: Date.now() - started, tail: tail.slice(-TAIL_BYTES) });
    };

    if (timeoutMs) {
      timer = setTimeout(() => { timedOut = true; killTree(child, { detached }); }, timeoutMs);
    }
    child.on('error', (e) => { spawnError = e.message; finish(null, null); });
    child.on('exit', (code, signal) => {
      // wait briefly for stdio to flush; a daemonised grandchild may hold the pipes open
      let done = false;
      const go = () => { if (!done) { done = true; finish(code, signal); } };
      child.once('close', go);
      setTimeout(go, quiet ? 300 : 0).unref?.();
      if (!quiet) go();
    });
  });
}

/**
 * Find JUnit files written since `startMs`, skipping (file, mtime) pairs already consumed by an earlier run.
 * @param {{patterns: string[], cwd: string, ignore?: string[], startMs: number, seen?: Set<string>}} o
 */
export function collectReports({ patterns, cwd, ignore, startMs, seen }) {
  const found = findFiles(patterns, { cwd, ignore: ignore ?? DEFAULT_IGNORE, newerThanMs: startMs - MTIME_SLACK_MS });
  const out = [];
  for (const f of found) {
    let key;
    try { key = `${f}|${statMtime(path.resolve(cwd, f))}`; } catch { continue; }
    if (seen && seen.has(key)) continue;
    out.push({ file: f, key });
  }
  return out;
}
function statMtime(p) { return fs.statSync(p).mtimeMs; }

const isFailStatus = (s) => s === 'failed' || s === 'error';
const firstLine = (s, n = 160) => {
  const l = String(s ?? '').split(/\r?\n/).find((x) => x.trim()) || '';
  return l.length > n ? l.slice(0, n - 1) + '…' : l;
};

/**
 * OZ-003 - run a command N times and record every run in the history.
 * @param {object} o
 * @param {number} o.runs
 * @param {string} o.command  may contain {run}
 * @param {string[]} o.junit  glob patterns, may contain {run}
 * @param {string} o.cwd
 * @param {string} o.history  history file path
 * @param {string[]} [o.ignore]
 * @param {boolean} [o.keepGoing]
 * @param {number} [o.timeoutSec]
 * @param {boolean} [o.verbose]  pass the command's output through
 * @param {NodeJS.ProcessEnv} [o.env]
 * @param {(line: string) => void} [o.log]  progress lines
 * @param {(msg: string) => void} [o.onWarn]
 * @returns {Promise<{runs: object[], results: object[], withReports: number, aborted: boolean, interrupted: boolean, huntId: string}>}
 */
export async function hunt(o) {
  const log = o.log || (() => {});
  const warn = o.onWarn || (() => {});
  const env = o.env || process.env;
  const seen = new Set();
  const huntStart = Date.now();
  const huntId = new Date(huntStart).toISOString();
  const timeoutMs = (o.timeoutSec ?? 600) * 1000;
  const results = [];
  const runs = [];
  let aborted = false;
  let interrupted = false;
  // All runs of a hunt execute the same code: when no commit is known, share a synthetic id so that
  // pass+fail within one hunt is recognised as "same code, different outcome" (flaky).
  const baseGit = detectGit({ commit: o.commit, branch: o.branch, cwd: o.cwd, env });
  const commit = baseGit.commit || `hunt:${huntId}`;

  for (let i = 1; i <= o.runs; i++) {
    const startMs = Date.now();
    const cmd = o.command.split('{run}').join(String(i));
    const patterns = o.junit.map((p) => p.split('{run}').join(String(i)));
    const res = await runCommand(cmd, {
      cwd: o.cwd,
      env: { ...env, FLAKEPROOF_RUN: String(i) },
      timeoutMs,
      mode: o.verbose ? 'inherit' : 'quiet',
    });
    const reports = collectReports({ patterns, cwd: o.cwd, ignore: o.ignore, startMs, seen });
    let run = null;
    let appended = false;
    if (reports.length) {
      for (const r of reports) seen.add(r.key);
      run = buildRun({
        files: reports.map((r) => r.file), cwd: o.cwd, commit, branch: baseGit.branch, label: `hunt#${i}`,
        env, salt: `${huntId}#${i}`, onWarn: warn,
      });
      if (run.cases.length) {
        appended = appendRun(o.history, run).appended;
        runs.push(run);
      } else {
        run = null;
      }
    }
    const failed = run ? run.cases.filter((c) => isFailStatus(c.status)).length : 0;
    const exit = res.timedOut ? 'timeout' : res.spawnError ? 'spawn-error' : res.interrupted ? 'interrupted' : `exit ${res.code ?? res.signal}`;
    let line = `[${i}/${o.runs}] ${exit}`;
    line += run ? `, ${plural(run.cases.length, 'test')}, ${failed} failed` : ', no reports';
    line += ` (${(res.durationMs / 1000).toFixed(1)}s)`;
    log(line);
    results.push({ run: i, code: res.code, timedOut: res.timedOut, reports: reports.length, tests: run ? run.cases.length : 0, failed, appended });

    if (!run) {
      warn(`run ${i}: no JUnit report written after the command started (looked for: ${patterns.join(', ')})`);
      if (!o.verbose && res.tail.trim() && (res.code !== 0 || i === 1)) {
        warn(`last output of run ${i}:\n${res.tail.trim().split(/\r?\n/).slice(-8).map((l) => '    ' + l).join('\n')}`);
      }
    }
    if (res.interrupted) { interrupted = true; break; }
    const fatal = res.timedOut || res.spawnError || res.code === 126 || res.code === 127;
    if (fatal && !o.keepGoing && i < o.runs) {
      warn(res.timedOut ? `run ${i} timed out after ${o.timeoutSec ?? 600}s; stopping (use --keep-going to continue)`
        : `run ${i} could not execute the command${res.spawnError ? ': ' + res.spawnError : ` (exit ${res.code})`}; stopping (use --keep-going to continue)`);
      aborted = true;
      break;
    }
  }
  return { runs, results, withReports: results.filter((r) => r.tests > 0).length, aborted, interrupted, huntId };
}

/**
 * OZ-008 - run the command once and only fail on failures that are not quarantined.
 * @param {object} o
 * @param {string} o.command
 * @param {string[]} o.junit
 * @param {string} o.cwd
 * @param {string} o.history
 * @param {string} o.quarantine  quarantine file path
 * @param {string[]} [o.ignore]
 * @param {boolean} [o.record=true]
 * @param {number} [o.timeoutSec]
 * @param {Date|number|string} [o.now]
 * @param {{out: (s: string) => void, err: (s: string) => void}} o.io
 * @returns {Promise<{exitCode: number, ignored: string[], failures: string[], command: number|null}>}
 */
export async function guard(o) {
  const { out, err } = o.io;
  const env = o.env || process.env;
  const ci = isGitHubActions(env);
  const now = o.now === undefined ? new Date() : new Date(o.now);
  const startMs = Date.now();
  const res = await runCommand(o.command, {
    cwd: o.cwd, env, timeoutMs: (o.timeoutSec ?? 0) * 1000, mode: 'inherit',
  });
  const cmdCode = res.code === null || res.code === undefined ? 1 : res.code;
  const failSafe = cmdCode !== 0 ? cmdCode : 1;
  const result = { exitCode: 0, ignored: [], failures: [], command: res.code };
  const summary = [];
  const done = (code) => {
    result.exitCode = code;
    if (ci && summary.length) writeStepSummary(summary.join('\n'), env);
    return result;
  };

  if (res.spawnError) {
    err(`flakeproof guard: could not run the command: ${res.spawnError}\n`);
    return done(res.code ?? 1);
  }
  if (res.interrupted) return done(130);
  if (res.timedOut) {
    err(`flakeproof guard: command timed out after ${o.timeoutSec}s\n`);
    return done(124);
  }

  const reports = collectReports({ patterns: o.junit, cwd: o.cwd, ignore: o.ignore, startMs });
  if (!reports.length) {
    err(`flakeproof guard: warning: no JUnit reports found after the command ran (looked for: ${o.junit.join(', ')}).\n`);
    if (cmdCode !== 0) {
      err(`flakeproof guard: cannot tell quarantined failures from real ones, failing safe with the command's exit code ${cmdCode}\n`);
    }
    if (ci) out(annotation('warning', 'flakeproof guard found no JUnit reports', { title: 'flakeproof' }) + '\n');
    return done(cmdCode);
  }

  let run;
  try {
    run = buildRun({ files: reports.map((r) => r.file), cwd: o.cwd, commit: o.commit, branch: o.branch, label: 'guard', env, now, strict: true, onWarn: (m) => err(`flakeproof guard: warning: ${m}\n`) });
  } catch (e) {
    err(`flakeproof guard: ${e.message}\n`);
    if (cmdCode !== 0) err(`flakeproof guard: failing safe with the command's exit code ${cmdCode}\n`);
    return done(cmdCode);
  }

  if (!run.cases.length) {
    err(`flakeproof guard: warning: no tests found in reports - check your --junit path (looked for: ${o.junit.join(', ')}; found: ${run.sources.join(', ') || 'nothing readable'})\n`);
    if (ci) out(annotation('warning', 'flakeproof guard found no tests in the reports', { title: 'flakeproof' }) + '\n');
    return done(cmdCode); // exit code stays the command's own
  }

  if (o.record !== false) {
    try { appendRun(o.history, run); } catch (e) { err(`flakeproof guard: warning: could not record run: ${e.message}\n`); }
  }

  const failed = run.cases.filter((c) => isFailStatus(c.status));
  if (cmdCode === 0 && !failed.length) {
    out(`flakeproof guard: tests passed (${plural(run.cases.length, 'test')})\n`);
    return done(0);
  }
  if (cmdCode === 0) {
    // do not trust the exit code over the report: a runner that swallows failures must not pass the gate
    err(`flakeproof guard: warning: command exited 0 but report contains failures (${plural(failed.length, 'failed/error test')})\n`);
  }
  if (!failed.length) {
    err(`flakeproof guard: command exited ${cmdCode} but the reports contain no failed tests; failing safe\n`);
    return done(failSafe);
  }

  let q = { version: 1, tests: [] };
  try {
    q = loadQuarantine(o.quarantine);
  } catch (e) {
    err(`flakeproof guard: warning: ${e.message}; treating quarantine as empty\n`);
  }

  const ignored = [];
  const real = [];
  for (const c of failed) {
    const r = isQuarantined(q, c.id, now);
    if (r.quarantined) ignored.push({ c, r });
    else real.push({ c, r });
  }
  result.ignored = ignored.map((x) => x.c.id);
  result.failures = real.map((x) => x.c.id);

  for (const { c, r } of ignored) {
    const why = r.entry?.reason ? ` - ${r.entry.reason}` : '';
    out(`flakeproof guard: ignored quarantined failure: ${c.id}${why}\n`);
    if (ci) out(annotation('warning', `Quarantined flaky test failed: ${c.id}${why}`, { file: c.file, title: 'flakeproof: quarantined' }) + '\n');
  }
  for (const { c, r } of real) {
    if (r.expired) out(`flakeproof guard: quarantine for ${c.id} expired on ${r.entry.expires}; treating as a real failure\n`);
    out(`flakeproof guard: FAILED ${c.id}${c.message ? ': ' + firstLine(c.message) : ''}\n`);
    if (ci) out(annotation('error', `${c.id}${c.message ? ': ' + firstLine(c.message) : ''}`, { file: c.file, title: 'flakeproof: test failed' }) + '\n');
  }

  summary.push('## flakeproof guard', '');
  summary.push(`${failed.length} failed, ${ignored.length} quarantined (ignored), ${real.length} blocking.`, '');
  if (real.length) {
    summary.push('**Blocking failures**', '');
    for (const { c } of real) summary.push(`- \`${c.id}\`${c.message ? ' - ' + firstLine(c.message, 120).replace(/[|`]/g, ' ') : ''}`);
    summary.push('');
  }
  if (ignored.length) {
    summary.push('**Quarantined (ignored)**', '');
    for (const { c, r } of ignored) summary.push(`- \u{1F512} \`${c.id}\`${r.entry?.expires ? ` (until ${r.entry.expires})` : ''}`);
    summary.push('');
  }

  if (real.length) {
    out(`flakeproof guard: ${plural(real.length, 'non-quarantined failure')}, ${ignored.length} ignored${cmdCode === 0 ? ' (command exited 0 but report contains failures)' : ''}\n`);
    return done(1);
  }
  out(`flakeproof guard: ${ignored.length === 1 ? 'the 1 failure is' : `all ${ignored.length} failures are`} quarantined; passing\n`);
  return done(0);
}
