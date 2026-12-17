// OZ-005: failure message normalization, clustering into signatures and heuristic hints.
import { createHash } from 'node:crypto';

/** @typedef {'timeout'|'async-race'|'network'|'time-dependent'|'randomness'|'resource-leak'|'order-dependent'|'external-service'} Hint */

export const HINT_ADVICE = Object.freeze({
  timeout: 'Replace fixed sleeps with explicit waits on a condition, and raise or isolate slow operations that exceed the timeout.',
  'async-race': 'Await every async operation before asserting; wait for the observable state (not a delay) and remove shared concurrent state.',
  network: 'Stop depending on real network calls in unit tests: use a mock/stub server on a free port, or add retry with readiness checks.',
  'time-dependent': 'Inject a fake clock and pin the timezone; avoid assertions that depend on wall time, midnight or DST boundaries.',
  randomness: 'Seed the random generator (and log the seed), or make assertions independent of ordering and random values.',
  'resource-leak': 'Close sockets, files and servers in teardown, use ephemeral ports, and check for handles leaked by earlier tests.',
  'order-dependent': 'Make each test set up and clean up its own state; run the test alone and in random order to find the leaking neighbour.',
  'external-service': 'Mock the external service, or add backoff/retry and a contract-test layer so rate limits and outages do not fail the suite.',
});

// Order matters: the first matching rule wins (most specific first).
const HINT_RULES = [
  ['resource-leak', /EADDRINUSE|address already in use|too many open files|EMFILE|ENFILE|resource leak|leaked (?:handle|socket|connection)/i],
  ['network', /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|EPIPE|socket hang up|connection (?:refused|reset)|network (?:error|unreachable)/i],
  ['external-service', /\b(?:HTTP|status(?: code)?|code|error)[ :=]*(?:429|50[23])\b|\b(?:429|50[23]) (?:too many|bad gateway|service unavailable)|rate[ -]?limit|too many requests|service unavailable|bad gateway/i],
  // "timeout" only as its own word (not setTimeout / "runtime out of memory"); "exceeded" only next to deadline/time limit
  ['timeout', /\btimed?[ -]?out\b|ETIMEDOUT|ESOCKETTIMEDOUT|(?<![A-Za-z])timeout|(?<=Read|Connect|Socket|Request|Gateway|Operation|Test|Lock|Query|Idle)Timeout|(?:deadline|time limit|timelimit)\s+exceeded|exceeded\s+(?:the\s+)?(?:deadline|time limit)/i],
  ['async-race', /\brace condition|\brace\b|\bdeadlock|\bconcurren(?:t|cy)\b|\bnot yet (?:available|ready|loaded|rendered|visible|resolved|complete\w*)|\bact\(|\bflush(?:ed|ing)?\b/i],
  ['time-dependent', /\bclock\b|\btimezone\b|\btime zone\b|\bDST\b|\bmidnight\b/i, /\bDate\b/],
  ['randomness', /\brandom|\bseed|\bshuffl/i],
  ['order-dependent', /order[- ]dependent|test order|previous test|shared state|pollut|already exists/i],
];

/** Heuristic hint for a raw failure message, or null. Not authoritative. */
export function detectHint(text) {
  const s = String(text ?? '');
  for (const [hint, ...res] of HINT_RULES) if (res.some((re) => re.test(s))) return hint;
  return null;
}

/**
 * Replace volatile parts of a failure message so that the same root cause
 * yields the same string.
 * @param {string|null|undefined} text
 * @returns {string}
 */
export function normalizeMessage(text) {
  let s = typeof text === 'string' ? text : text == null ? '' : String(text);
  // quoted paths (absolute, home, drive, or containing a tmp/temp dir)
  s = s.replace(/(["'`])(?:(?:~|[A-Za-z]:[\\/]|\/)[^"'`\n]+|(?:[^"'`\n]*[\\/])?(?:tmp|temp)[\\/][^"'`\n]*)\1/gi, '<path>');
  // absolute windows paths
  s = s.replace(/\b[A-Za-z]:[\\/](?:[^\\/\s:*?"<>|]+[\\/])*[^\\/\s:*?"<>|]*/g, '<path>');
  // absolute posix paths (2+ segments, not part of a URL or a word)
  s = s.replace(/(?<![\w<:./\\~-])\/(?:[\w.@~+=%-]+\/)+[\w.@~+=%-]*/g, '<path>');
  // UUIDs
  s = s.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>');
  // ISO dates / timestamps, then bare clock times
  s = s.replace(/\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?/g, '<ts>');
  s = s.replace(/\b\d{1,2}:\d{2}:\d{2}(?:[.,]\d+)?\b/g, '<time>');
  // IPv4
  s = s.replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '<ip>');
  // 0x... hex and memory addresses
  s = s.replace(/\b0x[0-9a-f]+\b/gi, '<hex>');
  // bare hex strings >= 6 chars containing both a digit and a letter a-f
  s = s.replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{6,}\b/gi, '<hex>');
  // ports and all other numbers (not glued to a preceding letter, so utf8/sha256 survive)
  s = s.replace(/:\d{2,5}\b/g, ':<n>');
  s = s.replace(/(?<![A-Za-z\d])\d+(?:\.\d+)?/g, '<n>');
  return s.replace(/\s+/g, ' ').trim().slice(0, 300);
}

function observationText(o) {
  let t = '';
  if (typeof o === 'string') t = o;
  else if (o && typeof o === 'object') {
    t = typeof o.message === 'string' ? o.message : '';
    if (!t.trim() && typeof o.details === 'string') t = o.details.split(/\r?\n/).find((l) => l.trim()) || '';
  }
  t = t.trim();
  return t || '(no message)';
}

/**
 * Group failure observations by normalized message.
 * @param {Array<string|{message?:string|null,details?:string|null}>} observations
 * @returns {Array<{fingerprint:string,normalized:string,sample:string,count:number,hint:string|null}>}
 */
export function clusterFailures(observations) {
  const groups = new Map();
  for (const o of observations || []) {
    const raw = observationText(o);
    const normalized = normalizeMessage(raw);
    let g = groups.get(normalized);
    if (!g) {
      g = {
        fingerprint: createHash('sha1').update(normalized).digest('hex').slice(0, 10),
        normalized,
        sample: raw.slice(0, 500),
        count: 0,
        hint: detectHint(raw),
      };
      groups.set(normalized, g);
    }
    g.count++;
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || (a.normalized < b.normalized ? -1 : a.normalized > b.normalized ? 1 : 0));
}
