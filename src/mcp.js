// OZ-026 - MCP server over stdio (newline-delimited JSON-RPC 2.0). Read-only: no tool writes files or runs commands.
import path from 'node:path';
import { loadContext, resolveTest, explainTest } from './core.js';
import { nearTimeout } from './analyze/timeouts.js';
import { planCleanup } from './analyze/cleanup.js';
import { lookupQuarantine } from './report/common.js';

const MAX_LINE = 1024 * 1024;
const MAX_TEXT = 60000;
const PROTOCOL = '2025-06-18';

const TOOLS = [
  { name: 'flakeproof_summary', description: 'Summary of flaky and broken tests from the local flakeproof history (read-only).',
    inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 100, description: 'max tests listed (default 20)' } }, additionalProperties: false } },
  { name: 'flakeproof_explain', description: 'Explain one test: stats, failure signatures, advice, tests that fail together with it, timing.',
    inputSchema: { type: 'object', properties: { test: { type: 'string', maxLength: 500, description: 'test id or a unique part of it' } }, required: ['test'], additionalProperties: false } },
  { name: 'flakeproof_near_timeouts', description: 'Tests whose p95 duration is close to the timeout limit.',
    inputSchema: { type: 'object', properties: { limitMs: { type: 'integer', minimum: 1, maximum: 86400000 }, ratio: { type: 'number', minimum: 0.1, maximum: 1 } }, additionalProperties: false } },
  { name: 'flakeproof_quarantine_list', description: 'List quarantined tests and whether each entry is expired.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'flakeproof_quarantine_cleanup_plan', description: 'Dry run: quarantine entries that could be removed (expired, healed, missing). Changes nothing.',
    inputSchema: { type: 'object', properties: { stableRuns: { type: 'integer', minimum: 1, maximum: 1000 } }, additionalProperties: false } },
];

const text = (s) => ({ content: [{ type: 'text', text: String(s).slice(0, MAX_TEXT) }] });
const fail = (s) => ({ isError: true, content: [{ type: 'text', text: String(s).slice(0, 2000) }] });
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

function callTool(name, args, cwd, now) {
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const ctx = loadContext(cwd, { now });
  if (name === 'flakeproof_summary') {
    const limit = a.limit === undefined ? 20 : a.limit;
    if (!isInt(limit, 1, 100)) return fail('limit must be an integer between 1 and 100');
    const s = ctx.stats.summary;
    const rows = ctx.stats.tests.filter((t) => t.status === 'flaky' || t.status === 'broken').slice(0, limit)
      .map((t) => `${t.status} score ${t.flakeScore} fail ${Math.round(t.failRate * 100)}% of ${t.runs} runs${t.owner ? ` owner ${t.owner}` : ''}${lookupQuarantine(ctx.quarantine, t.id, now).quarantined ? ' [quarantined]' : ''}: ${t.id}`);
    return text(`${s.runs} runs, ${s.tests} tests: ${s.flaky} flaky, ${s.broken} broken, ${s.stable} stable.\n${rows.join('\n')}`);
  }
  if (name === 'flakeproof_explain') {
    if (typeof a.test !== 'string' || !a.test || a.test.length > 500) return fail('"test" must be a non-empty string up to 500 characters');
    const r = resolveTest(ctx.stats, a.test);
    if (!r.test) return fail(r.total ? `${r.total} tests match; be more specific. Candidates: ${r.candidates.join(' | ')}` : 'no such test in the history');
    return text(JSON.stringify(explainTest(ctx, r.test), null, 2));
  }
  if (name === 'flakeproof_near_timeouts') {
    const limitMs = a.limitMs ?? ctx.config.testTimeoutMs;
    const ratio = a.ratio ?? 0.8;
    if (!isInt(limitMs, 1, 86400000) || typeof ratio !== 'number' || !(ratio >= 0.1 && ratio <= 1)) return fail('invalid limitMs or ratio');
    return text(JSON.stringify(nearTimeout(ctx.runs, { limitMs, ratio }).slice(0, 100), null, 2));
  }
  if (name === 'flakeproof_quarantine_list') return text(JSON.stringify(ctx.quarantine.tests.map((e) => ({ ...e, expired: lookupQuarantine(ctx.quarantine, e.id, now).expired })), null, 2));
  if (name === 'flakeproof_quarantine_cleanup_plan') {
    const stableRuns = a.stableRuns ?? 10;
    if (!isInt(stableRuns, 1, 1000)) return fail('stableRuns must be an integer between 1 and 1000');
    return text(JSON.stringify(planCleanup(ctx.quarantine, ctx.runs, { now, stableRuns }), null, 2));
  }
  return null;
}

/** Handle one JSON-RPC message; returns a response object or null (notification). */
export function handleMessage(msg, { cwd, version, now = () => new Date() }) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
  }
  const hasId = msg.id !== undefined && msg.id !== null && (typeof msg.id === 'string' || typeof msg.id === 'number');
  const reply = (result) => (hasId ? { jsonrpc: '2.0', id: msg.id, result } : null);
  const error = (code, message) => (hasId ? { jsonrpc: '2.0', id: msg.id, error: { code, message } } : null);
  switch (msg.method) {
    case 'initialize': {
      const pv = typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion.slice(0, 20) : PROTOCOL;
      return reply({ protocolVersion: pv, capabilities: { tools: {} }, serverInfo: { name: 'flakeproof', version } });
    }
    case 'ping': return reply({});
    case 'tools/list': return reply({ tools: TOOLS });
    case 'tools/call': {
      const name = msg.params?.name;
      if (typeof name !== 'string' || !TOOLS.some((t) => t.name === name)) return error(-32602, 'Unknown tool');
      try {
        return reply(callTool(name, msg.params.arguments, cwd, now()));
      } catch (e) {
        return reply(fail(`error: ${String(e?.message ?? e).split('\n')[0]}`));
      }
    }
    default:
      if (msg.method.startsWith('notifications/')) return null;
      return error(-32601, 'Method not found');
  }
}

/** Serve on the given streams until input ends. */
export function serve({ input, output, cwd, version, now }) {
  const root = path.resolve(cwd);
  let buf = '';
  let dropping = false;
  const send = (o) => output.write(JSON.stringify(o) + '\n');
  const line = (l) => {
    if (!l.trim()) return;
    let m;
    try { m = JSON.parse(l); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return; }
    const batch = Array.isArray(m);
    const rs = (batch ? m : [m]).map((x) => handleMessage(x, { cwd: root, version, now })).filter(Boolean);
    if (rs.length) send(batch ? rs : rs[0]);
  };
  return new Promise((resolve) => {
    input.setEncoding('utf8');
    input.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) !== -1) {
        const l = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (dropping) { dropping = false; continue; }
        line(l);
      }
      if (buf.length > MAX_LINE) {
        buf = '';
        if (!dropping) {
          dropping = true;
          send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Message too large' } });
        }
      }
    });
    input.on('end', () => { if (buf.trim() && !dropping) line(buf); resolve(); });
  });
}
