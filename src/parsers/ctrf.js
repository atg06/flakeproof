// OZ-029 - CTRF (Common Test Report Format) JSON parser. Same output shape as parseJUnit.
// CTRF: { reportFormat: "CTRF", results: { tool, summary, tests: [{name,status,duration,message,trace,filePath,suite,retries,flaky}] } }
import { invalid } from './junit.js';

const KIND = 'CTRF JSON';
const MAX_DETAILS = 8000;
const MAX_TESTS = 1_000_000;
const str = (v) => (typeof v === 'string' ? v : null);
const clip = (s, n) => (s && s.length > n ? s.slice(0, n) : s);
const oneLine = (s) => s.replace(/\s+/g, ' ').trim();

function mapStatus(raw) {
  switch (String(raw ?? '').toLowerCase()) {
    case 'passed': return 'passed';
    case 'failed': return 'failed';
    case 'skipped': case 'pending': case 'other': return 'skipped';
    default: return 'skipped'; // unknown status never becomes a failure
  }
}

/**
 * @param {string} text
 * @param {{sourceName?: string}} [opts]
 */
export function parseCtrf(text, { sourceName } = {}) {
  if (typeof text !== 'string') throw invalid('input is not a string', sourceName, KIND);
  let doc;
  try {
    doc = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (e) {
    throw invalid(`not valid JSON: ${String(e.message).split('\n')[0]}`, sourceName, KIND);
  }
  const tests = doc && typeof doc === 'object' && doc.results && typeof doc.results === 'object' ? doc.results.tests : undefined;
  if (!Array.isArray(tests)) throw invalid('expected {"results":{"tests":[...]}}', sourceName, KIND);
  if (tests.length > MAX_TESTS) throw invalid(`more than ${MAX_TESTS} tests`, sourceName, KIND);

  const warnings = [];
  const prefix = sourceName ? `${sourceName}: ` : '';
  const byId = new Map();
  for (const t of tests) {
    if (!t || typeof t !== 'object' || typeof t.name !== 'string' || !oneLine(t.name)) {
      warnings.push(`${prefix}skipped a CTRF test without a name`);
      continue;
    }
    const name = oneLine(t.name);
    const file = str(t.filePath) || str(t.file) || null;
    const suiteArr = Array.isArray(t.suite) ? t.suite.filter((x) => typeof x === 'string' && x) : str(t.suite) ? [t.suite] : [];
    const suite = suiteArr.map(oneLine).join(' > ');
    const prefixId = suite || (file ? oneLine(file) : '');
    const id = prefixId ? `${prefixId}::${name}` : name;
    const status = mapStatus(t.status);
    const message = str(t.message) ? oneLine(t.message) || null : null;
    const details = clip(str(t.trace) || str(t.stack) || null, MAX_DETAILS);
    const failed = status === 'failed';
    const retries = Number.isInteger(t.retries) && t.retries > 0 ? Math.min(t.retries, 1000) : 0;
    // retries on a test that finally passed = failed attempts before it (the classic flaky signal)
    const attempts = retries > 0 && status === 'passed' ? Array.from({ length: retries }, () => ({ status: 'failed', message: null, details: null })) : [];
    const ms = typeof t.duration === 'number' && Number.isFinite(t.duration) && t.duration >= 0 ? Math.round(t.duration * 1000) / 1000 : null;
    const tc = { id, name, classname: '', suite, file: file ? oneLine(file) : null, status, durationMs: ms, message: failed ? message : null, details: failed ? details : null, attempts };
    const prev = byId.get(id);
    if (prev) {
      const pa = [...prev.attempts, ...(prev.status === 'failed' ? [{ status: 'failed', message: prev.message, details: prev.details }] : []), ...attempts];
      byId.set(id, { ...tc, attempts: pa, file: tc.file ?? prev.file, durationMs: tc.durationMs ?? prev.durationMs });
    } else byId.set(id, tc);
  }
  const cases = [...byId.values()];
  if (!cases.length) warnings.push(`${prefix}no tests found`);
  return { cases, warnings };
}
