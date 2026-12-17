// OZ-001 — JUnit XML parser (pytest, jest-junit, vitest, go-junit-report, Surefire/Failsafe,
// Gradle, PHPUnit, node --test-reporter=junit, dotnet JunitXml logger).
//
// Security: fast-xml-parser runs with processEntities=false and htmlEntities=false, so DOCTYPE
// entity declarations are never expanded (no external entities, no billion-laughs). The five
// built-in XML entities and numeric character references are decoded here, in a single pass.

import { readFileSync } from 'node:fs';
import { XMLParser, XMLValidator } from 'fast-xml-parser';

/**
 * @typedef {{ status: 'failed'|'error', message: string|null, details: string|null }} Attempt
 * @typedef {{
 *   id: string, name: string, classname: string, suite: string, file: string|null,
 *   status: 'passed'|'failed'|'error'|'skipped', durationMs: number|null,
 *   message: string|null, details: string|null, attempts: Attempt[]
 * }} TestCase
 */

const MAX_DETAILS = 8000;
export const MAX_DEPTH = 500;
const TEXT = '#text';
const CDATA = '#cdata';
const ATTRS = ':@';

const PARSER_OPTIONS = {
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  processEntities: false,
  htmlEntities: false,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  cdataPropName: CDATA,
  ignoreDeclaration: true,
  ignorePiTags: true,
  allowBooleanAttributes: false,
};

const ENTITY_RE = /&(?:(lt|gt|amp|quot|apos)|#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6}));/g;
const BUILTIN = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/** Decode the 5 builtin entities + numeric refs, exactly once. Unknown entities stay literal. */
export function decodeEntities(s) {
  if (s.indexOf('&') === -1) return s;
  return s.replace(ENTITY_RE, (m, named, dec, hex) => {
    if (named) return BUILTIN[named];
    const cp = dec !== undefined ? Number(dec) : parseInt(hex, 16);
    if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return m;
    return String.fromCodePoint(cp);
  });
}

export function invalid(detail, sourceName, kind = 'JUnit XML') {
  const where = sourceName ? ` (${sourceName})` : '';
  return new Error(`Invalid ${kind}${where}: ${detail}`);
}

/** Children array of an element node, tag name, attributes. */
export function tagOf(node) {
  for (const k of Object.keys(node)) if (k !== ATTRS) return k;
  return null;
}

export function attr(node, name) {
  const a = node[ATTRS];
  if (!a) return undefined;
  const v = a['@_' + name];
  return v === undefined ? undefined : decodeEntities(String(v));
}

/** Concatenated text of an element (entities decoded in text, raw inside CDATA). */
export function textOf(children) {
  let out = '';
  for (const c of children) {
    if (c[TEXT] !== undefined) out += decodeEntities(String(c[TEXT]));
    else if (c[CDATA] !== undefined) {
      for (const t of c[CDATA]) if (t[TEXT] !== undefined) out += String(t[TEXT]);
    }
  }
  return out;
}

export function collapse(s) {
  return s.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Seconds ("1.5", "1,234", "1,234.5", "00:00:01.5") -> ms or null. */
export function toDurationMs(raw) {
  if (raw === undefined || raw === null) return null;
  let s = String(raw).trim();
  if (s === '') return null;
  let seconds;
  const hms = /^(\d+):(\d{1,2}):(\d{1,2}(?:[.,]\d+)?)$/.exec(s);
  if (hms) {
    seconds = Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3].replace(',', '.'));
  } else {
    if (s.includes('.')) s = s.replace(/,/g, '');
    else s = s.replace(',', '.');
    if (!/^[+]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s)) return null;
    seconds = Number(s);
  }
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return Math.round(seconds * 1e6) / 1e3;
}

function truncate(s, max) {
  return s.length > max ? s.slice(0, max) : s;
}

/** Remove the DOCTYPE (incl. internal subset) so entity declarations are never even looked at. */
export function stripDoctype(xml, sourceName) {
  const start = xml.indexOf('<!DOCTYPE');
  if (start === -1) return xml;
  const firstElement = xml.search(/<[A-Za-z_]/);
  if (firstElement !== -1 && firstElement < start) return xml; // not a prolog DOCTYPE; let the validator judge
  let i = start + 9;
  let depth = 0;
  while (i < xml.length) {
    const ch = xml[i];
    if (ch === '"' || ch === "'") {
      const end = xml.indexOf(ch, i + 1);
      if (end === -1) break;
      i = end + 1;
      continue;
    }
    if (xml.startsWith('<!--', i)) {
      const end = xml.indexOf('-->', i + 4);
      if (end === -1) break;
      i = end + 3;
      continue;
    }
    if (ch === '[') depth++;
    else if (ch === ']') depth--;
    else if (ch === '>' && depth <= 0) return xml.slice(0, start) + xml.slice(i + 1);
    i++;
  }
  throw invalid('unterminated DOCTYPE declaration', sourceName);
}

/** Build {message, details} from a failure-ish element (body text, or Surefire <stackTrace>). */
function problem(node) {
  const children = node[tagOf(node)] || [];
  let body = textOf(children).trim();
  if (!body) {
    for (const c of children) {
      if (tagOf(c) === 'stackTrace') body = textOf(c.stackTrace).trim();
      if (body) break;
    }
  }
  let message = attr(node, 'message');
  if (message !== undefined) message = message.trim();
  if (!message) {
    const first = body.split(/\r?\n/).find((l) => l.trim() !== '');
    message = first ? first.trim() : null;
  }
  return { message: message || null, details: body ? truncate(body, MAX_DETAILS) : null };
}

const RERUN_TAGS = new Set(['flakyFailure', 'flakyError', 'rerunFailure', 'rerunError']);
const SKIP_STATUS = new Set(['skipped', 'disabled', 'ignored', 'notrun', 'not_run', 'pending']);

const GENERIC_CLASSNAMES = new Set(['test', 'tests', 'testcase', 'unknown']);

/**
 * Stable test id. A meaningful classname gives `classname::name`. A generic classname
 * (node:test writes "test" for everything) or an empty one falls back to the enclosing
 * testsuite path (`A > B::name`, nested describe blocks). classname == name (jest-junit
 * default) yields just the name.
 */
export function makeId(classname, name, suitePath = []) {
  if (classname && name && classname === name) return name;
  const generic = !classname || GENERIC_CLASSNAMES.has(classname.toLowerCase());
  if (!generic) return name ? `${classname}::${name}` : classname;
  const sp = suitePath.filter(Boolean).join(' > ');
  if (sp && name) return `${sp}::${name}`;
  if (name) return name;
  return classname;
}

function buildCase(node, ctx) {
  const name = collapse(attr(node, 'name') ?? '');
  const classname = collapse(attr(node, 'classname') ?? '');
  if (!name && !classname) return null;
  const children = node[tagOf(node)] || [];

  let failure = null;
  let error = null;
  let skipped = false;
  const attempts = [];
  for (const c of children) {
    const t = tagOf(c);
    if (t === 'failure') failure = failure || c;
    else if (t === 'error') error = error || c;
    else if (t === 'skipped') skipped = true;
    else if (RERUN_TAGS.has(t)) {
      const p = problem(c);
      attempts.push({ status: t.endsWith('Error') ? 'error' : 'failed', ...p });
    }
  }

  // node:test also writes failure="msg" on <testcase>; tolerate it when the child element is absent
  const failAttr = attr(node, 'failure');
  const errAttr = attr(node, 'error');
  let status = 'passed';
  let prob = { message: null, details: null };
  if (!error && !failure && errAttr) {
    status = 'error';
    prob = { message: errAttr.trim() || null, details: null };
  } else if (!error && !failure && failAttr) {
    status = 'failed';
    prob = { message: failAttr.trim() || null, details: null };
  } else if (error) {
    status = 'error';
    prob = problem(error);
  } else if (failure) {
    status = 'failed';
    prob = problem(failure);
  } else if (skipped) {
    status = 'skipped';
  } else {
    const st = (attr(node, 'status') ?? '').toLowerCase();
    if (SKIP_STATUS.has(st)) status = 'skipped';
  }

  return {
    id: makeId(classname, name, ctx.path),
    name,
    classname,
    suite: ctx.suite,
    file: attr(node, 'file') || ctx.file || null,
    status,
    durationMs: toDurationMs(attr(node, 'time')),
    message: prob.message,
    details: prob.details,
    attempts,
  };
}

/** Merge duplicates (same id, same file): last wins, earlier failures become attempts. */
function mergeCase(prev, next) {
  const attempts = [...prev.attempts];
  if (prev.status === 'failed' || prev.status === 'error') {
    attempts.push({ status: prev.status, message: prev.message, details: prev.details });
  }
  attempts.push(...next.attempts);
  return {
    ...next,
    file: next.file ?? prev.file,
    suite: next.suite || prev.suite,
    durationMs: next.durationMs ?? prev.durationMs,
    attempts,
  };
}

/**
 * Shared, hardened XML loading for every XML report format: DOCTYPE stripped (no entity
 * expansion), well-formedness validated, entities never processed by the parser.
 * @returns {object[]} fast-xml-parser preserveOrder tree
 */
export function parseXmlTree(xmlString, sourceName, kind = 'JUnit XML') {
  const xml = stripDoctype(xmlString.replace(/^\uFEFF/, ''), sourceName);
  if (!xml.trimEnd().endsWith('>')) throw invalid('unexpected content after the root element', sourceName, kind);

  const v = XMLValidator.validate(xml);
  if (v !== true) {
    const e = v.err || {};
    const pos = e.line ? ` at line ${e.line}${e.col ? `, col ${e.col}` : ''}` : '';
    throw invalid(`${e.msg || 'malformed document'}${pos}`, sourceName, kind);
  }
  try {
    return new XMLParser(PARSER_OPTIONS).parse(xml);
  } catch (err) {
    throw invalid(err && err.message ? err.message : 'parse failure', sourceName, kind);
  }
}

/**
 * Parse JUnit XML text.
 * @param {string} xmlString
 * @param {{ sourceName?: string }} [opts]
 * @returns {{ cases: TestCase[], warnings: string[] }}
 */
export function parseJUnit(xmlString, { sourceName } = {}) {
  if (Buffer.isBuffer(xmlString)) xmlString = xmlString.toString('utf8');
  if (typeof xmlString !== 'string') throw invalid('input is not a string', sourceName);
  const tree = parseXmlTree(xmlString, sourceName, 'JUnit XML');

  const warnings = [];
  const prefix = sourceName ? `${sourceName}: ` : '';
  const byId = new Map();
  let rootsSeen = 0;

  const walk = (node, ctx, depth) => {
    if (depth > MAX_DEPTH) throw invalid(`document nested deeper than ${MAX_DEPTH} levels`, sourceName);
    const tag = tagOf(node);
    if (tag === 'testsuites') {
      for (const c of node[tag]) if (tagOf(c)) walk(c, ctx, depth + 1);
    } else if (tag === 'testsuite') {
      const sub = {
        suite: collapse(attr(node, 'name') ?? ''),
        file: attr(node, 'file') || ctx.file,
      };
      sub.path = [...ctx.path, sub.suite];
      for (const c of node[tag]) if (tagOf(c)) walk(c, sub, depth + 1);
    } else if (tag === 'testcase') {
      const tc = buildCase(node, ctx);
      if (!tc) {
        warnings.push(`${prefix}skipped a <testcase> without name or classname`);
        return;
      }
      const prev = byId.get(tc.id);
      byId.set(tc.id, prev ? mergeCase(prev, tc) : tc);
    }
    // other elements (properties, system-out, ...) are ignored
  };

  for (const node of tree) {
    const tag = tagOf(node);
    if (tag === 'testsuites' || tag === 'testsuite') {
      rootsSeen++;
      walk(node, { suite: '', file: null, path: [] }, 0);
    }
  }
  if (rootsSeen === 0) {
    const first = tree.map(tagOf).find(Boolean);
    throw invalid(`root element <${first || 'none'}> is not <testsuites> or <testsuite>`, sourceName);
  }

  const cases = [...byId.values()];
  if (cases.length === 0) warnings.push(`${prefix}no <testcase> elements found`);
  return { cases, warnings };
}

/**
 * Read and parse a JUnit XML file (utf8, utf16le BOM aware, BOM stripped).
 * @param {string} path
 */
export function parseJUnitFile(path) {
  const buf = readFileSync(path);
  let text;
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) text = buf.toString('utf16le');
  else text = buf.toString('utf8');
  return parseJUnit(text.replace(/^\uFEFF/, ''), { sourceName: path });
}
