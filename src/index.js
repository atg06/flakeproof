// Public API of flakeproof (library use). The CLI lives in ./cli.js.
export { parseJUnit, parseJUnitFile } from './parsers/junit.js';
export { parseTrx } from './parsers/trx.js';
export { parseCtrf } from './parsers/ctrf.js';
export { parseReport, detectFormat } from './parsers/index.js';
export { loadHistory, appendRun, buildRun, detectGit } from './store.js';
export { analyze } from './analyze/score.js';
export { normalizeMessage, clusterFailures, detectHint, HINT_ADVICE } from './analyze/cluster.js';
export { render as renderTerminal } from './report/terminal.js';
export { render as renderMarkdown } from './report/markdown.js';
export { render as renderHtml } from './report/html.js';
export { render as renderJson } from './report/json.js';
export { loadQuarantine, saveQuarantine, addEntry, removeEntry, isQuarantined, suggest } from './quarantine.js';
export { loadConfig, validateConfig, DEFAULTS as CONFIG_DEFAULTS } from './config.js';
export { hunt, guard, runCommand, quoteCommand } from './runner.js';
export { isGitHubActions, annotation, writeStepSummary } from './ci.js';
export { findFiles } from './util/glob.js';
