# flakeproof — Spec v1 (source of truth)

> Find, prove and fence off flaky tests. Any language, any framework that writes JUnit XML. Local-first, zero services.

## Product
- CLI `flakeproof` (npm package `flakeproof`, `npx flakeproof`). Node >= 20, pure ESM JavaScript (`.js`, JSDoc types), no build step.
- Runtime dependencies: only `fast-xml-parser` (^4). Everything else is Node built-ins (`node:util` parseArgs, `node:test` for tests).
- Works on Windows, macOS, Linux (use `path`, no shell-specific assumptions except where a user command is run via `shell: true`).
- Tests: `node --test` (`npm test`). Every test file name / describe block carries the feature id, e.g. `describe('OZ-001 junit parser', ...)`.
- Every source file header comment lists the OZ ids it implements.

## Folder layout
```
bin/flakeproof.js          # #!/usr/bin/env node -> import('../src/cli.js').main(process.argv.slice(2))
src/cli.js                 # OZ-009 arg parsing + command dispatch
src/parsers/junit.js       # OZ-001
src/store.js               # OZ-002
src/runner.js              # OZ-003 hunt + OZ-008 guard (process execution)
src/analyze/score.js       # OZ-004
src/analyze/cluster.js     # OZ-005
src/report/terminal.js     # OZ-006
src/report/markdown.js     # OZ-006
src/report/html.js         # OZ-006
src/report/json.js         # OZ-006
src/quarantine.js          # OZ-007
src/config.js              # OZ-010
src/ci.js                  # OZ-009 GitHub Actions helpers
src/util/glob.js           # tiny glob (no deps) used by store/runner/cli
test/**                    # node:test files + fixtures
examples/                  # OZ-012 demo suites
action.yml                 # OZ-009 composite GitHub Action
```

## Data contracts (all modules MUST use these shapes)

### TestCase (output of parser) — OZ-001
```js
{
  id: string,          // stable id, whitespace collapsed:
                       //   meaningful classname      -> `${classname}::${name}`
                       //   generic classname ("test", as written by node:test) or empty -> enclosing testsuite path:
                       //     `${suite}::${name}`, nested describes `A > B::${name}`, top-level test -> just name
                       //   classname === name (jest-junit default) -> just name (never `x::x`)
  name: string,
  classname: string,   // '' if absent
  suite: string,       // nearest <testsuite name>, '' if absent
  file: string|null,   // file attr on testcase or testsuite, else null
  status: 'passed'|'failed'|'error'|'skipped',
  durationMs: number|null,
  message: string|null,   // failure/error message attr or first line of body
  details: string|null,   // failure/error body text (stack), truncated to 8000 chars
  attempts: Array<{ status: 'failed'|'error', message: string|null, details: string|null }>
       // extra failed attempts reported by the tool itself in the same run
       // (Surefire <flakyFailure>/<flakyError>/<rerunFailure>/<rerunError>; Gradle/pytest-rerunfailures duplicated testcases with same id in one file)
}
```
`parseJUnit(xmlString, { sourceName }) -> { cases: TestCase[], warnings: string[] }`
- Supports root `<testsuites>` or `<testsuite>`; nested testsuites; pytest, jest-junit, vitest, go-junit-report, Maven Surefire/Failsafe, Gradle, PHPUnit, Node `--test-reporter=junit`, dotnet JunitXml logger.
- node:test: real output nests `<testsuite>` per describe and writes `classname="test"` on every case, hence the suite-path rule above (same test name in two describes stays two tests). A `failure="..."`/`error="..."` attribute on `<testcase>` without a child element counts as a failure.
- Duplicate testcase with same id in the same file: merge into ONE TestCase; final status = last occurrence's status; earlier failed occurrences go to `attempts`.
- Must not resolve external entities; must not hang on entity-expansion bombs (disable entity processing beyond the 5 XML builtins). Malformed XML -> throw `Error` with message starting `Invalid JUnit XML`.
- `parseJUnitFile(path)` convenience (reads utf8, strips BOM).

### Run (history record) — OZ-002
One JSON object per line in `.flakeproof/history.ndjson` (append-only):
```js
{
  v: 1,
  runId: string,         // sha256 of sorted (source file contents) -> first 16 hex; ingesting the same reports twice is a no-op
  at: string,            // ISO timestamp
  commit: string|null,   // --commit, else env GITHUB_SHA/CI_COMMIT_SHA, else `git rev-parse HEAD`, else null
  branch: string|null,
  label: string|null,    // e.g. 'hunt#3', 'ci'
  sources: string[],     // report file paths (relative to cwd, forward slashes)
  cases: Array<{ id, file, status, durationMs, message, details, attempts: number /* count */, attemptMessages: string[] }>
}
```
`store.js`: `loadHistory(path) -> Run[]` (skips corrupt lines with a warning, never throws on a bad line), `appendRun(path, run) -> {appended:boolean}` (idempotent by runId; creates dir; write via append), `buildRun({ files, commit, branch, label, cwd }) -> Run`.

### TestStats (output of score) — OZ-004
`analyze(runs: Run[], opts) -> { tests: TestStats[], summary }`
```js
TestStats = {
  id, file,
  runs: number, passed: number, failed: number /* failed+error */, skipped: number,
  retriedPass: number,     // runs where final=passed but attempts>0
  flips: number,           // status changes (passed<->failed) between consecutive runs in time order, ignoring skipped
  sameCommitMixed: boolean,// at least one commit has both pass and fail (or retriedPass)
  failRate: number,        // failed / (passed+failed); 0 if none
  failRateCI: [number, number], // Wilson 95% interval
  durationMs: { mean: number|null, p95: number|null, cv: number|null },
  status: 'flaky'|'broken'|'stable'|'skipped'|'insufficient',
  flakeScore: number,      // 0..100, see below
  lastSeen: string, lastStatus: string,
  timeline: Array<{ at, commit, status: 'passed'|'failed'|'skipped'|'retried' }>, // last 50
  signatures: Signature[]  // from cluster.js, sorted by count desc
}
summary = { runs, tests, flaky, broken, stable, skipped, insufficient, commits, from, to }
```
Classification (opts.minRuns default 3):
- `skipped`: every observation skipped.
- `insufficient`: non-skipped observations < minRuns AND no retriedPass AND not sameCommitMixed.
- `flaky`: retriedPass>0 OR sameCommitMixed OR (flips>=2 when commit info is null for all runs).
- `broken`: last 3 non-skipped observations all failed and not flaky.
- else `stable`.
flakeScore = round(100 * min(1, 0.5*entropy + 0.3*min(1, flips/ (n-1)) + 0.2*(retriedPass>0?1:0))) where entropy = binary entropy of failRate (0..1); 0 for stable/skipped/insufficient-without-signal. Document formula in docs/SCORING.md.

### Signature (cluster) — OZ-005
`normalizeMessage(text) -> string` replaces: ISO dates/times, UUIDs, hex >= 6 chars (0x..), numbers, quoted temp paths, absolute paths -> `<path>`, ports `:12345` -> `:<n>`, memory addresses; collapses whitespace; trims to 300 chars.
`clusterFailures(observations) -> Signature[]`
```js
Signature = { fingerprint: string /* sha1(normalized) first 10 hex */, normalized: string, sample: string, count: number, hint: Hint|null }
Hint = 'timeout'|'async-race'|'network'|'time-dependent'|'randomness'|'resource-leak'|'order-dependent'|'external-service'
```
Hints are keyword heuristics (e.g. /timed? ?out|timeout|exceeded/i -> timeout; ECONNREFUSED|ECONNRESET|socket hang up|ENOTFOUND -> network; EADDRINUSE|too many open files|EMFILE -> resource-leak; Date|clock|timezone|DST|midnight -> time-dependent; random|seed|shuffle -> randomness; race|deadlock|concurrent|not yet|act\(|flush -> async-race; 503|502|rate limit|429 -> external-service). Each hint has a short fix suggestion string exported as `HINT_ADVICE`.

### Quarantine — OZ-007
File `flakeproof.quarantine.json` at repo root (path configurable):
```json
{ "version": 1, "tests": [ { "id": "...", "reason": "...", "added": "2026-12-17", "expires": "2027-01-17" | null, "owner": null | "name", "issue": null | "url" } ] }
```
API: `loadQuarantine(path)`, `saveQuarantine(path, q)` (stable sorted output, 2-space JSON, trailing newline, atomic write: tmp + rename), `addEntry`, `removeEntry`, `isQuarantined(q, id, now) -> { quarantined: boolean, expired: boolean, entry }`, `suggest(stats, { minScore }) -> entries` for flaky tests not yet quarantined. Matching: exact id, or entry id ending with `*` as prefix wildcard.

### Config — OZ-010
`flakeproof.config.json` (optional) found by walking up from cwd to git root:
```json
{ "junit": ["**/junit*.xml", "**/TEST-*.xml"], "history": ".flakeproof/history.ndjson", "quarantine": "flakeproof.quarantine.json", "minRuns": 3, "failOnFlaky": false, "maxFlakeScore": 100, "ignore": ["node_modules/**", ".git/**"] }
```
`loadConfig(cwd) -> { config, path|null }` merges defaults; validates types and throws `Error('Invalid config: ...')` listing problems. CLI flags override config.

## CLI — OZ-009
```
flakeproof ingest [globs...] [--each] [--commit SHA] [--branch B] [--label L]
flakeproof hunt --runs N [--junit 'reports/junit-{run}.xml'] [--keep-going] [--timeout 600] -- <test command with optional {run}>
flakeproof report [--format terminal|markdown|html|json] [--out FILE] [--min-runs 3] [--fail-on-flaky] [--top 20]
flakeproof guard [--junit globs] -- <test command>
flakeproof quarantine list|add <id> [--reason R] [--days 30] [--owner O] [--issue URL]|remove <id>|suggest [--min-score 30] [--apply]
flakeproof init      # writes flakeproof.config.json (if absent) + .gitignore hint
flakeproof --help | --version | <cmd> --help
```
Exit codes: 0 ok; 1 failures (guard: non-quarantined failures; report --fail-on-flaky: flaky found); 2 usage/config error; 3 no reports found when required.

`ingest` records all matched files as ONE run. The same test id appearing in several SOURCE FILES of one run is not a retry: the worst status wins, no attempts are added, and ingest warns and suggests `--each`. `ingest --each` records every file as its own run (same commit; idempotent per file) - use it for junit-1..N.xml left behind by earlier hunts. Repeats inside the same file (pytest-rerunfailures, Surefire reruns) are still retries. Integer options (`--runs`, `--timeout`, `--top`, ...) reject negative, zero-below-minimum and non-numeric values with exit 2, including `--runs -3`.

### hunt — OZ-003
Runs the command N times sequentially (`shell: true`, inherits env plus `FLAKEPROOF_RUN=<i>`), replaces `{run}` in command and junit pattern with i. After each run, collects junit files (pattern or config globs, only files modified after run start), builds a Run with label `hunt#i`, appends. Test command non-zero exit is expected (failures) and is not an error; a run producing no reports is a warning (counts as error if ALL runs produce none -> exit 3). Prints a live one-line progress per run and a final terminal report restricted to this hunt's runs plus overall history. Timeout kills the process tree (Windows: `taskkill /T /F`; POSIX: detached process group, `process.kill(-pid)`).

### guard — OZ-008
Runs the command once; collects junit files written after start; parses; computes failures. The report is trusted over the exit code: if the command exits 0 but the report contains non-quarantined failed/error tests -> exit 1 with `command exited 0 but report contains failures` (all-quarantined -> exit 0). If the reports contain 0 tests -> warning `no tests found in reports - check your --junit path`, exit code equals the command's, run not recorded. Otherwise if command exit 0 -> exit 0. If no reports found -> exit with the command's exit code (fail safe) and warning. If every failed/error test is quarantined (non-expired) -> exit 0, print which were ignored, emit GitHub `::warning` annotations. Else exit 1 listing non-quarantined failures. Expired entries do NOT protect (print notice). Also appends the run to history unless `--no-record`.

### CI helpers — OZ-009
`ci.js`: `isGitHubActions(env)`, `annotation(level, message, {file,title})` escaping per GitHub rules (%, \r, \n; and for properties also : and ,), `writeStepSummary(markdown, env)` appends to `GITHUB_STEP_SUMMARY` if set.

## Reports — OZ-006
All reporters take `{ tests, summary }` from analyze plus `{ quarantine, now, top }`.
- terminal: colored (respect `NO_COLOR`, `TERM=dumb` and non-TTY), table of flaky then broken, columns: score, fail%, runs, flips, test id (truncated), hint. Summary line.
- markdown: GitHub-flavored; summary table, flaky table with `<details>` for signatures; marks quarantined tests 🔒 (only emoji allowed).
- Counts in prose are pluralised (`1 run`, `1 commit`, `1 test`).
- json: `{ version: 1, generatedAt, summary, tests }` stable sorted.
- html: single self-contained file, no external requests, inline CSS/JS, light+dark (prefers-color-scheme), sortable/filterable table, per-test timeline as colored squares, expandable signatures with hint advice. default `top` is 500; flaky and broken rows are never cut, only the stable/insufficient/skipped tail is, and then a note `showing N of M tests - use --top to show all` is printed and the counter reads `n / rows tests (of M total)`; cards always show the full summary. ALL dynamic text HTML-escaped (test names come from untrusted XML). Data embedded as JSON inside `<script type="application/json">` with `<` escaped as `\u003c`.

## Non-goals v1
No server, no database, no network calls, no AI calls, no auto-editing of test code.

## Packaging — OZ-013 / Text — OZ-014
- OZ-013: `prepack` generates a temporary root `README.md` from `docs/README.md` with absolute GitHub links (npm page shows it); `postpack` removes it. Root README is never committed.
- OZ-014: all user-facing counts use `plural(n, word)` from `src/util/plural.js`.
