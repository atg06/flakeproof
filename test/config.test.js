import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, DEFAULTS } from '../src/config.js';

describe('OZ-010 config', () => {
  let root;
  const write = (rel, content) => {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content));
    return p;
  };
  before(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fp-cfg-'))); });
  after(() => fs.rmSync(root, { recursive: true, force: true }));

  it('returns defaults and null path when no config exists', () => {
    const d = path.join(root, 'empty', '.git');
    fs.mkdirSync(d, { recursive: true }); // git root stops the walk
    const r = loadConfig(path.join(root, 'empty'));
    assert.equal(r.path, null);
    assert.deepEqual(r.config, DEFAULTS);
    assert.deepEqual(r.warnings, []);
  });
  it('merges user values over defaults', () => {
    const p = write('merge/flakeproof.config.json', { minRuns: 5, failOnFlaky: true, junit: ['out/*.xml'] });
    const r = loadConfig(path.join(root, 'merge'));
    assert.equal(r.path, p);
    assert.equal(r.config.minRuns, 5);
    assert.equal(r.config.failOnFlaky, true);
    assert.deepEqual(r.config.junit, ['out/*.xml']);
    assert.equal(r.config.history, DEFAULTS.history);
  });
  it('does not mutate DEFAULTS through returned arrays', () => {
    const r = loadConfig(path.join(root, 'empty'));
    r.config.ignore.push('x');
    assert.ok(!DEFAULTS.ignore.includes('x'));
  });
  it('walks up to find the config, stopping at git root', () => {
    write('proj/flakeproof.config.json', { minRuns: 7 });
    fs.mkdirSync(path.join(root, 'proj', 'a', 'b'), { recursive: true });
    assert.equal(loadConfig(path.join(root, 'proj', 'a', 'b')).config.minRuns, 7);
    // a git root between cwd and the config hides the outer config
    write('outer/flakeproof.config.json', { minRuns: 9 });
    fs.mkdirSync(path.join(root, 'outer', 'inner', '.git'), { recursive: true });
    const r = loadConfig(path.join(root, 'outer', 'inner'));
    assert.equal(r.path, null);
    assert.equal(r.config.minRuns, DEFAULTS.minRuns);
  });
  it('finds config at the git root itself', () => {
    write('repo/flakeproof.config.json', { minRuns: 4 });
    fs.mkdirSync(path.join(root, 'repo', '.git'), { recursive: true });
    fs.mkdirSync(path.join(root, 'repo', 'sub'), { recursive: true });
    assert.equal(loadConfig(path.join(root, 'repo', 'sub')).config.minRuns, 4);
  });
  it('lists every invalid field in one error', () => {
    write('bad/flakeproof.config.json', { minRuns: 'three', junit: 'x.xml', failOnFlaky: 1, maxFlakeScore: 150 });
    assert.throws(() => loadConfig(path.join(root, 'bad')), (e) => {
      assert.match(e.message, /^Invalid config/);
      for (const k of ['minRuns', 'junit', 'failOnFlaky', 'maxFlakeScore']) assert.ok(e.message.includes(`"${k}"`), k);
      return true;
    });
  });
  it('rejects non-integer / <1 minRuns', () => {
    write('bad2/flakeproof.config.json', { minRuns: 0 });
    assert.throws(() => loadConfig(path.join(root, 'bad2')), /Invalid config.*minRuns/);
    write('bad3/flakeproof.config.json', { minRuns: 2.5 });
    assert.throws(() => loadConfig(path.join(root, 'bad3')), /Invalid config.*minRuns/);
  });
  it('reports unknown keys as warnings, not errors', () => {
    write('unk/flakeproof.config.json', { minRuns: 2, colour: 'red', $schema: 'x' });
    const r = loadConfig(path.join(root, 'unk'));
    assert.equal(r.config.minRuns, 2);
    assert.equal(r.warnings.length, 1);
    assert.match(r.warnings[0], /colour/);
    assert.ok(!('colour' in r.config));
  });
  it('gives a clear error for broken JSON and non-object roots', () => {
    write('json/flakeproof.config.json', '{ nope');
    assert.throws(() => loadConfig(path.join(root, 'json')), /^Error: Invalid config.*JSON/);
    write('arr/flakeproof.config.json', '[]');
    assert.throws(() => loadConfig(path.join(root, 'arr')), /Invalid config.*object/);
  });
  it('tolerates a UTF-8 BOM', () => {
    write('bom/flakeproof.config.json', '\ufeff{"minRuns": 6}');
    assert.equal(loadConfig(path.join(root, 'bom')).config.minRuns, 6);
  });
});
