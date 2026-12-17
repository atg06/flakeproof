# Contributing to flakeproof

Thanks for helping. flakeproof is a small Node.js CLI with one runtime dependency (`fast-xml-parser`). Keep changes small, tested and documented.

## Setup

- Node.js 20 or newer (CI runs 20 and 22 on Linux, Windows and macOS).
- `npm ci`
- `npm test` runs `node --test` with no arguments. Do not add directory arguments: Node 20 and Node 22 interpret them differently.

## The OZ-### rule

Every feature has an id in the form `OZ-###`, listed in [SPEC.md](SPEC.md).

- Each source file header lists the ids it implements.
- Each test file or `describe` block carries the id of the feature it tests, for example `describe('OZ-001 junit parser', ...)`.
- A feature without a test is not finished.
- A new feature gets a new id in SPEC.md before the code is written.

## Adding a JUnit format or parser change

1. Capture a real report from the tool. Run the tool itself and save its output. Do not hand-write or guess the XML, and do not trim attributes that the tool really emits.
2. Put the file in `test/fixtures/junit/` with a descriptive name, such as `vitest.xml` or `gradle.xml`.
3. Add a test in `test/parser.test.js` that asserts the parsed ids, statuses, and retry handling for that fixture.
4. Make the change in `src/parsers/junit.js`. Keep XML entity processing off: DOCTYPE entity declarations must never be expanded.
5. Run `npm test` on your platform. Note the Node version you used in the pull request.

## Other guidelines

- Do not add runtime dependencies without discussion.
- Tests use fake data only. Do not run flakeproof against production systems.
- Do not commit generated reports, `.flakeproof/` history, or `reports/`.
- New Markdown files belong in `docs/` only.
- Keep commit messages and pull request descriptions specific: which OZ ids changed, and which tests prove it.

## Releasing

The README lives in `docs/README.md`, but npm only renders a README from the package root. `npm pack` and `npm publish` therefore run `scripts/prepack-readme.js` (the `prepack` script), which writes a temporary root `README.md` with all relative links and images rewritten to absolute GitHub URLs, and `postpack` deletes it again; the file is git-ignored and only removed if it carries the generated marker on its first line. Never edit or commit a root `README.md`; edit `docs/README.md` instead, and check the result with `npm pack --dry-run`.

## Pull requests

- One logical change per pull request.
- Include the output of `npm test`.
- If the change affects CLI flags or output, update the `--help` text, `docs/README.md`, and `docs/CHANGELOG.md`.
