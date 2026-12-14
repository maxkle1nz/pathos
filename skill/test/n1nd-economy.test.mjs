import { test } from 'node:test';
import assert from 'node:assert/strict';
import { economy } from '../bin/n1nd-economy.mjs';
const arm = (execution = 0) => ({ execution, coordination: 0, rework: 0, validation: 0, accepted: true });
const pair = (id, b, c) => ({ id, baseline: arm(b), candidate: arm(c) });
test('aggregates matched pairs without rounding', () => {
  assert.deepEqual(economy([pair('a', 2, 1), pair('b', 1, 1)]), { pairs: 2, baseline: 3, candidate: 2, saved: 1, percent: 1 / 3 * 100 });
  assert.deepEqual(economy([pair('a', 0, 1)]), { pairs: 1, baseline: 0, candidate: 1, saved: -1, percent: null });
  assert.equal(economy([pair('a', 1, 2)]).percent, -100);
});
test('rejects invalid and unmatched input', () => {
  for (const rows of [null, [], [{}], [pair('a', 1, 1), pair('a', 1, 1)], [{ id: 'a', baseline: arm() }]]) assert.throws(() => economy(rows));
  for (const bad of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '1']) assert.throws(() => economy([pair('a', bad, 0)]));
  for (const bad of [{ ...arm(), accepted: false }, { ...arm(), accepted: 1 }, { ...arm(), extra: 0 }, { execution: 1 }]) assert.throws(() => economy([{ id: 'a', baseline: bad, candidate: arm() }]));
});
test('detects per-arm and aggregate overflow', () => {
  const max = Number.MAX_SAFE_INTEGER;
  assert.equal(economy([pair('a', max, 0)]).baseline, max);
  assert.throws(() => economy([{ id: 'a', baseline: { ...arm(max), rework: 1 }, candidate: arm() }]));
  assert.throws(() => economy([pair('a', max, 0), pair('b', 1, 0)]));
  assert.throws(() => economy([pair('a', 0, max), pair('b', 0, 1)]));
});
