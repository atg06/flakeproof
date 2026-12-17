// OZ-029 - .NET TRX (Visual Studio Test Results) parser. Same output shape as parseJUnit.
// Uses the hardened XML loader of junit.js (DOCTYPE stripped, entities never expanded).
import { parseXmlTree, invalid, tagOf, attr, textOf, collapse, toDurationMs, MAX_DEPTH } from './junit.js';

const KIND = 'TRX XML';
const MAX_DETAILS = 8000;
const kids = (node) => node[tagOf(node)] || [];

function mapOutcome(raw) {
  const o = String(raw ?? '').toLowerCase();
  if (o === 'passed' || o === 'passedbutrunaborted') return 'passed';
  if (o === 'failed' || o === 'timeout') return 'failed';
  if (o === 'error' || o === 'aborted') return 'error';
  if (o === 'notexecuted' || o === 'inconclusive' || o === 'pending' || o === 'disabled' || o === 'notrunnable' || o === 'warning') return 'skipped';
  return 'skipped'; // unknown outcome: never invent a failure
}

/** Collect every element named `name` below `nodes`, depth-limited. */
function collect(nodes, name, out, depth = 0) {
  if (depth > MAX_DEPTH) throw invalid(`document nested deeper than ${MAX_DEPTH} levels`, undefined, KIND);
  for (const n of nodes) {
    const t = tagOf(n);
    if (!t || t.startsWith('#') || !Array.isArray(n[t])) continue;
    if (t === name) out.push(n);
    else collect(n[t], name, out, depth + 1);
  }
  return out;
}

function errorInfo(result) {
  let message = null;
  let details = null;
  for (const out of kids(result)) {
    if (tagOf(out) !== 'Output') continue;
    for (const ei of kids(out)) {
      if (tagOf(ei) !== 'ErrorInfo') continue;
      for (const c of kids(ei)) {
        if (tagOf(c) === 'Message') message = textOf(c.Message).trim() || null;
        else if (tagOf(c) === 'StackTrace') details = textOf(c.StackTrace).trim() || null;
      }
    }
  }
  if (!message && details) message = details.split(/\r?\n/).find((l) => l.trim())?.trim() ?? null;
  if (details && details.length > MAX_DETAILS) details = details.slice(0, MAX_DETAILS);
  return { message, details };
}

/**
 * @param {string} xmlString
 * @param {{sourceName?: string}} [opts]
 */
export function parseTrx(xmlString, { sourceName } = {}) {
  if (typeof xmlString !== 'string') throw invalid('input is not a string', sourceName, KIND);
  const tree = parseXmlTree(xmlString, sourceName, KIND);
  const root = tree.find((n) => tagOf(n) === 'TestRun');
  if (!root) throw invalid(`root element <${tree.map(tagOf).find(Boolean) || 'none'}> is not <TestRun>`, sourceName, KIND);

  // test definitions: id -> { classname, file }
  const defs = new Map();
  for (const ut of collect(kids(root), 'UnitTest', [])) {
    const id = attr(ut, 'id');
    const tm = kids(ut).find((c) => tagOf(c) === 'TestMethod');
    if (id && tm) defs.set(id.toLowerCase(), { classname: collapse(attr(tm, 'className') ?? '').replace(/,.*$/, ''), file: null });
  }

  const warnings = [];
  const prefix = sourceName ? `${sourceName}: ` : '';
  const byId = new Map();
  for (const r of collect(kids(root), 'UnitTestResult', [])) {
    const name = collapse(attr(r, 'testName') ?? '');
    if (!name) { warnings.push(`${prefix}skipped a UnitTestResult without testName`); continue; }
    const def = defs.get(String(attr(r, 'testId') ?? '').toLowerCase());
    const classname = def?.classname ?? '';
    const status = mapOutcome(attr(r, 'outcome'));
    const prob = status === 'failed' || status === 'error' ? errorInfo(r) : { message: null, details: null };
    // some runners already put the class in testName ("NS.Class.Method"); do not prefix twice
    const id = classname && !name.startsWith(classname + '.') ? `${classname}::${name}` : name;
    const tc = { id, name, classname, suite: classname, file: null, status, durationMs: toDurationMs(attr(r, 'duration')), ...prob, attempts: [] };
    const key = `${String(attr(r, 'testId') ?? '').toLowerCase()}|${id}`;
    const prev = byId.get(key);
    if (prev) {
      // same test reported again in one file = a retry: earlier failure becomes an attempt, last result wins
      const attempts = [...prev.attempts, ...(prev.status === 'failed' || prev.status === 'error' ? [{ status: prev.status, message: prev.message, details: prev.details }] : [])];
      byId.set(key, { ...tc, attempts, durationMs: tc.durationMs ?? prev.durationMs });
    } else byId.set(key, tc);
  }
  const cases = [...byId.values()];
  if (!cases.length) warnings.push(`${prefix}no UnitTestResult elements found`);
  return { cases, warnings };
}
