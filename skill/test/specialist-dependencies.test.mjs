import test from 'node:test';
import assert from 'node:assert/strict';
import { checkWait } from '../bin/specialist-dependencies.mjs';

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const [a, b, c] = [id(1), id(2), id(3)];
const edge = (sender, recipient) => ({ sender, recipient });

test('a new wait places its recipient first', () => {
  assert.deepEqual(checkWait([], a, b), { cycle: false, path: [], order: [b, a] });
});

test('a transitive cycle through the delegator preserves the original execution order', () => {
  const edges = [edge('delegator', a), edge(a, b)];
  assert.deepEqual(checkWait(edges, b, 'delegator'), {
    cycle: true, path: [b, 'delegator', a, b], order: [b, a, 'delegator'],
  });
});

test('self waits are refused even without prior edges', () => {
  assert.deepEqual(checkWait([], a, a), { cycle: true, path: [a, a], order: [a] });
});

test('duplicate waits are idempotent and inputs stay untouched', () => {
  const edges = Object.freeze([Object.freeze(edge(a, b)), Object.freeze(edge(a, b))]);
  assert.deepEqual(checkWait(edges, a, b), { cycle: false, path: [], order: [b, a] });
});

test('all prerequisites must be released and disconnected agents remain scheduled', () => {
  const { order, cycle } = checkWait([edge(a, b), edge('delegator', c)], a, c);
  assert.equal(cycle, false);
  assert.deepEqual([...order].sort(), [a, b, c, 'delegator']);
  assert.ok(order.indexOf(a) > order.indexOf(b));
  assert.ok(order.indexOf(a) > order.indexOf(c));
  assert.ok(order.indexOf('delegator') > order.indexOf(c));
});

test('reports the shortest cycle when multiple return paths exist', () => {
  const result = checkWait([edge(a, b), edge(b, c), edge(a, c)], c, a);
  assert.deepEqual(result, { cycle: true, path: [c, a, c], order: [c, b, a] });
});

test('invalid participants and pre-existing deadlocks cannot yield a viable order', () => {
  assert.throws(() => checkWait([], a, ''), TypeError);
  assert.throws(() => checkWait([edge(null, b)], a, b), TypeError);
  assert.throws(() => checkWait([edge(a, b), edge(b, a)], c, 'delegator'), /cycle/);
});

test('long chains need no recursive traversal', () => {
  const edges = Array.from({ length: 15000 }, (_, i) => edge(id(i), id(i + 1)));
  const result = checkWait(edges, id(15000), id(0));
  assert.equal(result.cycle, true);
  assert.equal(result.path.length, 15002);
  assert.equal(result.order.length, 15001);
  assert.ok(result.order.every((value, i) => value === id(15000 - i)));
});
