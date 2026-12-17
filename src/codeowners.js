// OZ-024 - CODEOWNERS parsing and matching (GitHub/GitLab syntax, last matching rule wins).
// Defensive: bounded file size, bounded pattern size/wildcards (no catastrophic regex), no path escapes.
import fs from 'node:fs';
import path from 'node:path';

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_PATTERN = 512;
const MAX_PATH = 1024;
export const CODEOWNERS_LOCATIONS = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS', '.gitlab/CODEOWNERS'];

/** Split a line on unescaped whitespace; "\ " keeps a space inside a token. */
function tokens(line) {
  const out = [];
  let cur = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\' && line[i + 1] === ' ') { cur += ' '; i++; continue; }
    if (ch === '\\' && line[i + 1] === '#') { cur += '#'; i++; continue; }
    if (ch === ' ' || ch === '\t') { if (cur) { out.push(cur); cur = ''; } continue; }
    if (ch === '#') break; // comment
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Compile a CODEOWNERS glob into a matcher function, or null if unusable.
 * Matching is a linear-time position-set simulation (no regex), so hostile patterns cannot cause
 * catastrophic backtracking.
 */
export function compilePattern(pattern) {
  if (!pattern || pattern.length > MAX_PATTERN || pattern.startsWith('!')) return null;
  let p = pattern;
  const dirOnly = p.endsWith('/');
  if (dirOnly) p = p.replace(/\/+$/, '');
  const anchored = p.startsWith('/') || p.includes('/');
  p = p.replace(/^\/+/, '');
  if (!p) return null;
  const toks = [];
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === '*') {
      if (p[i + 1] === '*') {
        while (p[i + 1] === '*') i++;
        if (p[i + 1] === '/') { i++; toks.push({ t: 'dsegs' }); } else toks.push({ t: 'dstar' });
      } else toks.push({ t: 'star' });
    } else if (ch === '?') toks.push({ t: 'any1' });
    else if (ch === '\\' && i + 1 < p.length) toks.push({ t: 'lit', c: p[++i] });
    else toks.push({ t: 'lit', c: ch });
  }
  const lastTok = toks[toks.length - 1];
  const exactEnd = !dirOnly && (lastTok?.t === 'star' || lastTok?.t === 'any1');
  return (f) => {
    const n = f.length;
    let cur = new Uint8Array(n + 1);
    cur[0] = 1;
    if (!anchored) for (let j = 1; j <= n; j++) if (f[j - 1] === '/') cur[j] = 1;
    for (const tk of toks) {
      const nx = new Uint8Array(n + 1);
      if (tk.t === 'lit') { for (let i = 0; i < n; i++) if (cur[i] && f[i] === tk.c) nx[i + 1] = 1; }
      else if (tk.t === 'any1') { for (let i = 0; i < n; i++) if (cur[i] && f[i] !== '/') nx[i + 1] = 1; }
      else if (tk.t === 'star') {
        let live = false;
        for (let i = 0; i <= n; i++) {
          if (cur[i]) live = true;
          if (live) nx[i] = 1;
          if (i < n && f[i] === '/') live = false;
        }
      } else if (tk.t === 'dstar') {
        let live = false;
        for (let i = 0; i <= n; i++) { if (cur[i]) live = true; if (live) nx[i] = 1; }
      } else { // dsegs: zero or more whole segments ("**/")
        let live = false;
        for (let i = 0; i <= n; i++) {
          if (cur[i]) live = true;
          if (live && (cur[i] || (i > 0 && f[i - 1] === '/'))) nx[i] = 1;
        }
      }
      cur = nx;
    }
    for (let k = 0; k <= n; k++) {
      if (!cur[k]) continue;
      if (dirOnly ? k < n && f[k] === '/' : exactEnd ? k === n : k === n || f[k] === '/') return true;
    }
    return false;
  };
}

/** @returns {Array<{pattern: string, owners: string[], match: Function}>} */
export function parseCodeowners(text) {
  const rules = [];
  for (const raw of String(text).replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (/^\^?\[[^\]]*\](\[\d+\])?(\s|$)/.test(line)) continue; // GitLab section header
    const [pattern, ...owners] = tokens(line);
    if (!pattern) continue;
    const match = compilePattern(pattern);
    if (!match) continue;
    rules.push({ pattern, owners: owners.filter((o) => /^(@[\w./-]+|[^\s@]+@[^\s@]+)$/.test(o)), match });
  }
  return rules;
}

/** Normalise a repo-relative path; null if it is unusable (absolute, traversal, too long, NUL). */
export function normalizeRepoPath(file) {
  if (typeof file !== 'string' || !file || file.length > MAX_PATH || file.includes('\0')) return null;
  const f = file.replace(/\\/g, '/').replace(/^(\.\/)+/, '');
  if (/^[A-Za-z]:\//.test(f) || f.startsWith('/')) return null;
  const parts = f.split('/').filter((x) => x && x !== '.');
  if (parts.includes('..')) return null;
  return parts.join('/') || null;
}

/** Owners of `file` (last matching rule wins); [] when unowned or path unusable. */
export function ownersOf(rules, file) {
  const f = normalizeRepoPath(file);
  if (!f) return [];
  for (let i = rules.length - 1; i >= 0; i--) if (rules[i].match(f)) return rules[i].owners;
  return [];
}

/** Load CODEOWNERS from the standard locations under `cwd`. null if none (or unreadable). */
export function loadCodeowners(cwd, explicit) {
  const candidates = explicit ? [explicit] : CODEOWNERS_LOCATIONS;
  const root = path.resolve(cwd);
  for (const c of candidates) {
    const abs = path.resolve(root, c);
    try {
      const st = fs.statSync(abs);
      if (!st.isFile() || st.size > MAX_FILE_BYTES) continue;
      return { file: path.relative(root, abs).replace(/\\/g, '/'), rules: parseCodeowners(fs.readFileSync(abs, 'utf8')) };
    } catch { /* try next */ }
  }
  return null;
}

/** File path a test belongs to: the report's file, else a path-looking prefix of its id. */
export function testFile(t) {
  if (t.file) return t.file;
  const head = String(t.id).split('::')[0];
  return /[\\/]/.test(head) || /\.\w{1,6}$/.test(head) ? head : null;
}

/** Set `owner` (first code owner or null) and `owners` on every test of an analyze() result. Mutates and returns stats. */
export function annotateOwners(stats, co) {
  if (!co) return stats;
  for (const t of stats.tests) {
    const f = testFile(t);
    const owners = f ? ownersOf(co.rules, f) : [];
    t.owners = owners;
    t.owner = owners[0] ?? null;
  }
  return stats;
}
