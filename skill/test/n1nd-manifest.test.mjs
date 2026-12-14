import { test } from 'node:test';
import assert from 'node:assert/strict';
import { manifestDelta } from '../bin/n1nd-manifest.mjs';

const a = 'a'.repeat(64), b = 'b'.repeat(64);
test('sorted delta and case-insensitive hashes', () => {
  assert.deepEqual(manifestDelta({ z: a, c: a, x: a, u: a }, { u: a.toUpperCase(), c: b, q: a, p: a }),
    { added: ['p', 'q'], removed: ['x', 'z'], changed: ['c'], unchanged: ['u'] });
  assert.deepEqual(manifestDelta({ Foo: a }, { foo: a }),
    { added: ['foo'], removed: ['Foo'], changed: [], unchanged: [] });
  assert.deepEqual(manifestDelta({}, {}), { added: [], removed: [], changed: [], unchanged: [] });
});
test('rejects invalid manifests, paths, collisions and hashes', () => {
  for (const value of [null, [], 'x', new Date()]) assert.throws(() => manifestDelta(value, {}));
  for (const path of ['', '/a', 'a/', 'a//b', '../a', 'a/./b', 'C:/x', 'a\\b', 'a:stream',
    'CON.txt', 'dir/LPT¹', 'x ', 'x.', 'x.lnk', 'x.symlink', 'x.url', 'a/\u0000']) {
    assert.throws(() => manifestDelta({ [path]: a }, {}), path);
  }
  assert.throws(() => manifestDelta({ A: a, a: a }, {}));
  for (const hash of [null, 1, '', 'g'.repeat(64), 'a'.repeat(63)]) {
    assert.throws(() => manifestDelta({}, { x: hash }));
  }
});
