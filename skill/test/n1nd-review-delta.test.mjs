import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewDelta } from '../bin/n1nd-brief-file.mjs';

const h = (c) => c.repeat(64);
const e = (file, c) => ({ file, digest: h(c) });
const empty = { added: [], changed: [], same: [], removed: [] };

test('vazios retornam estrutura vazia', () => {
  assert.deepEqual(reviewDelta([], []), empty);
});

test('classifica added, changed, same e removed', () => {
  const prev = [e('a.js', 'a'), e('b.js', 'b'), e('c.js', 'c')];
  const cur = [e('d.js', 'd'), e('b.js', 'b'), e('a.js', 'e')];
  assert.deepEqual(reviewDelta(prev, cur), {
    added: ['d.js'],
    changed: ['a.js'],
    same: ['b.js'],
    removed: ['c.js'],
  });
});

test('ordem: added/changed/same pela entrada atual, removed pela anterior', () => {
  const prev = [e('z', '1'), e('y', '2'), e('x', '3')];
  const cur = [e('c', '4'), e('b', '5'), e('a', '6')];
  const r = reviewDelta(prev, cur);
  assert.deepEqual(r.added, ['c', 'b', 'a']);
  assert.deepEqual(r.removed, ['z', 'y', 'x']);
  const s = reviewDelta([e('p', '1'), e('q', '2')], [e('q', '2'), e('p', '1')]);
  assert.deepEqual(s.same, ['q', 'p']);
});

test('tudo igual e tudo novo', () => {
  const l = [e('a', 'a'), e('b', 'b')];
  assert.deepEqual(reviewDelta(l, l), { ...empty, same: ['a', 'b'] });
  assert.deepEqual(reviewDelta([], l), { ...empty, added: ['a', 'b'] });
  assert.deepEqual(reviewDelta(l, []), { ...empty, removed: ['a', 'b'] });
});

test('aceita 12 e recusa 13', () => {
  const mk = (n, c) => Array.from({ length: n }, (_, i) => e(`f${i}.js`, c));
  assert.equal(reviewDelta(mk(12, 'a'), mk(12, 'a')).same.length, 12);
  assert.throws(() => reviewDelta(mk(13, 'a'), []));
  assert.throws(() => reviewDelta([], mk(13, 'a')));
});

test('recusa duplicatas em qualquer lado', () => {
  const d = [e('a', 'a'), e('a', 'b')];
  assert.throws(() => reviewDelta(d, []));
  assert.throws(() => reviewDelta([], d));
  assert.throws(() => reviewDelta([e('a', 'a'), e('a', 'a')], []));
});

test('recusa digests invalidos', () => {
  const bad = [
    'abc',
    'A'.repeat(64),
    'g'.repeat(64),
    'a'.repeat(63),
    'a'.repeat(65),
    '',
    null,
    undefined,
    123,
  ];
  for (const digest of bad) {
    assert.throws(() => reviewDelta([{ file: 'a', digest }], []), undefined, String(digest));
    assert.throws(() => reviewDelta([], [{ file: 'a', digest }]), undefined, String(digest));
  }
});

test('recusa entradas malformadas', () => {
  assert.throws(() => reviewDelta(null, []));
  assert.throws(() => reviewDelta([], 'x'));
  assert.throws(() => reviewDelta([null], []));
  assert.throws(() => reviewDelta([{ digest: h('a') }], []));
  assert.throws(() => reviewDelta([{ file: '', digest: h('a') }], []));
});

test('nao altera as entradas', () => {
  const prev = Object.freeze([Object.freeze(e('a', 'a'))]);
  const cur = Object.freeze([Object.freeze(e('a', 'b'))]);
  assert.deepEqual(reviewDelta(prev, cur).changed, ['a']);
});
