import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitContext } from '../bin/n1nd-git.mjs';

test('gitContext compares committed snapshots only', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'n1nd-git-'));
  const git = (...args) => execFileSync('git', args, {
    cwd, windowsHide: true, encoding: 'utf8',
  }).trim();
  const write = (file, text) => writeFileSync(join(cwd, file), text);
  const commit = (message) => {
    git('add', '-A');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.org',
      'commit', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  const check = (actual, base, head, read, forget) => {
    assert.equal(actual.base, base);
    assert.equal(actual.head, head);
    assert.equal(actual.requiresBase, true);
    assert.deepEqual([...actual.read].sort(), read.sort());
    assert.deepEqual([...actual.forget].sort(), forget.sort());
  };

  git('init');
  git('config','commit.gpgSign','false');
  write('modified.txt', 'original');
  write('deleted.txt', 'original');
  write('later.txt', 'original');
  const first = commit('initial');
  assert.throws(()=>gitContext(cwd));
  write('modified.txt', 'changed');
  unlinkSync(join(cwd, 'deleted.txt'));
  write('new.txt', 'new');
  const second = commit('changes');
  check(gitContext(cwd), first, second,
    ['modified.txt', 'new.txt'], ['deleted.txt']);

  write('later.txt', 'committed change');
  const third = commit('later');
  write('later.txt', 'uncommitted change');
  write('untracked.txt', 'untracked');
  check(gitContext(cwd), second, third, ['later.txt'], []);
  check(gitContext(cwd, first), first, third,
    ['modified.txt', 'new.txt', 'later.txt'], ['deleted.txt']);
  assert.throws(() => gitContext(cwd, 'not-a-valid-sha'));
  assert.throws(()=>gitContext(cwd,'--help'));
});