# Find, prove and fence off flaky tests

**flakeproof** is a local-first CLI. It reads the JUnit XML your test runner already writes, records every run, shows which tests flip between pass and fail, and quarantines them so CI stops failing on known noise. It works with any language or framework that can write JUnit XML.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/report-dark.png">
  <img alt="flakeproof HTML report listing flaky tests with scores, fail rates and failure hints" src="docs/assets/report-light.png">
</picture>

[![CI](https://github.com/atg06/flakeproof/actions/workflows/ci.yml/badge.svg)](https://github.com/atg06/flakeproof/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/flakeproof.svg)](https://www.npmjs.com/package/flakeproof)
[![license](https://img.shields.io/github/license/atg06/flakeproof.svg)](LICENSE)

## Why

A flaky test fails for reasons unrelated to the code under test. When red builds are often noise, people rerun them, merge around them, or stop reading failures. The cost is hard to measure exactly, but it shows up as reruns, delayed merges and real failures that get ignored.

flakeproof makes the pattern visible. It runs a test command several times, counts how often each test flips, and separates a test that is unreliable from a commit that broke it. Quarantined tests stay in the report, but they no longer fail the build.

## Quick start

Requires Node.js 20 or newer. Until the first npm release, run `node bin/flakeproof.js` from a clone in place of `npx flakeproof`.

```bash
# 1. Run your tests 10 times; every run's JUnit XML is recorded (mkdir -p reports first)
npx flakeproof hunt --runs 10 --junit 'reports/junit-{run}.xml' -- pytest -q --junitxml=reports/junit-{run}.xml

# 2. See the flaky and broken tests
npx flakeproof report

# 3. Quarantine a flaky test (id is classname::name, as shown by report) and guard the build
npx flakeproof quarantine add "tests.test_checkout::test_cart_loads" --reason "timing, see #12"
npx flakeproof guard -- pytest -q --junitxml=reports/junit.xml
```

Example output from `hunt` (the demo suite in `examples/node-test`, 12 runs):

```
[1/12] exit 1, 5 tests, 1 failed (0.1s)
[2/12] exit 1, 5 tests, 1 failed (0.1s)
[3/12] exit 1, 5 tests, 1 failed (0.1s)
[4/12] exit 1, 5 tests, 1 failed (0.1s)
[5/12] exit 0, 5 tests, 0 failed (0.1s)
[6/12] exit 1, 5 tests, 3 failed (0.1s)
[7/12] exit 0, 5 tests, 0 failed (0.1s)
[8/12] exit 0, 5 tests, 0 failed (0.1s)
[9/12] exit 1, 5 tests, 1 failed (0.1s)
[10/12] exit 1, 5 tests, 2 failed (0.1s)
[11/12] exit 1, 5 tests, 1 failed (0.1s)
[12/12] exit 1, 5 tests, 1 failed (0.1s)

Hunt result (12 runs recorded):
Flaky tests (4)
SCORE  FAIL%  RUNS FLIPS  TEST                                                          HINT
   65  33.3%    12     7  checkout demo::cart loads within the time budget              timeout
   57    25%    12     6  checkout demo::cart shows all items                           
   54    25%    12     5  checkout demo::invoice date matches the server clock          time-dependent
   43  16.7%    12     4  checkout demo::payment gateway call succeeds                  network

5 tests in 12 runs: 4 flaky, 0 broken, 1 stable, 0 insufficient data, 0 skipped, 2026-12-17 to 2026-12-17
History: 12 runs, 4 flaky test(s) overall. Next: flakeproof report, flakeproof quarantine suggest
```

## JUnit output per framework

flakeproof reads JUnit XML. Configure your runner to write it, and point `--junit` at the same path.

| Framework | Command that writes JUnit XML |
|---|---|
| pytest | `pytest --junitxml=reports/junit.xml` |
| Jest | `JEST_JUNIT_OUTPUT_FILE=reports/junit.xml npx jest --reporters=default --reporters=jest-junit` (needs the `jest-junit` package) |
| Vitest | `npx vitest run --reporter=junit --outputFile=reports/junit.xml` |
| node:test | `node --test --test-reporter=junit --test-reporter-destination=reports/junit.xml` |
| Go | `go test -v ./... 2>&1 \| go-junit-report -set-exit-code > reports/junit.xml` (or `gotestsum --junitfile reports/junit.xml`) |
| Maven Surefire | Writes `target/surefire-reports/TEST-*.xml` by default; the default config pattern `**/TEST-*.xml` finds it |
| Gradle | Writes `build/test-results/test/TEST-*.xml` by default |
| PHPUnit | `phpunit --log-junit reports/junit.xml` |
| .NET | `dotnet test --logger "junit;LogFilePath=reports/junit.xml"` (needs the JunitXml.TestLogger package) |
| cargo-nextest | Add `[profile.ci.junit] path = "junit.xml"` to `.config/nextest.toml`, then `cargo nextest run --profile ci` |

### Test ids

A test id is `classname::name`, as `report` and the quarantine file show it. When the JUnit `classname` is generic (`test`, which node:test writes on every case) or empty, flakeproof uses the enclosing suite path instead, so the demo test is `checkout demo::cart shows all items`. Nested describes join with ` > `, giving `A > B::name`. A top-level test with no suite is just its name. When `classname` equals `name` (the jest-junit default), the id is just the name, never `x::x`.

## Commands

```
flakeproof hunt [--runs N] [--junit PATTERN] [--keep-going] [--timeout SEC] [--verbose] -- <test command>
flakeproof ingest [globs...] [--each] [--commit SHA] [--branch B] [--label L]
flakeproof report [--format terminal|markdown|html|json] [--out FILE] [--min-runs 3] [--top 20] [--fail-on-flaky]
flakeproof guard [--junit PATTERN] [--no-record] [--timeout SEC] -- <test command>
flakeproof quarantine list | add <id> [--reason R] [--days 30] [--owner O] [--issue URL] | remove <id> | suggest [--min-score 30] [--apply] | clean [--stable-runs 10] [--apply]
flakeproof explain <test> [--format terminal|json] [--limit-ms N]
flakeproof timeouts [--limit-ms 5000] [--ratio 0.8] [--format terminal|json]
flakeproof badge [--out flakeproof-badge.svg] [--label TEXT] [--include-quarantined]
flakeproof mcp
flakeproof init
```

- **hunt** runs the command `--runs` times (default 10) and records each run. `{run}` in the command and in `--junit` is replaced by the run number; `FLAKEPROOF_RUN` is also set. A failing test command is expected, not an error.
- **ingest** records existing JUnit reports as one run. Ingesting the same report contents twice changes nothing. `--each` records every file as its own run, for example `junit-1.xml` to `junit-N.xml` left by earlier hunts.
- **report** analyses the history. `--format html` writes `flakeproof-report.html` unless `--out` is given.
- **guard** runs the command once and fails only on failures that are not quarantined. Each run is recorded unless `--no-record` is set. If the command exits 0 but the report still has non-quarantined failures, guard exits 1 and prints `(command exited 0 but report contains failures)`.
- **quarantine** manages the quarantine file. `suggest --apply` writes the suggestions to it.
- **quarantine clean** lists entries that can be removed: expired, healed (no failure in the last `--stable-runs` runs since they were added) or missing (the test is no longer reported). Nothing is removed without `--apply`.
- **explain** shows one test in detail: score, failure signatures with advice, owner, and other tests that tend to fail in the same runs (a hint of a shared resource or an order dependency).
- **timeouts** lists tests whose 95th percentile duration is close to the timeout limit (`testTimeoutMs`, default 5000 ms), so you can fix them before they start failing.
- **badge** writes an SVG with the number of flaky (non-quarantined) tests. Add it to your README with `![flaky tests](flakeproof-badge.svg)`.
- **mcp** runs a read-only Model Context Protocol server on stdin/stdout so AI assistants can query the history (`flakeproof_summary`, `flakeproof_explain`, `flakeproof_near_timeouts`, `flakeproof_quarantine_list`, `flakeproof_quarantine_cleanup_plan`). Client config: `{ "command": "npx", "args": ["flakeproof", "mcp"] }`.
- **init** writes `flakeproof.config.json` with the defaults. It never overwrites an existing file.

Run `flakeproof <command> --help` for every option.

## GitHub Actions

Use the composite action at the repository root (`action.yml`). It installs Node.js and runs flakeproof in one of three modes: `guard`, `hunt` or `report`.

```yaml
name: tests
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: pip install pytest
      - uses: atg06/flakeproof@v0.1.0
        with:
          mode: guard
          command: pytest -q --junitxml=reports/junit.xml
          junit: reports/junit.xml
```

Inputs: `mode` (guard, hunt or report), `command`, `junit`, `runs` (hunt, default 10), `fail-on-flaky` (report), `working-directory` and `node-version` (default 20).

Plain CLI in any CI system:

```yaml
      - run: npx --yes flakeproof guard -- pytest -q --junitxml=reports/junit.xml
```

History lives in `.flakeproof/history.ndjson` on the machine that ran the tests. CI runners start clean, so keep that file with `actions/cache` or upload it as an artifact if you want trends across builds.

## Quarantine file

`flakeproof.quarantine.json` at the repository root lists tests whose failures `guard` tolerates:

```json
{
  "version": 1,
  "tests": [
    {
      "id": "checkout demo::cart shows all items",
      "reason": "demo",
      "added": "2026-12-17",
      "expires": "2027-01-16",
      "owner": null,
      "issue": null
    }
  ]
}
```

- Entries expire after 30 days by default. `--days 0` means they never expire.
- An expired entry protects nothing, and `guard` prints a notice when it ignores one.
- A trailing `*` in an id is a prefix wildcard, for example `checkout demo::cart*`.

## Configuration

`flakeproof.config.json` is optional. flakeproof looks for it from the current directory up to the git root. Keys and defaults:

```json
{
  "junit": ["**/junit*.xml", "**/TEST-*.xml", "**/*.trx", "**/ctrf-report.json"],
  "history": ".flakeproof/history.ndjson",
  "quarantine": "flakeproof.quarantine.json",
  "minRuns": 3,
  "failOnFlaky": false,
  "maxFlakeScore": 100,
  "ignore": ["node_modules/**", ".git/**"],
  "testTimeoutMs": 5000,
  "codeowners": null
}
```

Command-line flags override the file.

### Report formats

JUnit XML, .NET TRX (`dotnet test --logger trx`) and CTRF JSON (`ctrf-report.json`) are detected automatically by content, so `ingest`, `hunt` and `guard` accept all three.

### Code owners

If a `CODEOWNERS` file exists (`.github/CODEOWNERS`, `CODEOWNERS`, `docs/CODEOWNERS`; or the path in `codeowners`), every test gets the owner of its file. Reports show the owner and a by-owner summary, and new quarantine entries get that owner.

## How tests are scored

Each test gets a `flakeScore` from 0 to 100. The score combines how mixed the pass/fail results are, how often the status flips between consecutive runs, and whether a retried test passed. Each test is then classed as flaky, broken, stable, or insufficient data. A single failure never convicts a test, and a pass/fail change between different commits counts as a code change until the same commit shows both outcomes. The exact formula and limits are in [SCORING.md](docs/SCORING.md).

## Exit codes

| Code | Meaning |
|---|---|
| 0 | OK |
| 1 | Failures found: `guard` found a non-quarantined failure, or `report --fail-on-flaky` found a flaky test |
| 2 | Usage or config error |
| 3 | No JUnit reports found when they were required |

If `guard` finds no readable reports, or cannot read them, it returns the test command's own exit code.

## Demo

Two demo suites are in `examples/`: [node-test](examples/node-test) and [pytest](examples/pytest).

The demo tests fail on purpose, and the failures are deterministic simulations, not bugs in real code. Each test reads `FLAKEPROOF_RUN`, which `hunt` sets to the run number, and fails on fixed run numbers (for example every third run). Without `FLAKEPROOF_RUN` every test passes. To try it (requires `flakeproof` on your PATH):

```bash
cd examples/node-test
npm run demo
```

For the pytest demo, create `reports/` first and run the command from the header of `examples/pytest/test_checkout.py`.

## Privacy

flakeproof makes no network calls and sends no telemetry. It needs no account and uploads nothing. Its data stays in `.flakeproof/` and in the report files you write. It runs your test command through your shell, so the command you pass is the one that runs.

## How it compares

- Local-first: no account, no server, no upload.
- Any language or framework that writes JUnit XML.
- One CLI that covers measuring, quarantining and guarding in one tool.
- One runtime dependency, `fast-xml-parser`.

## More

- [Türkçe kısa rehber](docs/README.tr.md)
- [CHANGELOG](docs/CHANGELOG.md), [CONTRIBUTING](docs/CONTRIBUTING.md), [SECURITY](docs/SECURITY.md), [CODE_OF_CONDUCT](docs/CODE_OF_CONDUCT.md)
- [SPEC](docs/SPEC.md) and [SCORING](docs/SCORING.md)
- [action.yml](action.yml)

## License

Apache-2.0. See [LICENSE](LICENSE).
