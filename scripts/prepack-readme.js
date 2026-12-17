#!/usr/bin/env node
// OZ-013 - README lives in docs/README.md (no Markdown in the repo root), but npm only shows a README
// that sits in the package root. `prepack` generates a root README.md with absolute links,
// `postpack --clean` removes it again. Dependency-free.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MARKER = '<!-- generated from docs/README.md by scripts/prepack-readme.js -->';
export const REPO = 'atg06/flakeproof';
export const BRANCH = 'main';
const RAW = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/`;
const BLOB = `https://github.com/${REPO}/blob/${BRANCH}/`;
const IMG_EXT = /\.(png|jpe?g|gif|svg|webp|avif)$/i;

/** Resolve `target` (relative to docs/) to a repo-root path, or null if it escapes the repo. */
function resolveRepoPath(target, baseDir) {
  const parts = baseDir.split('/').filter(Boolean);
  for (const seg of target.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { if (!parts.length) return null; parts.pop(); } else parts.push(seg);
  }
  return parts.join('/');
}

function absolutize(url, { image, baseDir }) {
  const trimmed = url.trim();
  if (!trimmed || /^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('/')) return url;
  const m = /^([^#?]*)([#?].*)?$/.exec(trimmed);
  const p = resolveRepoPath(m[1], baseDir);
  if (p === null) return url;
  const dirLike = m[1].endsWith('/');
  const isImage = image || IMG_EXT.test(p);
  const base = isImage ? RAW : BLOB.replace('/blob/', dirLike ? '/tree/' : '/blob/');
  return base + p + (dirLike && p ? '/' : '') + (m[2] || '');
}

/** Convert docs/README.md text into a publishable root README.md text. */
export function transform(md, baseDir = 'docs') {
  let out = md;
  // markdown images and links: ](url) - also handles nested [![badge](img)](link); images are told apart by extension
  out = out.replace(/\]\(\s*(<[^>]*>|[^)\s]+)/g, (all, url) => {
    const bare = url.startsWith('<') ? url.slice(1, -1) : url;
    return `](${absolutize(bare, { image: false, baseDir })}`;
  });
  // HTML attributes: src, srcset, href
  out = out.replace(/\b(src|href)="([^"]*)"/g, (all, attr, url) => `${attr}="${absolutize(url, { image: attr === 'src', baseDir })}"`);
  out = out.replace(/\bsrcset="([^"]*)"/g, (all, set) =>
    `srcset="${set.split(',').map((c) => { const [u, ...rest] = c.trim().split(/\s+/); return [absolutize(u, { image: true, baseDir }), ...rest].join(' '); }).join(', ')}"`);
  return `${MARKER}\n${out}`;
}

function main(argv) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const target = path.join(root, 'README.md');
  if (argv.includes('--clean')) {
    if (fs.existsSync(target) && fs.readFileSync(target, 'utf8').startsWith(MARKER)) fs.unlinkSync(target);
    return 0;
  }
  const src = path.join(root, 'docs', 'README.md');
  if (fs.existsSync(target) && !fs.readFileSync(target, 'utf8').startsWith(MARKER)) {
    process.stderr.write('prepack-readme: refusing to overwrite a hand-written README.md in the package root\n');
    return 1;
  }
  fs.writeFileSync(target, transform(fs.readFileSync(src, 'utf8')));
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
