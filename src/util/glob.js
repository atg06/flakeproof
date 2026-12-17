// OZ-010 (glob helper) - tiny dependency-free glob used by store/runner/cli.
// Supports `**`, `*`, `?`, `[abc]`, `{a,b}`. Node 20 compatible (no fs.glob).
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_IGNORE = ['node_modules/**', '.git/**'];

/** Normalize separators to forward slashes and strip leading "./". */
export function normalizePath(p) {
  let s = String(p).replace(/\\/g, '/');
  while (s.startsWith('./')) s = s.slice(2);
  return s;
}

function escapeRe(ch) {
  return /[.+^$()|\\/\-{}\[\]*?]/.test(ch) ? '\\' + ch : ch;
}

/** Compile a glob pattern into a RegExp that matches forward-slash relative paths. */
export function globToRegExp(pattern) {
  const pat = normalizePath(pattern);
  let re = '';
  let braceDepth = 0;
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i];
    if (c === '*') {
      if (pat[i + 1] === '*') {
        // globstar
        let j = i + 2;
        while (pat[j] === '*') j++;
        const atStart = i === 0 || pat[i - 1] === '/';
        if (atStart && pat[j] === '/') {
          re += '(?:.*/)?';
          i = j; // consumed trailing slash
        } else if (atStart && j === pat.length) {
          re += '.*';
          i = j - 1;
        } else {
          re += '[^/]*';
          i = j - 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else if (c === '[') {
      const end = pat.indexOf(']', i + 2);
      if (end === -1) {
        re += '\\[';
      } else {
        let body = pat.slice(i + 1, end);
        let neg = false;
        if (body[0] === '!' || body[0] === '^') { neg = true; body = body.slice(1); }
        body = body.replace(/[\\\]\[]/g, '\\$&');
        re += '[' + (neg ? '^/' : '') + body + ']';
        i = end;
      }
    } else if (c === '{') {
      // only treat as alternation if a matching close brace exists
      let depth = 0, close = -1;
      for (let j = i; j < pat.length; j++) {
        if (pat[j] === '{') depth++;
        else if (pat[j] === '}') { depth--; if (depth === 0) { close = j; break; } }
      }
      if (close === -1) re += '\\{';
      else { re += '(?:'; braceDepth++; }
    } else if (c === '}' && braceDepth > 0) {
      re += ')';
      braceDepth--;
    } else if (c === ',' && braceDepth > 0) {
      re += '|';
    } else if (c === '\\' && i + 1 < pat.length) {
      // literal escape (only meaningful for non-Windows style users); keep next char literal
      i++;
      re += escapeRe(pat[i]);
    } else {
      re += escapeRe(c);
    }
  }
  return new RegExp('^' + re + '$');
}

function makeIgnoreMatcher(patterns) {
  const res = patterns.map((p) => {
    let n = normalizePath(p).replace(/\/+$/, '');
    // "dir/**" also ignores "dir" itself (lets us prune the directory)
    const dirForm = n.endsWith('/**') ? n.slice(0, -3) : null;
    return {
      re: globToRegExp(n),
      dirRe: dirForm !== null && dirForm !== '' ? globToRegExp(dirForm) : null,
    };
  });
  return (rel, isDir) => {
    for (const { re, dirRe } of res) {
      if (re.test(rel)) return true;
      if (isDir && dirRe && dirRe.test(rel)) return true;
    }
    return false;
  };
}

/** Longest literal directory prefix of a pattern (to avoid walking the whole tree). */
function staticBase(pattern) {
  const parts = pattern.split('/');
  const base = [];
  for (let i = 0; i < parts.length - 1; i++) {
    if (/[*?\[\]{}]/.test(parts[i])) break;
    base.push(parts[i]);
  }
  return base.join('/');
}

/**
 * Find files matching any of `patterns`.
 * @param {string|string[]} patterns
 * @param {{cwd?: string, ignore?: string[], newerThanMs?: number}} [opts]
 * @returns {string[]} sorted, forward-slash paths relative to cwd
 */
export function findFiles(patterns, opts = {}) {
  const cwd = path.resolve(opts.cwd ?? process.cwd());
  const list = (Array.isArray(patterns) ? patterns : [patterns]).filter((p) => typeof p === 'string' && p.length > 0);
  const isIgnored = makeIgnoreMatcher(opts.ignore ?? DEFAULT_IGNORE);
  const newer = typeof opts.newerThanMs === 'number' ? opts.newerThanMs : null;

  // Prepare matchers; absolute patterns are made relative to cwd (skipped if outside).
  const matchers = [];
  for (const raw of list) {
    let p = raw;
    if (path.isAbsolute(p) || /^[A-Za-z]:[\\/]/.test(p)) {
      const rel = path.relative(cwd, p).replace(/\\/g, '/');
      if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
      p = rel;
    }
    p = normalizePath(p);
    if (p === '') continue;
    matchers.push({ re: globToRegExp(p), base: staticBase(p) });
  }
  if (matchers.length === 0) return [];

  const results = new Set();
  const visitedRoots = new Set();

  function walk(absDir, relDir, ancestors) {
    let real;
    try { real = fs.realpathSync(absDir); } catch { return; }
    if (ancestors.has(real)) return; // symlink loop
    const nextAnc = new Set(ancestors); nextAnc.add(real);
    let entries;
    try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      const rel = relDir ? relDir + '/' + ent.name : ent.name;
      const abs = path.join(absDir, ent.name);
      let isDir = ent.isDirectory();
      let isFile = ent.isFile();
      if (ent.isSymbolicLink()) {
        let st;
        try { st = fs.statSync(abs); } catch { continue; } // broken link
        isDir = st.isDirectory();
        isFile = st.isFile();
      }
      if (isDir) {
        if (isIgnored(rel, true)) continue;
        walk(abs, rel, nextAnc);
      } else if (isFile) {
        if (isIgnored(rel, false)) continue;
        if (!matchers.some((m) => m.re.test(rel))) continue;
        if (newer !== null) {
          let st;
          try { st = fs.statSync(abs); } catch { continue; }
          if (st.mtimeMs < newer) continue;
        }
        results.add(rel);
      }
    }
  }

  // Walk only from distinct static bases.
  const bases = [...new Set(matchers.map((m) => m.base))];
  const roots = bases.filter((b) => !bases.some((o) => o !== b && (o === '' || b.startsWith(o + '/'))));
  for (const base of roots) {
    if (visitedRoots.has(base)) continue;
    visitedRoots.add(base);
    const abs = base ? path.join(cwd, base) : cwd;
    let st;
    try { st = fs.statSync(abs); } catch { continue; }
    if (!st.isDirectory()) continue;
    if (base && isIgnored(base, true)) continue;
    walk(abs, base, new Set());
  }
  return [...results].sort();
}
