// OZ-027 - plain-text "explain" report for one test.
import { pct } from './common.js';

const clip = (s, n) => { s = String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' '); return s.length > n ? s.slice(0, n - 3) + '...' : s; };
const SYM = { passed: '.', failed: 'F', retried: 'R', skipped: '-' };

export function renderExplain(ex) {
  const t = ex.test;
  const out = [];
  out.push(clip(t.id, 300));
  out.push(`  status: ${t.status}${t.status === 'flaky' || t.status === 'broken' ? ` (score ${t.flakeScore})` : ''}`);
  out.push(`  runs: ${t.runs} (${t.passed} passed, ${t.failed} failed, ${t.retriedPass} retried-then-passed, ${t.skipped} skipped); fail rate ${pct(t.failRate)} (95% interval ${pct(t.failRateCI[0])} to ${pct(t.failRateCI[1])})`);
  if (t.file) out.push(`  file: ${clip(t.file, 200)}`);
  if (t.owners && t.owners.length) out.push(`  owner: ${t.owners.join(', ')}`);
  const q = ex.quarantine;
  if (q.entry) out.push(`  quarantine: ${q.expired ? 'EXPIRED' : 'active'}${q.entry.expires ? `, expires ${q.entry.expires}` : ''}${q.entry.reason ? `, ${clip(q.entry.reason, 120)}` : ''}`);
  out.push(`  recent: ${(t.timeline || []).slice(-30).map((x) => SYM[x.status] ?? '?').join('')}  (. pass, F fail, R retried, - skipped)`);
  if (t.signatures && t.signatures.length) {
    out.push('  failure signatures:');
    for (const s of t.signatures.slice(0, 5)) out.push(`    ${s.count}x ${s.hint ? `[${s.hint}] ` : ''}${clip(s.sample || s.normalized, 160)}`);
  }
  for (const a of ex.advice) out.push(`  advice (${a.hint}): ${a.text}`);
  const co = ex.cooccurrence;
  if (co.partners.length) {
    out.push(`  fails together with (target was bad in ${co.targetFailRuns} of ${co.runsWithTarget} runs):`);
    for (const p of co.partners) {
      out.push(`    ${clip(p.id, 100)}: bad together in ${p.shared} runs, ${pct(p.given)} of the time when this test is bad vs ${pct(p.baseline)} otherwise`);
    }
    out.push('  A strong link often means a shared resource (database, port, file, clock) or an order dependency between these tests.');
  } else if (co.targetFailRuns) {
    out.push('  fails together with: no other test fails in the same runs often enough to suggest a link.');
  }
  if (ex.timing) {
    const m = ex.timing;
    out.push(`  timing: p95 ${m.p95Ms} ms, max ${m.maxMs} ms against a ${m.limitMs} ms limit (${Math.round(m.usage * 100)}% used)${m.exceeded ? ' - already exceeded in some runs' : ''}`);
  }
  return out.join('\n') + '\n';
}

export function renderTimeouts(list, { limitMs, ratio }) {
  if (!list.length) return `No test is above ${Math.round(ratio * 100)}% of the ${limitMs} ms limit.\n`;
  const out = [`Tests near the ${limitMs} ms limit (p95 at or above ${Math.round(ratio * 100)}%, or already over it):`];
  for (const x of list) out.push(`  ${String(Math.round(x.usage * 100)).padStart(4)}%  p95 ${String(x.p95Ms).padStart(8)} ms  max ${String(x.maxMs).padStart(8)} ms  ${x.exceeded ? '[OVER] ' : ''}${clip(x.id, 90)}`);
  out.push(`${list.length} test${list.length === 1 ? '' : 's'}. A slow CI machine can push these over the limit and make them fail at random.`);
  return out.join('\n') + '\n';
}
