// OZ-029 - report format detection: JUnit XML, .NET TRX, CTRF JSON.
import { parseJUnit } from './junit.js';
import { parseTrx } from './trx.js';
import { parseCtrf } from './ctrf.js';

/** @returns {'ctrf'|'trx'|'junit'} */
export function detectFormat(text) {
  const t = String(text).replace(/^\uFEFF/, '').trimStart();
  if (t[0] === '{' || t[0] === '[') return 'ctrf';
  // first element name, skipping the prolog, comments and DOCTYPE
  const head = t.slice(0, 4096).replace(/<\?[\s\S]*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  const m = /<(?!!)([A-Za-z_][\w.-]*)/.exec(head);
  if (m && m[1] === 'TestRun') return 'trx';
  return 'junit';
}

/**
 * Parse any supported report.
 * @returns {{cases: object[], warnings: string[], format: string}}
 */
export function parseReport(text, opts = {}) {
  const format = detectFormat(text);
  const parse = format === 'ctrf' ? parseCtrf : format === 'trx' ? parseTrx : parseJUnit;
  return { ...parse(text, opts), format };
}

export { parseJUnit, parseTrx, parseCtrf };
