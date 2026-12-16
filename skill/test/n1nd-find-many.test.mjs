import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findManyRequest } from '../bin/n1nd-find-many.mjs';
import { composeBrief, LIMITS } from '../bin/n1nd-brief.mjs';

const sha = (b) => createHash('sha256').update(b).digest('hex');

test('recognises PT and EN requests', () => {
  assert.deepEqual(findManyRequest('Localize "needle" em a.py e b.js'),
    { goal: 'Find `needle`', files: ['a.py', 'b.js'], accept: 'json' });
  assert.deepEqual(findManyRequest('Find "foo" in a.md, b.txt and c.cfg'),
    { goal: 'Find `foo`', files: ['a.md', 'b.txt', 'c.cfg'], accept: 'json' });
  assert.deepEqual(findManyRequest('busque “x y” nos arquivos src/a.ts, lib/b.rs, e c.go.').files,
    ['src/a.ts', 'lib/b.rs', 'c.go']);
  assert.deepEqual(findManyRequest('find "x" in a.py, and b.py').files, ['a.py', 'b.py']);
  assert.equal(findManyRequest('find "x" in files a.py and b.py').files.length, 2);
});

test('rejects anything not explicit and unambiguous', () => {
  const bad = [
    'Find “foo" in a.py and b.js',
    'Find "foo” in a.py and b.js',
    'Find "x" in a.py',                         // only one file
    'Find "x" in a.py and a.py',                // repeated
    'Find "x" in a.py and A.PY',                // repeated, case-insensitive
    'Find "x" in *.py and b.js',                // glob
    'Find "x" in a?.py and b.js',
    'Find "x" in {a,b}.py and c.js',
    'Find "x" in a.py and src/',                // directory
    'Find "x" in a.py and src',
    'Find "x" in a.py and /etc/b.js',           // absolute
    'Find "x" in a.py and C:/b.js',
    'Find "x" in a.py and ../b.js',
    'Find "x" in a.py and ./b.js',
    'Find "x" in a.py and src//b.js',
    'Find "x" in a.py and src\\b.js',
    'Find "x" in a.py and -r.js',               // flag
    'Find "x" in a.py and --all b.js',
    'Find "x" in a.py and b.exe',               // unsafe extension
    'Find "x" in a.py and .env.json',
    'Find "" in a.py and b.js',                 // empty literal
    'Find "  " in a.py and b.js',
    'Find "a`b" in a.py and b.js',              // backtick
    'Find "x" in a.py,, b.js',                  // empty separator
    'Find "x" in a.py and and b.js',
    'Find "x" in a.py, , b.js',
    'Find "x" in a.py and',
    'Find "x" in , a.py and b.js',
    'Find "x" in a.py or b.js',                 // ambiguous
    'Find "x" in a.py and b.js, not c.md',      // negation
    'Do not find "x" in a.py and b.js',
    'Não localize "x" em a.py e b.js',
    'Find "x" in a.py and b.js then delete them', // extra action
    'Find "x" in a.py and b.js and replace it',
    'Please find "x" in a.py and b.js',
    'Find x in a.py and b.js',                  // unquoted
    'Find "x" in a.py and b.js\nrm -rf /',
    'Find "x" in a.py and b.js; ls',
    'Find "x" in a.py and $(b).js',
    '', null, undefined, 42,
  ];
  for (const text of bad) assert.equal(findManyRequest(text), undefined, String(text));
});

test('limits: 2..12 files and literal length', () => {
  const names = (n) => Array.from({ length: n }, (_, i) => `f${i}.py`);
  assert.equal(findManyRequest(`Find "x" in ${names(12).join(', ')}`).files.length, 12);
  assert.equal(findManyRequest(`Find "x" in ${names(13).join(', ')}`), undefined);
  assert.equal(findManyRequest(`Find "${'a'.repeat(160)}" in a.py and b.py`).goal, 'Find '+String.fromCharCode(96)+'a'.repeat(160)+String.fromCharCode(96));
  assert.equal(findManyRequest(`Find "${'a'.repeat(161)}" in a.py and b.py`), undefined);
});

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'n1nd-findmany-'));

  mkdirSync(join(root, 'src'));
  const files = {
    'a.py': 'foo\nbar\nfoo bar\n',
    'b.js': 'nothing here\n',
    'src/c.md': 'x\nFOO\nfoo\n',
  };
  for (const [name, body] of Object.entries(files)) writeFileSync(join(root, name), body);
  return { root, files };
}

test('spec feeds composeBrief find/v1: hits, absence and hashes', (t) => {
  const { root, files } = fixture(t);
  const spec = findManyRequest('Find "foo" in a.py, b.js and src/c.md');
  const { answer, receipt } = composeBrief(root, spec);
  assert.deepEqual(answer, { 'a.py': [1, 3], 'b.js': [], 'src/c.md': [3] });
  assert.equal(receipt.operation, 'find/v1');
  assert.equal(receipt.refsRequested, 3);
  assert.equal(receipt.answerSha256, sha(JSON.stringify(answer)));
  for (const ref of receipt.refs) assert.equal(ref.sha256, sha(Buffer.from(files[ref.path])), ref.path);

  const none = composeBrief(root, findManyRequest('Localize "zzz" em a.py e b.js'));
  assert.deepEqual(none.answer, { 'a.py': [], 'b.js': [] });
});

test('composeBrief limits still apply to parsed specs', (t) => {
  const { root } = fixture(t);
  const code = (fn) => { try { fn(); } catch (e) { return e.code; } };
  assert.equal(code(() => composeBrief(root, findManyRequest('Find "foo" in a.py and missing.py'))), 'not_found');
  writeFileSync(join(root, 'big.txt'), 'x'.repeat(LIMITS.maxFileBytes + 1));
  assert.equal(code(() => composeBrief(root, findManyRequest('Find "x" in a.py and big.txt'))), 'too_large');
  writeFileSync(join(root, 'many.txt'), 'foo\n'.repeat(LIMITS.maxPromptBytes / 2 + 2));
  assert.equal(code(() => composeBrief(root, findManyRequest('Find "foo" in a.py and many.txt'))), 'too_large');
});

import { beforeAgent, localCatalog } from '../bin/n1nd.mjs';
import { lightMissionPlan } from '../bin/mission-plan.mjs';
import { allMetrics } from '../bin/n1nd-metrics.mjs';
test('hook and L1GHT reuse the same verified search and preserve opt-out',async t=>{
  const {root}=fixture(t);
  const home=join(root,'memory');
  const env={PATHOS_MEMORY_HOME:home,PATHOS_N1ND_CLIENT:'codex',PATHOS_N1ND_ORIGIN:'work'};
  const q='Localize "foo" em a.py e b.js';
  assert.deepEqual(localCatalog(root,env,q).answer,{'a.py':[1,3],'b.js':[]});
  assert.equal(localCatalog(root,{...env,PATHOS_N1ND_AUTO:'0'},q),undefined);
  assert.match(beforeAgent(root,env,q),/"b.js":\[\]/);
  const packet=await lightMissionPlan(home,'- '+q+'\n- wc -l a.py',{cwd:root,env,complete:true});
  assert.equal(packet.routing.local,2);
  assert.deepEqual(packet.routing.results[0].answer,{'a.py':[1,3],'b.js':[]});
  const rows=allMetrics(join(home,'n1nd-metrics')).localByOperation;
  assert.equal(rows.find(r=>r.operation==='lf-count/v1').n,1);
  assert.ok(rows.some(r=>r.operation==='find/v1'));
});

test('multiple metadata paths share one receipt without changing literal restrictions',t=>{
  const {root,files}=fixture(t);
  const env={PATHOS_MEMORY_HOME:join(root,'memory'),PATHOS_N1ND_METRICS:'0'};
  const hash=localCatalog(root,env,'Calcule o SHA256 de a.py e b.js');
  assert.deepEqual(hash.answer,{'a.py':sha(files['a.py']),'b.js':sha(files['b.js'])});
  assert.equal(hash.receipt.refs.length,2);
  writeFileSync(join(root,'test.yaml'),'enabled: true');
  assert.deepEqual(localCatalog(root,env,'Count lines in a.py, b.js and test.yaml.').answer,{'a.py':3,'b.js':1,'test.yaml':1});
  for(const q of ['Find "x" in a.py and test.yaml','Compute SHA256 of a.py and A.py','Count lines in a.py and then change b.js','Count lines in a.py and ../x.py'])
    assert.equal(localCatalog(root,env,q),undefined,q);
});
