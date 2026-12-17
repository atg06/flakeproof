# Scoring and classification (OZ-004, OZ-005)

flakeproof reads the append-only run history, orders runs by their `at` timestamp (ties keep file order) and builds one observation list per test id.

## Per-test statistics

| Field | Meaning |
|---|---|
| `runs` | Observations of the test (including skipped). |
| `passed` / `failed` / `skipped` | `failed` counts both `failed` and `error`. |
| `retriedPass` | Runs whose final status is passed but the tool reported failed attempts (Surefire reruns, pytest-rerunfailures, ...). |
| `flips` | Pass/fail changes between consecutive non-skipped observations in time order. |
| `sameCommitMixed` | Some commit has both a pass and a fail for this test. A retried pass counts as both. Needs a known commit. |
| `failRate` | `failed / (passed + failed)`, 0 if there is no data. |
| `failRateCI` | Wilson 95% score interval (z = 1.96) for `failRate`, clamped to [0, 1]. 0 failures gives a lower bound of exactly 0, all failures an upper bound of exactly 1. |
| `durationMs` | `mean`, `p95` (nearest rank) and `cv` (population standard deviation / mean) over observations that have a duration. |
| `timeline` | Last 50 observations: `passed`, `failed`, `skipped` or `retried`. |
| `signatures` | Failure clusters (see below) from failed/error observations plus every `attemptMessages` entry. |

## Classification

Let `n = passed + failed` and `minRuns` default to 3. The first matching rule wins:

1. `skipped`: `n = 0` (every observation skipped).
2. `insufficient`: `n < minRuns` and no retried pass and not `sameCommitMixed`.
3. `flaky`: `retriedPass > 0`, or `sameCommitMixed`, or (`flips >= 2` and every observation of the test has no commit information).
4. `broken`: the last 3 non-skipped observations all failed.
5. `stable`: everything else.

Tests are sorted by status (flaky, broken, insufficient, stable, skipped), then `flakeScore` descending, then id.

## flakeScore

```
entropy   = -p*log2(p) - (1-p)*log2(1-p)      p = failRate, 0 when p is 0 or 1
flipTerm  = min(1, flips / (n - 1))           0 when n <= 1
retryTerm = retriedPass > 0 ? 1 : 0
flakeScore = round(100 * min(1, 0.5*entropy + 0.3*flipTerm + 0.2*retryTerm))
```

The score is computed for `flaky` and `broken` tests and is 0 for `stable`, `skipped` and `insufficient` tests. A test failing half the time and alternating gets 80 (100 with a retried pass); a test that passed once after an in-run retry gets 20.

## Failure clustering

`normalizeMessage` makes messages with the same root cause identical by replacing: absolute and quoted temp paths (`<path>`), UUIDs, ISO dates/times, IPv4 addresses, `0x` hex and bare hex strings of 6+ characters containing a digit, ports (`:<n>`) and numbers. Whitespace is collapsed and the result is cut to 300 characters. The fingerprint is the first 10 hex characters of the SHA-1 of the normalized text. A signature keeps the first raw message as `sample`.

`hint` is a keyword heuristic over the raw sample: `resource-leak`, `network`, `external-service`, `timeout`, `async-race`, `time-dependent`, `randomness`, `order-dependent` (first match wins, in that order). `HINT_ADVICE` holds a one-line suggestion for each.

## Limitations

- A single run never convicts a test: with fewer than `minRuns` observations and no retry/same-commit signal the test is `insufficient`, even if it failed.
- Without commit information flakiness is inferred from flips only, so a real regression followed by a fix can look flaky. Pass `--commit` (or run in CI) for reliable results.
- With known, distinct commits a pass/fail flip is treated as a code change, not flakiness, until the same commit shows both outcomes.
- `broken` needs 3 consecutive failures; a test that has only just started failing is `insufficient` or `stable` until then.
- Hints are heuristics on message text. They can be wrong, miss real causes, or match unrelated words. Treat them as a starting point.
- A retry is a repeat inside ONE report file (or a tool-reported rerun). The same test id in several report files of one run is not a retry (worst status kept); record separate executions as separate runs (`hunt`, `ingest --each`).
- Hint rules are word-bounded heuristics: e.g. `timeout` needs a real timeout/deadline/time-limit phrase (not `setTimeout` or `Maximum call stack size exceeded`), `Date` is matched case-sensitively, HTTP 429/502/503 need an HTTP/status context.
- Normalization can merge distinct failures that differ only in numbers or paths, and split identical ones whose text contains other random tokens.
- Wilson intervals assume independent runs; reruns on shared state or the same machine are correlated.
