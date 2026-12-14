import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contextDelta } from '../bin/n1nd-context.mjs';

test('produces a sorted plan without mutating inputs', () => {
  const diff = { added: ['z', 'a'], removed: ['y', 'b'], changed: ['c'], unchanged: ['d'] };
  const before = structuredClone(diff);
  assert.deepEqual(contextDelta(diff), { read: ['a', 'c', 'z'], forget: ['b', 'y'], reuseCount: 1, requiresBase: true });
  assert.deepEqual(diff, before);
});
test('handles empty arrays', () => {
  assert.deepEqual(contextDelta({ added: [], removed: [], changed: [], unchanged: [] }), { read: [], forget: [], reuseCount: 0, requiresBase: true });
});
test('rejects malformed inputs, duplicates and overlaps', () => {
  const empty = { added: [], removed: [], changed: [], unchanged: [] };
  for (const input of [null, {}, { ...empty, added: 'a' }, { ...empty, added: [''] }, { ...empty, added: [1] }, { ...empty, added: ['a', 'a'] }, { ...empty, added: ['a'], unchanged: ['a'] }]) {
    assert.throws(() => contextDelta(input), TypeError);
  }
});

import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {buildMissionPlan,saveMissionPlan} from '../bin/mission-plan.mjs';
import {localCatalog} from '../bin/n1nd.mjs';

test('pre-delegation: receipts persist, private paths stay out of plan history',async()=>{
  const cwd=mkdtempSync(join(tmpdir(),'plan271-'));
  const env={PATHOS_MEMORY_HOME:cwd,PATHOS_N1ND_ORIGIN:'lab'};
  const request='Analisar contexto data.json';
  writeFileSync(join(cwd,'data.json'),JSON.stringify({before:{},after:{'private.py':'a'.repeat(64)}}));
  const plan=await buildMissionPlan(request,{cwd,env});
  assert.deepEqual(plan.routing.results[0].answer.read,['private.py']);
  assert.equal(plan.options.length,0);
  saveMissionPlan(cwd,plan);
  const saved=readFileSync(join(cwd,'missions','plans',plan.id+'.json'),'utf8');
  assert.ok(!saved.includes('private.py') && saved.includes('sourceSha256'));
  assert.equal(localCatalog(cwd,{...env,PATHOS_N1ND_AUTO:'0'},request),undefined);
  assert.equal(localCatalog(cwd,env,request+' and deploy'),undefined);
  assert.throws(()=>localCatalog(cwd,env,'Analyze context ..data.json'));
  const mixed=await buildMissionPlan('- '+request+'\n- Count lines in data.json',{cwd,env});
  assert.equal(mixed.routing.local,2);
});
