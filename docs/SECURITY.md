# Security Policy

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately through GitHub's private vulnerability reporting on this repository: open the **Security** tab and choose **Report a vulnerability**. Include the flakeproof version, the Node.js version, your operating system, and steps to reproduce. We aim to acknowledge reports within a few working days.

## Security features

- **No external entities or entity expansion.** The XML parser runs with entity processing turned off. DOCTYPE declarations are removed before parsing, so entity declarations are never read or expanded. Only the five built-in XML entities and numeric character references are decoded.
- **Escaped HTML output.** The HTML report escapes all dynamic text, including test names and messages, which come from untrusted XML. Embedded JSON escapes `<` so it cannot close the script tag.
- **Bounded input.** Parsing stops at a maximum nesting depth, and stored failure details are truncated.
- **Atomic writes.** Quarantine files are written to a temporary file and then renamed.
- **No network access.** flakeproof does not open network connections and sends no telemetry.

## Scope and trust boundaries

- `hunt`, `guard` and the GitHub Action run the test command you give them through your shell. Only pass commands you trust. flakeproof does not sandbox them.
- JUnit files are treated as data. A malicious report can change displayed text, but it cannot run code.
