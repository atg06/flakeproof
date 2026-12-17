import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isGitHubActions, annotation, writeStepSummary } from '../src/ci.js';
import { mkTmp, rmTmp } from './helpers/fake-suite.js';

describe('OZ-009 ci', () => {
  it('isGitHubActions: only for GITHUB_ACTIONS=true', () => {
    assert.equal(isGitHubActions({ GITHUB_ACTIONS: 'true' }), true);
    assert.equal(isGitHubActions({ GITHUB_ACTIONS: 'false' }), false);
    assert.equal(isGitHubActions({}), false);
  });

  it('annotation: plain', () => {
    assert.equal(annotation('warning', 'hello'), '::warning::hello');
    assert.equal(annotation('error', 'x', { file: 'a.js', title: 'T' }), '::error file=a.js,title=T::x');
    assert.equal(annotation('notice', 'x', { title: 'T' }), '::notice title=T::x');
  });

  it('annotation: message escapes %, CR, LF but keeps : and ,', () => {
    assert.equal(annotation('warning', '100%\r\nnext: a,b'), '::warning::100%25%0D%0Anext: a,b');
  });

  it('annotation: properties also escape : and ,', () => {
    assert.equal(
      annotation('error', 'm', { file: 'C:\\a,b.js', title: 'x:y,z\n%' }),
      '::error file=C%3A\\a%2Cb.js,title=x%3Ay%2Cz%0A%25::m',
    );
  });

  it('annotation: a message cannot inject a second workflow command', () => {
    const line = annotation('warning', 'evil\n::error::pwned');
    assert.equal(line.includes('\n'), false);
  });

  it('annotation: unknown level throws', () => {
    assert.throws(() => annotation('fatal', 'x'), /invalid level/);
  });

  it('writeStepSummary: no env -> false; appends when set; bad path -> false', () => {
    const dir = mkTmp();
    try {
      assert.equal(writeStepSummary('x', {}), false);
      const f = path.join(dir, 'summary.md');
      assert.equal(writeStepSummary('# one', { GITHUB_STEP_SUMMARY: f }), true);
      assert.equal(writeStepSummary('two\n', { GITHUB_STEP_SUMMARY: f }), true);
      assert.equal(fs.readFileSync(f, 'utf8'), '# one\n\ntwo\n\n');
      assert.equal(writeStepSummary('x', { GITHUB_STEP_SUMMARY: path.join(dir, 'no', 'such', 'dir', 'f.md') }), false);
    } finally { rmTmp(dir); }
  });
});
