// OZ-009 - GitHub Actions helpers (workflow commands, step summary).
import fs from 'node:fs';

/** @param {NodeJS.ProcessEnv} [env] */
export function isGitHubActions(env = process.env) {
  return env.GITHUB_ACTIONS === 'true';
}

const escData = (s) => String(s ?? '').replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escProp = (s) => escData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

/**
 * Build a workflow command line, e.g. `::warning file=a.js,title=T::message`.
 * @param {'notice'|'warning'|'error'} level
 * @param {string} message
 * @param {{file?: string|null, title?: string|null}} [props]
 */
export function annotation(level, message, props = {}) {
  if (!['notice', 'warning', 'error'].includes(level)) throw new Error(`annotation: invalid level "${level}"`);
  const parts = [];
  if (props.file) parts.push(`file=${escProp(props.file)}`);
  if (props.title) parts.push(`title=${escProp(props.title)}`);
  return `::${level}${parts.length ? ' ' + parts.join(',') : ''}::${escData(message)}`;
}

/**
 * Append markdown to $GITHUB_STEP_SUMMARY. Returns true if written.
 * @param {string} markdown
 * @param {NodeJS.ProcessEnv} [env]
 */
export function writeStepSummary(markdown, env = process.env) {
  const file = env.GITHUB_STEP_SUMMARY;
  if (!file) return false;
  try {
    fs.appendFileSync(file, String(markdown).replace(/\n*$/, '\n') + '\n', 'utf8');
    return true;
  } catch {
    return false;
  }
}
