// OZ-009 - command line interface: argument parsing and command dispatch.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig, CONFIG_FILENAME, DEFAULTS } from './config.js';
import { loadHistory, appendRun, buildRun, detectGit } from './store.js';
import { hunt, guard, quoteCommand } from './runner.js';
import { analyze } from './analyze/score.js';
import { HINT_ADVICE } from './analyze/cluster.js';
import { loadQuarantine, saveQuarantine, addEntry, removeEntry, isQuarantined, suggest } from './quarantine.js';
import { render as renderTerminal } from './report/terminal.js';
import { render as renderMarkdown } from './report/markdown.js';
import { render as renderHtml } from './report/html.js';
import { render as renderJson } from './report/json.js';
import { findFiles } from './util/glob.js';
import { plural } from './util/plural.js';
import { loadContext, resolveTest, explainTest } from './core.js';
import { annotateOwners, loadCodeowners, ownersOf, testFile } from './codeowners.js';
import { planCleanup } from './analyze/cleanup.js';
import { nearTimeout } from './analyze/timeouts.js';
import { renderExplain, renderTimeouts } from './report/explain.js';
import { badgeForStats } from './report/badge.js';
import { serve } from './mcp.js';
import { annotation, isGitHubActions, writeStepSummary } from './ci.js';

const EXIT = { OK: 0, FAIL: 1, USAGE: 2, NO_REPORTS: 3 };
const RENDERERS = { terminal: renderTerminal, markdown: renderMarkdown, html: renderHtml, json: renderJson };
const DAY_MS = 86400000;

class UsageError extends Error {}

function readVersion() {
  const pkg = new URL('../package.json', import.meta.url);
  return JSON.parse(fs.readFileSync(pkg, 'utf8')).version;
}

const HELP = {
  main: `flakeproof - find, prove and fence off flaky tests (any language that writes JUnit XML)

Usage:
  flakeproof <command> [options]

Commands:
  ingest [globs...]       Record existing JUnit reports as one run in the history
  hunt -- <command>       Run your test command N times and record every run
  report                  Show flaky and broken tests (terminal, markdown, html, json)
  guard -- <command>      Run tests once; only fail on failures that are not quarantined
  quarantine <sub>        list | add <id> | remove <id> | suggest [--apply] | clean [--apply]
  explain <test>          Why is this test flaky? Stats, signatures, tests that fail with it, timing
  timeouts                Tests running close to the timeout limit
  badge                   Write an SVG flake badge for your README
  mcp                     Run an MCP server (stdio) so AI assistants can query the history
  init                    Write flakeproof.config.json

Options:
  -h, --help              Show help (also: flakeproof <command> --help)
  -v, --version           Show version

Exit codes: 0 ok, 1 failures found, 2 usage/config error, 3 no reports found.
`,
  ingest: `Usage: flakeproof ingest [globs...] [--each] [--commit SHA] [--branch B] [--label L]

Parse JUnit XML files and append them to the history as ONE run (or one run per file with --each).
Without globs the "junit" patterns from flakeproof.config.json are used.
Ingesting the same report contents twice is a no-op.

Options:
  --each         record every file as its own run (e.g. junit-1.xml ... junit-N.xml from earlier hunts);
                 a test id seen in several files of one run is merged, never counted as a retry
  --commit SHA   commit id (default: GITHUB_SHA / CI_COMMIT_SHA / git HEAD)
  --branch B     branch name (default: GITHUB_REF_NAME / CI_COMMIT_REF_NAME / git)
  --label L      free-form label stored with the run (e.g. "ci")
`,
  hunt: `Usage: flakeproof hunt [--runs N] [--junit PATTERN] [--keep-going] [--timeout SEC] -- <test command>

Run the test command N times (default 10), one after another, and record each run.
The command goes through your shell; "{run}" in the command and in --junit is replaced
by the run number, and FLAKEPROOF_RUN=<n> is set in the environment.
A failing test command is expected and not an error.

Options:
  --runs N          number of executions (default 10)
  --junit PATTERN   where the command writes JUnit XML, e.g. 'reports/junit-{run}.xml'
                    (repeatable; default: "junit" patterns from the config)
  --timeout SEC     kill a run (whole process tree) after SEC seconds (default 600)
  --keep-going      continue after a timeout or a command that cannot start
  --verbose         show the test command's own output
  --commit SHA, --branch B   override detected commit / branch

Example:
  flakeproof hunt --runs 8 -- pytest -q --junitxml=reports/junit-{run}.xml
`,
  report: `Usage: flakeproof report [--format terminal|markdown|html|json] [--out FILE] [--min-runs 3] [--fail-on-flaky] [--top 20]

Analyse the history. Terminal output goes to stdout; --format html writes
flakeproof-report.html unless --out is given.

Options:
  --format F        terminal (default), markdown, html, json
  --out FILE        write to FILE instead of stdout
  --min-runs N      observations needed before a test can be classified (default 3)
  --top N           rows per table (default 20; html: 500, flaky/broken rows are never cut)
  --fail-on-flaky   exit 1 if a non-quarantined flaky test exists
                    (with maxFlakeScore < 100 in the config, flaky tests scoring at or below it are tolerated)
`,
  guard: `Usage: flakeproof guard [--junit PATTERN] [--no-record] [--timeout SEC] -- <test command>

Run the test command once. Exit 0 if it passes, or if every failed test is quarantined
(and not expired). Exit 1 if any other test fails - also when the command exited 0 but the
report contains non-quarantined failures. A report with 0 tests warns ("no tests found in reports")
and keeps the command's exit code. If no report is found, or a report cannot be read,
guard exits with the command's own exit code (fail safe).

Options:
  --junit PATTERN   where the command writes JUnit XML (repeatable; default: config)
  --no-record       do not append this run to the history
  --timeout SEC     kill the command after SEC seconds (default: none)
  --commit SHA, --branch B   override detected commit / branch
`,
  quarantine: `Usage:
  flakeproof quarantine list
  flakeproof quarantine add <id> [--reason R] [--days 30] [--owner O] [--issue URL]
  flakeproof quarantine remove <id>
  flakeproof quarantine suggest [--min-score 30] [--days 30] [--apply]
  flakeproof quarantine clean [--stable-runs 10] [--apply]

The quarantine file (flakeproof.quarantine.json) lists tests whose failures guard tolerates.
Entries expire (default 30 days; --days 0 = never). A trailing "*" in an id is a prefix wildcard.
When a CODEOWNERS file exists, new entries get the code owner of the test's file as owner.

"clean" lists entries that can go: expired, healed (clean for the last --stable-runs runs since
they were added) or missing (test no longer reported). Nothing is removed without --apply.
`,
  explain: `Usage: flakeproof explain <test> [--format terminal|json] [--limit-ms N]

Explain one test: status and score, owner (CODEOWNERS), failure signatures with advice, other tests that
tend to fail in the same runs (shared resource or order dependency), and how close it runs to the timeout.
<test> is the full id or a part of it that matches exactly one test.
`,
  timeouts: `Usage: flakeproof timeouts [--limit-ms 5000] [--ratio 0.8] [--format terminal|json]

List tests whose 95th percentile duration is at or above RATIO of the timeout limit (or that already
exceeded it). Default limit: "testTimeoutMs" from the config (5000).
`,
  badge: `Usage: flakeproof badge [--out flakeproof-badge.svg] [--label "flaky tests"] [--include-quarantined]

Write an SVG badge with the number of flaky tests (quarantined ones are not counted unless
--include-quarantined). Commit the file or publish it from CI, then add to your README:
  ![flaky tests](flakeproof-badge.svg)
`,
  mcp: `Usage: flakeproof mcp

Run a Model Context Protocol server on stdin/stdout. Read-only tools: flakeproof_summary, flakeproof_explain,
flakeproof_near_timeouts, flakeproof_quarantine_list, flakeproof_quarantine_cleanup_plan.
Example client config: { "command": "npx", "args": ["flakeproof", "mcp"] }
`,
  init: `Usage: flakeproof init

Write flakeproof.config.json with the defaults (never overwrites) and print a .gitignore hint.
`,
};

/** Split argv at the first "--": [options, command tokens]. */
function splitDashDash(argv) {
  const i = argv.indexOf('--');
  return i === -1 ? [argv, null] : [argv.slice(0, i), argv.slice(i + 1)];
}

/** node:util parseArgs refuses "--runs -3" as ambiguous; glue negative numbers to their option so toInt can explain. */
function glueNegatives(argv, options) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const m = /^--([\w-]+)$/.exec(a);
    if (m && options[m[1]]?.type === 'string' && i + 1 < argv.length && /^-\d/.test(argv[i + 1])) {
      out.push(`${a}=${argv[++i]}`);
    } else out.push(a);
  }
  return out;
}

function parse(argv, options, usageName) {
  try {
    return parseArgs({ args: glueNegatives(argv, options), options, allowPositionals: true, strict: true });
  } catch (e) {
    const msg = String(e.message).split('\n')[0];
    throw new UsageError(`${msg} (see: flakeproof ${usageName} --help)`);
  }
}

function toInt(v, name, { min = 0, max = Infinity } = {}) {
  if (v === undefined) return undefined;
  if (!/^\d+$/.test(String(v)) || Number(v) < min || Number(v) > max) {
    throw new UsageError(`--${name} must be an integer between ${min} and ${max === Infinity ? 'infinity' : max} (got "${String(v).slice(0, 40)}")`);
  }
  return Number(v);
}

function resolveNow(ctx) {
  const raw = ctx.env.FLAKEPROOF_NOW;
  if (raw) {
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
}

function cfg(ctx) {
  const r = loadConfig(ctx.cwd);
  for (const w of r.warnings) ctx.err(`flakeproof: warning: ${w}\n`);
  return r.config;
}

const onWarnFor = (ctx) => (m) => ctx.err(`flakeproof: warning: ${m}\n`);

function loadQ(ctx, config) {
  return loadQuarantine(path.resolve(ctx.cwd, config.quarantine));
}

function expandPatterns(patterns, ctx, config) {
  const files = new Set();
  const globs = [];
  for (const p of patterns) {
    const abs = path.resolve(ctx.cwd, p);
    let isFile = false;
    try { isFile = fs.statSync(abs).isFile(); } catch { /* not a literal file */ }
    if (isFile) files.add(path.relative(ctx.cwd, abs).replace(/\\/g, '/') || p);
    else globs.push(p);
  }
  if (globs.length) for (const f of findFiles(globs, { cwd: ctx.cwd, ignore: config.ignore })) files.add(f);
  return [...files].sort();
}

// ---------------------------------------------------------------- commands

async function cmdIngest(argv, ctx) {
  const { values, positionals } = parse(argv, {
    commit: { type: 'string' }, branch: { type: 'string' }, label: { type: 'string' }, each: { type: 'boolean' },
  }, 'ingest');
  const config = cfg(ctx);
  const patterns = positionals.length ? positionals : config.junit;
  const files = expandPatterns(patterns, ctx, config);
  if (!files.length) {
    ctx.err(`flakeproof: no JUnit reports found (looked for: ${patterns.join(', ')})\n`);
    return EXIT.NO_REPORTS;
  }
  if (values.each) return ingestEach(files, values, ctx, config);
  const run = buildRun({
    files, cwd: ctx.cwd, commit: values.commit, branch: values.branch, label: values.label ?? null,
    env: ctx.env, now: resolveNow(ctx), onWarn: onWarnFor(ctx),
    onDuplicates: (n, sample) => ctx.err(`flakeproof: warning: ${plural(n, 'test id')} ${Number(n) === 1 ? 'appears' : 'appear'} in more than one report file (e.g. ${sample}); they were merged into one result, NOT counted as retries. If these files are separate executions (e.g. junit-1.xml ... junit-N.xml from a hunt), use "flakeproof ingest --each" to record every file as its own run\n`),
  });
  if (!run.cases.length) {
    ctx.err(`flakeproof: ${plural(files.length, 'file')} found but none contained test cases\n`);
    return EXIT.NO_REPORTS;
  }
  const { appended } = appendRun(path.resolve(ctx.cwd, config.history), run);
  if (appended) ctx.out(`Ingested ${plural(run.cases.length, 'test')} from ${plural(run.sources.length, 'file')} as run ${run.runId}\n`);
  else ctx.out(`Already ingested (run ${run.runId}); history unchanged\n`);
  return EXIT.OK;
}

/** ingest --each: every report file becomes its own run (same commit), so repeated executions can show flakiness. */
function ingestEach(files, values, ctx, config) {
  const now = resolveNow(ctx);
  const history = path.resolve(ctx.cwd, config.history);
  const git = detectGit({ commit: values.commit, branch: values.branch, cwd: ctx.cwd, env: ctx.env });
  // no commit known: all files are treated as executions of the same code, like hunt does
  const commit = git.commit || `each:${files.join('|').length}:${files.length}`;
  let added = 0;
  let total = 0;
  let empty = 0;
  files.forEach((f, i) => {
    const run = buildRun({
      files: [f], cwd: ctx.cwd, commit, branch: git.branch, label: values.label ?? `each#${i + 1}`,
      env: ctx.env, salt: `each:${f}`, now: new Date(now.getTime() + i), onWarn: onWarnFor(ctx),
    });
    if (!run.cases.length) { empty++; return; }
    total++;
    if (appendRun(history, run).appended) added++;
  });
  if (!total) {
    ctx.err(`flakeproof: ${plural(files.length, 'file')} found but none contained test cases\n`);
    return EXIT.NO_REPORTS;
  }
  ctx.out(`Ingested ${plural(total, 'run')} from ${plural(files.length, 'file')} (${added} new${empty ? `, ${empty} without tests skipped` : ''})\n`);
  return EXIT.OK;
}

function renderOpts(ctx, config, extra = {}) {
  let quarantine = null;
  try { quarantine = loadQ(ctx, config); } catch (e) { ctx.err(`flakeproof: warning: ${e.message}\n`); }
  return { quarantine, now: resolveNow(ctx), hintAdvice: HINT_ADVICE, ...extra };
}

async function cmdHunt(argv, ctx) {
  const [optArgs, command] = splitDashDash(argv);
  const { values } = parse(optArgs, {
    runs: { type: 'string' }, junit: { type: 'string', multiple: true }, 'keep-going': { type: 'boolean' },
    timeout: { type: 'string' }, verbose: { type: 'boolean' }, commit: { type: 'string' }, branch: { type: 'string' },
  }, 'hunt');
  if (!command || !command.length) throw new UsageError('hunt needs a test command after "--", e.g. flakeproof hunt --runs 10 -- pytest -q');
  const runs = toInt(values.runs ?? '10', 'runs', { min: 1, max: 1000 });
  const timeoutSec = toInt(values.timeout ?? '600', 'timeout', { min: 1, max: 86400 });
  const config = cfg(ctx);
  const history = path.resolve(ctx.cwd, config.history);
  const result = await hunt({
    runs, command: quoteCommand(command), junit: values.junit?.length ? values.junit : config.junit,
    cwd: ctx.cwd, history, ignore: config.ignore, keepGoing: !!values['keep-going'], timeoutSec,
    verbose: !!values.verbose, env: ctx.env, commit: values.commit, branch: values.branch,
    log: (l) => ctx.out(l + '\n'), onWarn: onWarnFor(ctx),
  });
  if (result.interrupted) { ctx.err('flakeproof: interrupted\n'); return 130; }
  if (!result.withReports) {
    ctx.err('flakeproof: no run produced a JUnit report. Make the command write JUnit XML and point --junit at it,\n  e.g. --junit \'reports/junit-{run}.xml\' (pytest: --junitxml=..., jest: jest-junit, go: go-junit-report)\n');
    return EXIT.NO_REPORTS;
  }
  const minRuns = Math.max(1, Math.min(config.minRuns, result.runs.length));
  const stats = analyze(result.runs, { minRuns });
  const opts = renderOpts(ctx, config, { top: 20 });
  ctx.out(`\nHunt result (${plural(result.runs.length, 'run')} recorded):\n`);
  ctx.out(renderTerminal(stats, opts));
  if (!stats.summary.flaky) ctx.out('No flaky tests detected in this hunt.\n');
  const all = loadHistory(history, { onWarn: () => {} });
  const allStats = analyze(all, { minRuns: config.minRuns });
  ctx.out(`History: ${plural(all.length, 'run')}, ${plural(allStats.summary.flaky, 'flaky test')} overall. Next: flakeproof report, flakeproof quarantine suggest\n`);
  return EXIT.OK;
}

function offendingFlaky(stats, quarantine, now, config) {
  const threshold = config.maxFlakeScore >= 100 ? -1 : config.maxFlakeScore;
  return stats.tests.filter((t) => t.status === 'flaky' && t.flakeScore > threshold
    && !(quarantine && isQuarantined(quarantine, t.id, now).quarantined));
}

async function cmdReport(argv, ctx) {
  const { values } = parse(argv, {
    format: { type: 'string' }, out: { type: 'string' }, 'min-runs': { type: 'string' }, 'fail-on-flaky': { type: 'boolean' }, top: { type: 'string' },
  }, 'report');
  const format = values.format ?? 'terminal';
  if (!RENDERERS[format]) throw new UsageError(`--format must be one of terminal, markdown, html, json (got "${format}")`);
  const config = cfg(ctx);
  const minRuns = toInt(values['min-runs'], 'min-runs', { min: 1 }) ?? config.minRuns;
  const top = toInt(values.top, 'top', { min: 1 }) ?? (format === 'html' ? undefined : 20);
  const history = path.resolve(ctx.cwd, config.history);
  const runs = loadHistory(history, { onWarn: onWarnFor(ctx) });
  if (!runs.length) {
    ctx.err(`flakeproof: no history yet (${path.relative(ctx.cwd, history) || history}). Run "flakeproof hunt" or "flakeproof ingest" first.\n`);
    return EXIT.NO_REPORTS;
  }
  const stats = annotateOwners(analyze(runs, { minRuns }), loadCodeowners(ctx.cwd, config.codeowners));
  const opts = renderOpts(ctx, config, top === undefined ? {} : { top });
  const text = RENDERERS[format](stats, opts);
  const outFile = values.out ?? (format === 'html' ? 'flakeproof-report.html' : null);
  if (outFile) {
    const abs = path.resolve(ctx.cwd, outFile);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text, 'utf8');
    ctx.out(`Wrote ${format} report to ${outFile}\n`);
  } else {
    ctx.out(text.endsWith('\n') ? text : text + '\n');
  }

  const now = opts.now;
  const offenders = offendingFlaky(stats, opts.quarantine, now, config);
  if (isGitHubActions(ctx.env)) {
    for (const t of offenders.slice(0, 10)) {
      ctx.out(annotation('warning', `Flaky test (score ${t.flakeScore}, fail rate ${Math.round(t.failRate * 100)}% over ${plural(t.runs, 'run')}): ${t.id}`, { file: t.file, title: 'flakeproof: flaky test' }) + '\n');
    }
    writeStepSummary(renderMarkdown(stats, opts), ctx.env);
  }
  if ((values['fail-on-flaky'] || config.failOnFlaky) && offenders.length) {
    ctx.err(`flakeproof: ${plural(offenders.length, 'non-quarantined flaky test')} found\n`);
    return EXIT.FAIL;
  }
  return EXIT.OK;
}

async function cmdGuard(argv, ctx) {
  const [optArgs, command] = splitDashDash(argv);
  const { values } = parse(optArgs, {
    junit: { type: 'string', multiple: true }, 'no-record': { type: 'boolean' }, timeout: { type: 'string' },
    commit: { type: 'string' }, branch: { type: 'string' },
  }, 'guard');
  if (!command || !command.length) throw new UsageError('guard needs a test command after "--", e.g. flakeproof guard -- pytest -q --junitxml=junit.xml');
  const timeoutSec = toInt(values.timeout, 'timeout', { min: 1, max: 86400 });
  const config = cfg(ctx);
  const r = await guard({
    command: quoteCommand(command), junit: values.junit?.length ? values.junit : config.junit, cwd: ctx.cwd,
    history: path.resolve(ctx.cwd, config.history), quarantine: path.resolve(ctx.cwd, config.quarantine),
    ignore: config.ignore, record: !values['no-record'], timeoutSec, now: resolveNow(ctx), env: ctx.env,
    commit: values.commit, branch: values.branch, io: { out: ctx.out, err: ctx.err },
  });
  return r.exitCode;
}

const fmtDate = (d) => d || 'never';

async function cmdQuarantine(argv, ctx) {
  const { values, positionals } = parse(argv, {
    reason: { type: 'string' }, days: { type: 'string' }, owner: { type: 'string' }, issue: { type: 'string' },
    'min-score': { type: 'string' }, apply: { type: 'boolean' }, 'stable-runs': { type: 'string' },
  }, 'quarantine');
  const [sub, ...rest] = positionals;
  if (!sub) throw new UsageError('quarantine needs a subcommand: list, add, remove or suggest (see: flakeproof quarantine --help)');
  const config = cfg(ctx);
  const file = path.resolve(ctx.cwd, config.quarantine);
  const rel = path.relative(ctx.cwd, file) || file;
  const now = resolveNow(ctx);
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);

  if (sub === 'list') {
    const q = loadQuarantine(file);
    if (!q.tests.length) { ctx.out(`No quarantined tests (${rel}).\n`); return EXIT.OK; }
    for (const e of q.tests) {
      const st = isQuarantined(q, e.id, now);
      const flag = st.expired ? ' [EXPIRED]' : '';
      ctx.out(`${e.id}\n    expires: ${fmtDate(e.expires)}${flag}  owner: ${e.owner ?? '-'}  reason: ${e.reason || '-'}${e.issue ? `  issue: ${e.issue}` : ''}\n`);
    }
    ctx.out(`${plural(q.tests.length, 'test')} in ${rel}\n`);
    return EXIT.OK;
  }
  if (sub === 'add') {
    if (rest.length !== 1) throw new UsageError('quarantine add needs exactly one test id (quote it if it contains spaces)');
    const id = rest[0];
    const days = toInt(values.days, 'days', { min: 0, max: 3650 });
    const q = loadQuarantine(file);
    const exists = q.tests.some((t) => t.id === id);
    const expires = days !== undefined || !exists ? (days === 0 ? null : day(now.getTime() + (days ?? 30) * DAY_MS)) : undefined;
    const co = loadCodeowners(ctx.cwd, config.codeowners);
    const f = testFile({ id, file: null });
    const autoOwner = values.owner === undefined && co && f && !q.tests.find((t) => t.id === id)?.owner ? ownersOf(co.rules, f)[0] : undefined;
    const next = addEntry(q, { id, reason: values.reason, owner: values.owner ?? autoOwner, issue: values.issue, expires }, { now });
    saveQuarantine(file, next);
    ctx.out(`${exists ? 'Updated' : 'Quarantined'} ${id} in ${rel}\n`);
    return EXIT.OK;
  }
  if (sub === 'remove') {
    if (rest.length !== 1) throw new UsageError('quarantine remove needs exactly one test id');
    const q = loadQuarantine(file);
    if (!q.tests.some((t) => t.id === rest[0])) { ctx.out(`${rest[0]} is not in ${rel}; nothing to do\n`); return EXIT.OK; }
    saveQuarantine(file, removeEntry(q, rest[0]));
    ctx.out(`Removed ${rest[0]} from ${rel}\n`);
    return EXIT.OK;
  }
  if (sub === 'suggest') {
    if (rest.length) throw new UsageError('quarantine suggest takes no positional arguments');
    const minScore = toInt(values['min-score'], 'min-score', { min: 0, max: 100 }) ?? 30;
    const days = toInt(values.days, 'days', { min: 1, max: 3650 }) ?? 30;
    const runs = loadHistory(path.resolve(ctx.cwd, config.history), { onWarn: onWarnFor(ctx) });
    if (!runs.length) { ctx.err('flakeproof: no history yet. Run "flakeproof hunt" or "flakeproof ingest" first.\n'); return EXIT.NO_REPORTS; }
    const q = loadQuarantine(file);
    const stats = annotateOwners(analyze(runs, { minRuns: config.minRuns }), loadCodeowners(ctx.cwd, config.codeowners));
    const list = suggest(stats, { minScore, quarantine: q, now, days });
    if (!list.length) { ctx.out(`No flaky tests with score >= ${minScore} left to quarantine.\n`); return EXIT.OK; }
    for (const e of list) ctx.out(`${e.id}\n    ${e.reason}; expires ${e.expires}\n`);
    if (values.apply) {
      let next = q;
      for (const e of list) next = addEntry(next, e, { now });
      saveQuarantine(file, next);
      ctx.out(`Quarantined ${plural(list.length, 'test')} in ${rel}\n`);
    } else {
      ctx.out(`${plural(list.length, 'suggestion')}. Re-run with --apply to write them to ${rel}\n`);
    }
    return EXIT.OK;
  }
  if (sub === 'clean') {
    if (rest.length) throw new UsageError('quarantine clean takes no positional arguments');
    const stableRuns = toInt(values['stable-runs'], 'stable-runs', { min: 1, max: 1000 }) ?? 10;
    const runs = loadHistory(path.resolve(ctx.cwd, config.history), { onWarn: onWarnFor(ctx) });
    const q = loadQuarantine(file);
    const plan = planCleanup(q, runs, { now, stableRuns });
    if (!plan.length) { ctx.out(`Nothing to clean in ${rel} (${plural(q.tests.length, 'entry', 'entries')} checked).\n`); return EXIT.OK; }
    for (const p of plan) ctx.out(`${p.id}\n    ${p.reason}: ${p.detail}\n`);
    if (values.apply) {
      const drop = new Set(plan.map((p) => p.entry));
      saveQuarantine(file, { version: 1, tests: q.tests.filter((t) => !drop.has(t)) });
      ctx.out(`Removed ${plural(plan.length, 'entry', 'entries')} from ${rel}\n`);
    } else {
      ctx.out(`${plural(plan.length, 'entry', 'entries')} can be removed. Re-run with --apply to remove them from ${rel}\n`);
    }
    return EXIT.OK;
  }
  throw new UsageError(`unknown quarantine subcommand "${sub}" (list, add, remove, suggest, clean)`);
}

async function cmdInit(argv, ctx) {
  parse(argv, {}, 'init');
  const file = path.join(ctx.cwd, CONFIG_FILENAME);
  if (fs.existsSync(file)) {
    ctx.out(`${CONFIG_FILENAME} already exists; left unchanged\n`);
  } else {
    fs.writeFileSync(file, JSON.stringify(DEFAULTS, null, 2) + '\n', 'utf8');
    ctx.out(`Wrote ${CONFIG_FILENAME}\n`);
  }
  ctx.out('Hint: the history lives in .flakeproof/ - add it to .gitignore (or cache it in CI to keep history between runs).\n'
    + 'Next: flakeproof hunt --runs 10 -- <your test command>\n');
  return EXIT.OK;
}

function readCtx(ctx) {
  const c = loadContext(ctx.cwd, { now: resolveNow(ctx), onWarn: (m) => ctx.err(`flakeproof: warning: ${m}\n`) });
  return c;
}

async function cmdExplain(argv, ctx) {
  const { values, positionals } = parse(argv, { format: { type: 'string' }, 'limit-ms': { type: 'string' } }, 'explain');
  if (positionals.length !== 1) throw new UsageError('explain needs exactly one test id (quote it if it contains spaces)');
  const format = values.format ?? 'terminal';
  if (format !== 'terminal' && format !== 'json') throw new UsageError(`--format must be terminal or json (got "${format}")`);
  const limitMs = toInt(values['limit-ms'], 'limit-ms', { min: 1, max: 86400000 });
  const c = readCtx(ctx);
  if (!c.runs.length) { ctx.err('flakeproof: no history yet. Run "flakeproof hunt" or "flakeproof ingest" first.\n'); return EXIT.NO_REPORTS; }
  const r = resolveTest(c.stats, positionals[0]);
  if (!r.test) {
    ctx.err(r.total ? `flakeproof: ${r.total} tests match "${positionals[0].slice(0, 80)}"; be more specific:\n${r.candidates.map((x) => `  ${x}\n`).join('')}` : `flakeproof: no test matches "${positionals[0].slice(0, 80)}" in the history\n`);
    return EXIT.USAGE;
  }
  const ex = explainTest(c, r.test, limitMs ? { limitMs } : {});
  ctx.out(format === 'json' ? JSON.stringify(ex, null, 2) + '\n' : renderExplain(ex));
  return EXIT.OK;
}

async function cmdTimeouts(argv, ctx) {
  const { values } = parse(argv, { 'limit-ms': { type: 'string' }, ratio: { type: 'string' }, format: { type: 'string' } }, 'timeouts');
  const format = values.format ?? 'terminal';
  if (format !== 'terminal' && format !== 'json') throw new UsageError(`--format must be terminal or json (got "${format}")`);
  const c = readCtx(ctx);
  const limitMs = toInt(values['limit-ms'], 'limit-ms', { min: 1, max: 86400000 }) ?? c.config.testTimeoutMs;
  let ratio = 0.8;
  if (values.ratio !== undefined) {
    ratio = Number(values.ratio);
    if (!/^\d*\.?\d+$/.test(values.ratio) || !(ratio >= 0.1 && ratio <= 1)) throw new UsageError('--ratio must be a number between 0.1 and 1');
  }
  if (!c.runs.length) { ctx.err('flakeproof: no history yet. Run "flakeproof hunt" or "flakeproof ingest" first.\n'); return EXIT.NO_REPORTS; }
  const list = nearTimeout(c.runs, { limitMs, ratio });
  ctx.out(format === 'json' ? JSON.stringify({ limitMs, ratio, tests: list }, null, 2) + '\n' : renderTimeouts(list, { limitMs, ratio }));
  return EXIT.OK;
}

async function cmdBadge(argv, ctx) {
  const { values } = parse(argv, { out: { type: 'string' }, label: { type: 'string' }, 'include-quarantined': { type: 'boolean' } }, 'badge');
  const c = readCtx(ctx);
  const svg = badgeForStats(c.stats, {
    label: values.label,
    isQuarantinedFn: values['include-quarantined'] ? () => false : (id) => isQuarantined(c.quarantine, id, c.now).quarantined,
  });
  const outFile = values.out ?? 'flakeproof-badge.svg';
  const abs = path.resolve(ctx.cwd, outFile);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, svg, 'utf8');
  ctx.out(`Wrote badge to ${outFile}\n`);
  return EXIT.OK;
}

async function cmdMcp(argv, ctx) {
  parse(argv, {}, 'mcp');
  await serve({ input: ctx.stdin || process.stdin, output: ctx.stdout || process.stdout, cwd: ctx.cwd, version: readVersion(), now: () => resolveNow(ctx) });
  return EXIT.OK;
}

const COMMANDS = { explain: cmdExplain, timeouts: cmdTimeouts, badge: cmdBadge, mcp: cmdMcp, ingest: cmdIngest, hunt: cmdHunt, report: cmdReport, guard: cmdGuard, quarantine: cmdQuarantine, init: cmdInit };

/**
 * @param {string[]} argv
 * @param {{cwd?: string, env?: NodeJS.ProcessEnv, out?: (s: string) => void, err?: (s: string) => void}} [io]
 * @returns {Promise<number>} exit code
 */
export async function main(argv, io = {}) {
  const ctx = {
    cwd: path.resolve(io.cwd || process.cwd()),
    env: io.env || process.env,
    out: io.out || ((s) => process.stdout.write(s)),
    err: io.err || ((s) => process.stderr.write(s)),
    stdin: io.stdin,
    stdout: io.stdout,
  };
  try {
    const [head] = splitDashDash(argv);
    const cmd = head[0];
    if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') { ctx.out(HELP.main); return EXIT.OK; }
    if (cmd === '-v' || cmd === '--version' || cmd === 'version') { ctx.out(readVersion() + '\n'); return EXIT.OK; }
    const fn = COMMANDS[cmd];
    if (!fn) throw new UsageError(`unknown command "${cmd}" (see: flakeproof --help)`);
    const rest = argv.slice(1);
    const [restHead] = splitDashDash(rest);
    if (restHead.includes('--help') || restHead.includes('-h')) { ctx.out(HELP[cmd]); return EXIT.OK; }
    return await fn(rest, ctx);
  } catch (e) {
    if (process.env.FLAKEPROOF_DEBUG === '1' && e && e.stack) ctx.err(e.stack + '\n');
    const msg = String(e && e.message ? e.message : e).split('\n')[0];
    ctx.err(`flakeproof: ${e instanceof UsageError ? '' : 'error: '}${msg}\n`);
    return EXIT.USAGE;
  }
}
