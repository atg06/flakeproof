# Changelog

All notable changes to this project are documented here. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Unreleased

### Added

- OZ-023 `quarantine clean [--stable-runs N] [--apply]`: removes expired, healed and missing quarantine entries (dry run by default).
- OZ-024 CODEOWNERS support: owner per test in reports (terminal, markdown, html, json), by-owner summary, owner filled into new quarantine entries. Config key `codeowners`.
- OZ-025 `badge` command: SVG flake badge for READMEs, all text XML-escaped.
- OZ-026 `mcp` command: read-only MCP server over stdio with five tools.
- OZ-027 `explain <test>` with co-failure analysis (tests that fail in the same runs).
- OZ-028 `timeouts` command and config key `testTimeoutMs`: tests running close to the timeout limit.
- OZ-029 .NET TRX and CTRF JSON report support, detected automatically; shared hardened XML loader.

### Changed

- Plural forms are consistent across CLI output (`1 test`, `1 file`, `1 run`, `1 failure` instead of `test(s)` or `1 tests`) through the shared `plural()` helper in `src/util/plural.js`.
- The npm tarball now contains a `README.md`: `prepack` generates it from `docs/README.md` with absolute GitHub links and `postpack` removes it again.
- README and README.tr: test ids in examples now follow the suite-path rule (`checkout demo::cart shows all items`) instead of `test::...`, including the quarantine example and wildcard example.
- README: example `hunt` output regenerated from the demo run in `docs/assets/terminal.txt`.
- README: report screenshots (`report-light.png`, `report-dark.png`, `report-detail-dark.png`) regenerated from the demo HTML report.

### Documentation

- README and README.tr: added a "Test ids" section (classname::name, suite path for generic classnames).
- README and README.tr: documented `ingest --each` and guard's exit 1 when the command exits 0 but the report contains failures.

## 0.1.0 - 2026-12-17

First release.

### Added

- JUnit XML parser for pytest, Jest (jest-junit), Vitest, go-junit-report, Maven Surefire and Failsafe, Gradle, PHPUnit, node:test, and the .NET JunitXml logger. Supports nested suites, duplicate test cases with reruns, and BOM-prefixed files.
- Append-only run history in `.flakeproof/history.ndjson`. Recording the same reports twice is a no-op.
- `hunt`: runs a test command N times, records every run, and reports on the result. Supports `{run}` placeholders, `FLAKEPROOF_RUN`, and a per-run timeout that kills the whole process tree.
- `ingest`: records existing JUnit files as one run.
- `guard`: runs tests once and fails only on failures that are not quarantined. Falls back to the command's own exit code when reports are missing.
- `quarantine`: `list`, `add`, `remove` and `suggest` (with `--apply`). Entries expire after 30 days by default; trailing `*` prefix wildcards are supported.
- `report` in terminal, Markdown, HTML and JSON formats. The HTML report is a single self-contained file with light and dark themes.
- Per-test flake score (0 to 100), with Wilson 95% failure-rate intervals, flip counts and duration statistics. Details in `docs/SCORING.md`.
- Failure clustering by normalised message, with keyword hints and fix suggestions.
- `init` writes `flakeproof.config.json`.
- Composite GitHub Action (`action.yml`) with `guard`, `hunt` and `report` modes, and GitHub Actions annotations.
- Demo suites for node:test and pytest in `examples/`.
