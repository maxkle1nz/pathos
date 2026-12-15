import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildMissionPlan, formatMissionPlan, saveMissionPlan } from '../bin/mission-plan.mjs';
import { composeBrief } from '../bin/n1nd-brief.mjs';

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'compiler15-'));
  const env = {
    PATHOS_MEMORY_HOME: cwd, PATHOS_N1ND_ORIGIN: 'lab',
    PATHOS_POOL_CONFIG: join(cwd, 'accounts.json'), PATHOS_POOL_STATE: join(cwd, 'state.json'),
  };
  writeFileSync(join(cwd, 'private.cfg'), 'one\ntwo');
  return { cwd, env, runAgyFn: async () => ({}) };
}

const count = '- Count lines in private.cfg';
const hash = '* Calcule o SHA256 de private.cfg';
const digest = createHash('sha256').update('one\ntwo').digest('hex');

test('preserves positions across missing files, unknown reads and local answers without saving private text', async () => {
  const f = fixture();
  const plan = await buildMissionPlan(['- Count lines in missing.cfg', count, '- Explique reserved.md', hash].join('\r\n'), f);
  assert.deepEqual(plan.routing.results.map(({ item, answer }) => [item, answer['private.cfg']]), [[2, 2], [4, digest]]);
  assert.deepEqual(plan.routing.remaining, [
    { item: 1, request: 'Count lines in missing.cfg' }, { item: 3, request: 'Explique reserved.md' },
  ]);
  assert.equal(plan.routing.pending, 2);
  assert.ok(formatMissionPlan(plan).includes(JSON.stringify(plan.routing.remaining)));
  saveMissionPlan(f.cwd, plan);
  const saved = readFileSync(join(f.cwd, 'missions', 'plans', plan.id + '.json'), 'utf8');
  assert.doesNotMatch(saved, /private\.cfg|missing\.cfg|reserved\.md|Explique|Count lines/);
  assert.deepEqual(JSON.parse(saved).routing.remaining, [{ item: 1 }, { item: 3 }]);
});

test('both SHA spellings resolve locally, including explicit briefs and 12-item lists', async () => {
  const f = fixture();
  const plan = await buildMissionPlan([hash, '- Compute SHA-256 of private.cfg', '- Compute SHA256 of private.cfg',
    ...Array(9).fill(count)].join('\n'), f);
  assert.equal(plan.routing.local, 12);
  assert.deepEqual(plan.routing.remaining, []);
  assert.deepEqual(plan.options, []);
  for (const result of plan.routing.results.slice(0, 3)) assert.equal(result.answer['private.cfg'], digest);
  const brief = composeBrief(f.cwd, { goal: 'Compute SHA256', files: ['private.cfg'], accept: 'json' });
  assert.equal(brief.answer['private.cfg'], digest);
});

test('dependent, malformed, oversized and disabled lists stay intact', async () => {
  const f = fixture();
  for (const input of [count, [count, '- Edit private.cfg', hash].join('\n'),
    [count, '- Depois use o resultado anterior', hash].join('\n'),
    [count, '- Compute SHA256 of private.cfg && deploy'].join('\n'), Array(13).fill(count).join('\n')]) {
    assert.equal((await buildMissionPlan(input, f)).routing, undefined);
  }
  f.env.PATHOS_N1ND_AUTO = '0';
  assert.equal((await buildMissionPlan([count, hash].join('\n'), f)).routing, undefined);
});

test('only independent PT and EN questions are delegated, with no hint repeating the list', async () => {
  const f = fixture();
  for (const request of ['Discuta a documentação', 'Discuss the documentation', 'Resuma o código.', 'Review the tests']) {
    const plan = await buildMissionPlan([count, '- ' + request, hash].join('\n'), f);
    assert.deepEqual(plan.routing.remaining, [{ item: 2, request }]);
    assert.deepEqual(plan.routing.results.map(result => result.item), [1, 3]);
    assert.equal(plan.hint, undefined);
  }
  for (const instruction of ['Altere private.cfg', 'Discuss the documentation then update private.cfg']) {
    const plan = await buildMissionPlan([count, '- ' + instruction, hash].join('\n'), f);
    assert.equal(plan.routing, undefined);
  }
});
