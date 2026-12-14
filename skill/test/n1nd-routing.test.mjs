import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeExceptions } from '../bin/n1nd-routing.mjs';

const item = (id, estimatedTokens, extra = {}) => ({
  id, estimatedTokens, visibility: 'public', verifiedLocal: false, allowJev: true, ...extra
});
test('routes independently and packs deterministically using first fit', () => {
  const items = [item('z', 1024), item('a', 1024), item('big', 2048), item('s', 1),
    item('local', 1, { verifiedLocal: true }),
    item('private', 1, { visibility: 'private', verifiedLocal: true }),
    item('no', 1, { allowJev: false }), item('large', 2049)];
  assert.deepEqual(routeExceptions(items), { local: ['local', 'private'],
    review: ['no', 'large'], batches: [['big'], ['a', 'z'], ['s']] });
  assert.deepEqual(routeExceptions([]), { local: [], review: [], batches: [] });
});
test('rejects malformed and duplicate items', () => {
  for (const bad of [null, {}, item('', 1), item('x', 0), item('x', 1.5),
    item('x', Infinity), item('x', 1, { visibility: 'other' }),
    item('x', 1, { allowJev: 1 }), item('x', 1, { verifiedLocal: null })]) {
    assert.throws(() => routeExceptions([bad]), TypeError);
  }
  assert.throws(() => routeExceptions(null), TypeError);
  assert.throws(() => routeExceptions([item('x', 1), item('x', 2)]), TypeError);
});
