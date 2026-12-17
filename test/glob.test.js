import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findFiles, globToRegExp } from '../src/util/glob.js';

describe('OZ-010 glob', () => {
  let root;
  const touch = (rel, content = 'x') => {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
    return p;
  };
  before(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-glob-'));
    touch('junit.xml');
    touch('reports/junit-1.xml');
    touch('reports/junit-2.xml');
    touch('a/b/c/TEST-foo.xml');
    touch('a/TEST-bar.xml');
    touch('a/b/notes.txt');
    touch('node_modules/pkg/junit.xml');
    touch('.git/junit.xml');
    touch('src/x.ts');
    touch('src/y.js');
    touch('src/z.jsx');
  });
  after(() => fs.rmSync(root, { recursive: true, force: true }));

  it('matches ** across zero or more directories', () => {
    assert.deepEqual(findFiles(['**/junit*.xml'], { cwd: root }), ['junit.xml', 'reports/junit-1.xml', 'reports/junit-2.xml']);
  });
  it('supports * and ? within a segment', () => {
    assert.deepEqual(findFiles(['reports/junit-?.xml'], { cwd: root }), ['reports/junit-1.xml', 'reports/junit-2.xml']);
    assert.deepEqual(findFiles(['reports/*.xml'], { cwd: root }).length, 2);
    assert.deepEqual(findFiles(['*.xml'], { cwd: root }), ['junit.xml']);
  });
  it('supports {a,b} alternation', () => {
    assert.deepEqual(findFiles(['src/*.{ts,js}'], { cwd: root }), ['src/x.ts', 'src/y.js']);
    assert.deepEqual(findFiles(['**/{junit,TEST}-*.xml'], { cwd: root }), ['a/TEST-bar.xml', 'a/b/c/TEST-foo.xml', 'reports/junit-1.xml', 'reports/junit-2.xml']);
  });
  it('ignores node_modules and .git by default', () => {
    const all = findFiles(['**/*.xml'], { cwd: root });
    assert.ok(!all.some((f) => f.startsWith('node_modules/') || f.startsWith('.git/')));
  });
  it('custom ignore replaces defaults and prunes directories', () => {
    const r = findFiles(['**/*.xml'], { cwd: root, ignore: ['reports/**', 'a/**'] });
    assert.ok(r.includes('node_modules/pkg/junit.xml'));
    assert.ok(!r.some((f) => f.startsWith('reports/') || f.startsWith('a/')));
  });
  it('normalizes Windows separators and ./ prefix in patterns', () => {
    assert.deepEqual(findFiles(['.\\reports\\junit-*.xml'], { cwd: root }), ['reports/junit-1.xml', 'reports/junit-2.xml']);
    assert.deepEqual(findFiles(['./src/y.js'], { cwd: root }), ['src/y.js']);
  });
  it('returns sorted unique results for overlapping patterns', () => {
    const r = findFiles(['reports/*.xml', '**/junit-*.xml'], { cwd: root });
    assert.deepEqual(r, ['reports/junit-1.xml', 'reports/junit-2.xml']);
  });
  it('filters by newerThanMs', () => {
    const old = touch('old/junit-old.xml');
    const past = new Date(Date.now() - 3600_000);
    fs.utimesSync(old, past, past);
    const cutoff = Date.now() - 60_000;
    const r = findFiles(['**/junit-*.xml'], { cwd: root, newerThanMs: cutoff });
    assert.ok(!r.includes('old/junit-old.xml'));
    assert.ok(r.includes('reports/junit-1.xml'));
    assert.ok(findFiles(['**/junit-*.xml'], { cwd: root }).includes('old/junit-old.xml'));
  });
  it('accepts absolute patterns inside cwd and a single string', () => {
    assert.deepEqual(findFiles(path.join(root, 'src', 'y.js'), { cwd: root }), ['src/y.js']);
    assert.deepEqual(findFiles(['/definitely/outside/*.xml'], { cwd: root }), []);
  });
  it('returns [] for no match / missing base dir / empty patterns', () => {
    assert.deepEqual(findFiles(['nope/**/*.xml'], { cwd: root }), []);
    assert.deepEqual(findFiles([], { cwd: root }), []);
  });
  it('does not hang on symlink loops', (t) => {
    const loopDir = path.join(root, 'loop');
    fs.mkdirSync(loopDir, { recursive: true });
    fs.writeFileSync(path.join(loopDir, 'junit-loop.xml'), 'x');
    try {
      fs.symlinkSync(root, path.join(loopDir, 'back'), 'dir');
    } catch {
      t.skip('symlinks not permitted');
      return;
    }
    const r = findFiles(['**/junit-loop.xml'], { cwd: root });
    assert.ok(r.includes('loop/junit-loop.xml'));
    assert.ok(r.length < 10);
  });
  it('globToRegExp basics', () => {
    assert.ok(globToRegExp('a/**').test('a/b/c'));
    assert.ok(globToRegExp('**').test('a/b'));
    assert.ok(!globToRegExp('*.js').test('a/b.js'));
    assert.ok(globToRegExp('a.b').test('a.b') && !globToRegExp('a.b').test('axb'));
  });
});
