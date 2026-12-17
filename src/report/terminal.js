// OZ-006 terminal reporter.
import { lookupQuarantine, plural, sortTests, pct, hintOf, truncate, emptyMessage, normalizeInput, ownerSummary } from './common.js';

const CODES = { red: 31, green: 32, yellow: 33, gray: 90, bold: 1, cyan: 36 };

/**
 * @param {{tests:object[], summary:object}} data
 * @param {{quarantine?:object|null, now?:any, top?:number, color?:boolean, width?:number}} [opts]
 */
export function render(data, opts = {}) {
  const { tests, summary } = normalizeInput(data);
  const useColor = opts.color !== undefined ? !!opts.color
    : !process.env.NO_COLOR && process.env.TERM !== 'dumb' && !!process.stdout.isTTY;
  const c = (name, s) => (useColor ? `\u001b[${CODES[name]}m${s}\u001b[0m` : s);
  const top = Number.isFinite(opts.top) && opts.top > 0 ? opts.top : 20;
  const idWidth = Math.max(20, Math.min(60, opts.width || 60));
  const out = [];

  const sorted = sortTests(tests);
  const shown = (st) => sorted.filter((t) => t.status === st);
  const flaky = shown('flaky');
  const broken = shown('broken');

  const table = (rows, color) => {
    out.push(c('gray', `${'SCORE'.padStart(5)} ${'FAIL%'.padStart(6)} ${'RUNS'.padStart(5)} ${'FLIPS'.padStart(5)}  ${'TEST'.padEnd(idWidth)}  HINT`));
    for (const t of rows.slice(0, top)) {
      const q = lookupQuarantine(opts.quarantine, t.id, opts.now);
      const lock = q.quarantined && !q.expired ? ' [quarantined]' : q.expired ? ' [quarantine expired]' : '';
      const line = `${String(t.flakeScore ?? 0).padStart(5)} ${pct(t.failRate).padStart(6)} ${String(t.runs).padStart(5)} ${String(t.flips).padStart(5)}  ${truncate(t.id, idWidth).padEnd(idWidth)}  ${hintOf(t)}${t.owner ? `  (${t.owner})` : ''}${lock}`;
      out.push(c(color, line));
    }
    if (rows.length > top) out.push(c('gray', `... and ${rows.length - top} more`));
  };

  if (flaky.length) { out.push(c('bold', `Flaky tests (${flaky.length})`)); table(flaky, 'yellow'); out.push(''); }
  if (broken.length) { out.push(c('bold', `Broken tests (${broken.length})`)); table(broken, 'red'); out.push(''); }
  if (!flaky.length && !broken.length) {
    out.push(c('green', emptyMessage(summary)));
    out.push('');
  }
  const owners = ownerSummary(tests);
  if (owners.length) out.push(c('bold', 'By owner: ') + owners.slice(0, top).map((o) => `${o.owner} ${o.count}`).join(', '), '');
  const range = summary.from && summary.to ? `, ${String(summary.from).slice(0, 10)} to ${String(summary.to).slice(0, 10)}` : '';
  out.push(`${plural(summary.tests ?? tests.length, 'test')} in ${plural(summary.runs ?? 0, 'run')}: ` +
    `${c('yellow', `${summary.flaky ?? 0} flaky`)}, ${c('red', `${summary.broken ?? 0} broken`)}, ` +
    `${c('green', `${summary.stable ?? 0} stable`)}, ${summary.insufficient ?? 0} insufficient data, ${summary.skipped ?? 0} skipped${range}`);
  return out.join('\n') + '\n';
}
