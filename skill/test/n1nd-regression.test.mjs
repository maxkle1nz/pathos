import { test } from 'node:test';
import assert from 'node:assert/strict';
import { regression } from '../bin/n1nd-regression.mjs';

test('sorts results and prioritizes any regression', () => {
  assert.deepEqual(regression({ before: { z: 10, a: 10, m: 10 }, after: { z: 12, a: 8, m: 11 }, policy: { z: { direction: 'max', tolerance: 0 }, a: { direction: 'max', tolerance: 0 }, m: { direction: 'min', tolerance: 1 } } }), { regressed: ['a'], improved: ['z'], stable: ['m'], verdict: 'regression' });
});
test('min direction, boundaries and extreme finite values', () => {
  const policy = { x: { direction: 'min', tolerance: 1 } };
  assert.equal(regression({ before: { x: 3 }, after: { x: 2 }, policy }).verdict, 'stable');
  assert.equal(regression({ before: { x: 3 }, after: { x: 1 }, policy }).verdict, 'improvement');
  assert.equal(regression({ before: { x: -Number.MAX_VALUE }, after: { x: Number.MAX_VALUE }, policy }).verdict, 'regression');
});
test('rejects malformed inputs', () => {
  const good = { x: { direction: 'max', tolerance: 0 } };
  for (const input of [
    { before: {}, after: {}, policy: {} },
    { before: { x: 1 }, after: { x: 1, y: 2 }, policy: good },
    { before: { x: 1 }, after: {}, policy: good },
    { before: { x: Infinity }, after: { x: 1 }, policy: good },
    { before: { x: 1 }, after: { x: NaN }, policy: good },
    ...[{ direction: 'up', tolerance: 0 }, { direction: 'min', tolerance: -1 }, { direction: 'max', tolerance: Infinity }, { direction: 'max', tolerance: 0, extra: 1 }].map(rule => ({ before: { x: 1 }, after: { x: 1 }, policy: { x: rule } }))
  ]) assert.throws(() => regression(input), TypeError);
});
