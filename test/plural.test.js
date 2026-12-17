// OZ-014 plural helper
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { plural } from '../src/util/plural.js';

describe('OZ-014 plural', () => {
  it('singular only for exactly 1', () => {
    assert.equal(plural(1, 'test'), '1 test');
    assert.equal(plural('1', 'run'), '1 run');
    assert.equal(plural(0, 'file'), '0 files');
    assert.equal(plural(2, 'failure'), '2 failures');
    assert.equal(plural(2, 'entry', 'entries'), '2 entries');
  });
  it('no "(s)" placeholders are left in user-facing src strings', () => {
    for (const f of ['src/cli.js', 'src/runner.js', 'src/store.js', 'src/quarantine.js']) {
      assert.doesNotMatch(fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8'), /(test|file|run|failure|suggestion)\(s\)/, f);
    }
  });
});
