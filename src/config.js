// OZ-010 - flakeproof.config.json loading, defaults and validation.
import fs from 'node:fs';
import path from 'node:path';

export const CONFIG_FILENAME = 'flakeproof.config.json';

export const DEFAULTS = Object.freeze({
  junit: ['**/junit*.xml', '**/TEST-*.xml', '**/*.trx', '**/ctrf-report.json'],
  history: '.flakeproof/history.ndjson',
  quarantine: 'flakeproof.quarantine.json',
  minRuns: 3,
  failOnFlaky: false,
  maxFlakeScore: 100,
  ignore: ['node_modules/**', '.git/**'],
  testTimeoutMs: 5000,
  codeowners: null,
});

const isStringArray = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length > 0);
const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0;

const VALIDATORS = {
  junit: [isStringArray, 'must be an array of non-empty strings'],
  history: [isNonEmptyString, 'must be a non-empty string'],
  quarantine: [isNonEmptyString, 'must be a non-empty string'],
  minRuns: [(v) => Number.isInteger(v) && v >= 1, 'must be an integer >= 1'],
  failOnFlaky: [(v) => typeof v === 'boolean', 'must be a boolean'],
  maxFlakeScore: [(v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100, 'must be a number between 0 and 100'],
  ignore: [isStringArray, 'must be an array of non-empty strings'],
  testTimeoutMs: [(v) => Number.isInteger(v) && v >= 1 && v <= 86400000, 'must be an integer between 1 and 86400000 (milliseconds)'],
  codeowners: [(v) => v === null || isNonEmptyString(v), 'must be null or a non-empty string path'],
};

/** Walk up from `start` to the git root (inclusive) or filesystem root looking for the config file. */
export function findConfigPath(start) {
  let dir = path.resolve(start);
  for (;;) {
    const candidate = path.join(dir, CONFIG_FILENAME);
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* not here */ }
    if (fs.existsSync(path.join(dir, '.git'))) return null; // git root reached
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Validate a raw config object. Returns { config, warnings }; throws Error('Invalid config: ...').
 * @param {unknown} raw
 * @param {string} [source]
 */
export function validateConfig(raw, source) {
  const where = source ? ` (${source})` : '';
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`Invalid config${where}: top level must be a JSON object`);
  }
  const problems = [];
  const warnings = [];
  const config = {};
  for (const [k, v] of Object.entries(DEFAULTS)) config[k] = Array.isArray(v) ? [...v] : v;
  for (const [key, value] of Object.entries(raw)) {
    if (key === '$schema') continue;
    const rule = VALIDATORS[key];
    if (!rule) {
      warnings.push(`Unknown config key "${key}" ignored`);
      continue;
    }
    if (!rule[0](value)) {
      problems.push(`"${key}" ${rule[1]}`);
      continue;
    }
    config[key] = Array.isArray(value) ? [...value] : value;
  }
  if (problems.length) throw new Error(`Invalid config${where}: ${problems.join('; ')}`);
  return { config, warnings };
}

/**
 * @param {string} [cwd]
 * @returns {{ config: typeof DEFAULTS, path: string|null, warnings: string[] }}
 */
export function loadConfig(cwd = process.cwd()) {
  const file = findConfigPath(cwd);
  if (!file) {
    const { config } = validateConfig({});
    return { config, path: null, warnings: [] };
  }
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    throw new Error(`Invalid config (${file}): cannot read file: ${e.message}`);
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new Error(`Invalid config (${file}): not valid JSON: ${e.message}`);
  }
  const { config, warnings } = validateConfig(raw, file);
  return { config, path: file, warnings };
}
