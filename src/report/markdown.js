// OZ-006 markdown reporter (GitHub step summary friendly).
import { lookupQuarantine, plural, sortTests, pct, hintOf, truncate, emptyMessage, normalizeInput, ownerSummary } from './common.js';

const LOCK = '\u{1F512}';
const cell = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// inside a table cell GFM splits on "|" even within backticks: escape it as "\\|"
const tcode = (s) => code(s).replace(/\|/g, '\\|');
const code = (s) => '`' + String(s ?? '').replace(/`/g, "'").replace(/[\r\n]+/g, ' ') + '`';

export function render(data, opts = {}) {
  const { tests, summary } = normalizeInput(data);
  const top = Number.isFinite(opts.top) && opts.top > 0 ? opts.top : 20;
  const sorted = sortTests(tests);
  const out = ['## flakeproof report', ''];

  out.push('| Runs | Tests | Flaky | Broken | Stable | Insufficient | Skipped |', '| ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  out.push(`| ${summary.runs ?? 0} | ${summary.tests ?? tests.length} | ${summary.flaky ?? 0} | ${summary.broken ?? 0} | ${summary.stable ?? 0} | ${summary.insufficient ?? 0} | ${summary.skipped ?? 0} |`, '');

  const hasOwners = tests.some((t) => t.owner);
  const section = (title, rows) => {
    if (!rows.length) return;
    out.push(`### ${title} (${rows.length})`, '', `| Score | Fail % | Runs | Flips | Test | Hint |${hasOwners ? ' Owner |' : ''}`, `| ---: | ---: | ---: | ---: | --- | --- |${hasOwners ? ' --- |' : ''}`);
    for (const t of rows.slice(0, top)) {
      const q = lookupQuarantine(opts.quarantine, t.id, opts.now);
      const mark = q.quarantined && !q.expired ? `${LOCK} ` : '';
      out.push(`| ${t.flakeScore ?? 0} | ${pct(t.failRate)} | ${t.runs} | ${t.flips} | ${mark}${tcode(truncate(t.id, 90))} | ${cell(hintOf(t))} |${hasOwners ? ` ${cell(t.owner || '')} |` : ''}`);
    }
    if (rows.length > top) out.push('', `_... and ${rows.length - top} more_`);
    out.push('');
    for (const t of rows.slice(0, top)) {
      if (!t.signatures || !t.signatures.length) continue;
      out.push('<details>', `<summary>${cell(truncate(t.id, 90))}: ${plural(t.signatures.length, 'failure signature')}</summary>`, '');
      for (const s of t.signatures) {
        out.push(`- ${s.count}x ${s.hint ? `**${cell(s.hint)}** ` : ''}${code(truncate(s.sample || s.normalized, 200))}`);
      }
      out.push('', '</details>', '');
    }
  };
  const flaky = sorted.filter((t) => t.status === 'flaky');
  const broken = sorted.filter((t) => t.status === 'broken');
  section('Flaky tests', flaky);
  section('Broken tests', broken);
  if (!flaky.length && !broken.length) out.push(`${emptyMessage(summary)}.`, '');
  const owners = ownerSummary(tests);
  if (owners.length) {
    out.push('### By owner', '', '| Owner | Flaky or broken |', '| --- | ---: |');
    for (const o of owners.slice(0, top)) out.push(`| ${cell(o.owner)} | ${o.count} |`);
    out.push('');
  }
  const locked = sorted.some((t) => { const q = lookupQuarantine(opts.quarantine, t.id, opts.now); return q.quarantined && !q.expired; });
  if (locked) out.push(`${LOCK} = quarantined`, '');
  return out.join('\n');
}
