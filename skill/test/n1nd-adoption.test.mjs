import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adoption } from '../bin/n1nd-adoption.mjs';

test('aggregates outcomes and only known distinct cached agents', () => {
  const row = (outcome, n, executor = null, producer = null) =>
    ({ client: 'client', channel: 'channel', executor, producer, outcome, n });
  const rows = [
    row('compiled', 2, 'codex', 'claude'),
    row('cached', 3, 'codex', 'claude'),
    row('cached', 4, 'hermes', 'codex'),
    row('cached', 5, 'codex', 'codex'),
    row('cached', 6, null, 'claude'),
    row('cached', 7, 'other', 'claude'),
    row('pending', 8), row('running', 9),
    row('failed', 10), row('unavailable', 11)
  ];
  assert.deepEqual(adoption(rows), {
    queries: 65, compiled: 2, cached: 25, crossAgent: 7,
    pending: 8, running: 9, failed: 10, unavailable: 11
  });
  assert.deepEqual(adoption([]), { queries: 0, compiled: 0, cached: 0,
    crossAgent: 0, pending: 0, running: 0, failed: 0, unavailable: 0 });
});
