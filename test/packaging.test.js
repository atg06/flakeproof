// OZ-013 packaging: README lives in docs/, the tarball must still contain a root README with absolute links.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { transform, MARKER } from '../scripts/prepack-readme.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAW = 'https://raw.githubusercontent.com/atg06/flakeproof/main/';
const BLOB = 'https://github.com/atg06/flakeproof/blob/main/';

describe('OZ-013 packaging', () => {
  it('starts with the generated marker', () => {
    assert.ok(transform('# x').startsWith(MARKER + '\n'));
  });
  it('makes markdown images absolute via raw.githubusercontent.com', () => {
    assert.match(transform('![a](assets/x.png)'), new RegExp(`!\\[a\\]\\(${RAW}docs/assets/x\\.png\\)`));
  });
  it('makes html src/srcset absolute', () => {
    const t = transform('<source srcset="assets/d.png"><img src="assets/l.png" alt="q">');
    assert.ok(t.includes(`srcset="${RAW}docs/assets/d.png"`));
    assert.ok(t.includes(`src="${RAW}docs/assets/l.png"`));
  });
  it('makes file links absolute and keeps anchors', () => {
    const t = transform('[S](SCORING.md#formula) [c](CHANGELOG.md)');
    assert.ok(t.includes(`(${BLOB}docs/SCORING.md#formula)`));
    assert.ok(t.includes(`(${BLOB}docs/CHANGELOG.md)`));
  });
  it('resolves ../ links to the repo root', () => {
    const t = transform('[L](../LICENSE) [a](../action.yml) [d](../examples/pytest/)');
    assert.ok(t.includes(`(${BLOB}LICENSE)`));
    assert.ok(t.includes(`(${BLOB}action.yml)`));
    assert.ok(t.includes('(https://github.com/atg06/flakeproof/tree/main/examples/pytest/)'));
  });
  it('leaves absolute, anchor and mailto links alone', () => {
    const src = '[a](https://x.io/a) [b](#top) [c](mailto:a@b.c) ![d](https://img.shields.io/x.svg)';
    assert.equal(transform(src), MARKER + '\n' + src);
  });
  it('does not touch a link that escapes the repo', () => {
    assert.ok(transform('[x](../../etc/passwd)').includes('(../../etc/passwd)'));
  });
  it('leaves no relative links in the real docs/README.md', () => {
    const t = transform(fs.readFileSync(path.join(ROOT, 'docs', 'README.md'), 'utf8'));
    const rel = [...t.matchAll(/\]\(([^)\s]+)\)|(?:src|srcset|href)="([^"]+)"/g)].map((m) => m[1] || m[2])
      .filter((u) => !/^(https?:|mailto:|#)/.test(u));
    assert.deepEqual(rel, []);
  });
  it('npm pack ships README.md with absolute images, and leaves no README.md behind', () => {
    assert.ok(!fs.existsSync(path.join(ROOT, 'README.md')), 'precondition: no README.md in root');
    const r = spawnSync('npm', ['pack', '--dry-run', '--json'], { cwd: ROOT, encoding: 'utf8', shell: process.platform === 'win32' });
    assert.equal(r.status, 0, r.stderr);
    const info = JSON.parse(r.stdout.slice(r.stdout.indexOf('[')));
    const names = info[0].files.map((f) => f.path);
    assert.ok(names.includes('README.md'), 'README.md missing from tarball: ' + names.join(', '));
    assert.ok(!fs.existsSync(path.join(ROOT, 'README.md')), 'README.md left behind after pack');
    assert.ok(!fs.readdirSync(ROOT).some((f) => f.endsWith('.tgz')));
  });
});
