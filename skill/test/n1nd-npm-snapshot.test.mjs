import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {hybrid, preflight} from '../bin/n1nd-gold.mjs';

function project(pkg) {
  const root = fs.mkdtempSync(join(tmpdir(), 'npm-snap-'));
  if (pkg !== undefined) fs.writeFileSync(join(root, 'package.json'), typeof pkg === 'string' ? pkg : JSON.stringify(pkg));
  return root;
}

function countReads(fn) {
  const orig = fs.readFileSync;
  let n = 0;
  fs.readFileSync = function (p, ...rest) {
    if (String(p).endsWith('package.json')) n++;
    return orig.call(this, p, ...rest);
  };
  try { return {value: fn(), reads: n}; } finally { fs.readFileSync = orig; }
}

const Q = 'o que eu digito para rodar os testes deste projeto';

test('npm discovery reads package.json exactly once', () => {
  const root = project({scripts: {test: 'node --test', build: 'node build.js'}});
  const {value, reads} = countReads(() => hybrid(root, 'me mostre os comandos de build e teste'));
  assert.equal(reads, 1);
  assert.deepEqual([...value.commands].sort(), ['npm run build', 'npm test']);
  const pkgRecipes = value.answer.recipes.filter(r => r.source === 'package.json');
  assert.ok(pkgRecipes.length >= 2);
  assert.equal(new Set(pkgRecipes.map(r => r.sha256)).size, 1);
});

test('preflight alone reads package.json once and keeps the digest', () => {
  const root = project({scripts: {test: 'node --test', lint: 'x'}});
  const {value, reads} = countReads(() => preflight(root));
  assert.equal(reads, 1);
  assert.ok(value.answer.recipes.length >= 2);
});

test('rejections are preserved', () => {
  assert.equal(hybrid(project({scripts: {test: '  '}}), Q), undefined);
  assert.equal(hybrid(project({scripts: {test: ''}}), Q), undefined);
  assert.equal(hybrid(project({scripts: {lint: 'x'}}), Q), undefined);
  assert.equal(hybrid(project({}), Q), undefined);
  assert.equal(hybrid(project('{not json'), Q), undefined);
  assert.equal(hybrid(project(undefined), Q), undefined);
  assert.equal(hybrid(project({scripts: {test: 'node --test', build: ' '}}), 'me mostre os comandos de build e teste'), undefined);
});

test('symlinked package.json is rejected', (t) => {
  const root = project(undefined);
  const real = join(root, 'real.json');
  fs.writeFileSync(real, JSON.stringify({scripts: {test: 'node --test'}}));
  try { fs.symlinkSync(real, join(root, 'package.json')); } catch { t.skip('symlink unavailable'); return; }
  assert.equal(hybrid(root, Q), undefined);
});

import {runN1nd} from '../bin/n1nd.mjs';

test('consecutive checks share only their inventory and keep separate IDs', async t => {
  const cwd=project({scripts:{test:'node --test', build:'node build.js'}});
  const env={PATHOS_MEMORY_HOME:join(cwd,'state'),PATHOS_N1ND_REPORTS:'0'};
  const out=t.mock.method(console,'log',()=>{});
  const spy=t.mock.method(fs,'readFileSync');
  const checks=['Verificar testes offline','Verificar build'];
  const run=(...items)=>runN1nd(['advise','--brief','--batch',...items],cwd,env);
  const reads=()=>spy.mock.calls.filter(c=>c.arguments[0]===join(cwd,'package.json')).length;
  assert.equal(await run(...checks),0);
  assert.equal(reads(),1);
  const answers=()=>out.mock.calls.map(c=>JSON.parse(JSON.parse(c.arguments[0]).answer));
  const [a,b]=answers();
  assert.equal(a.choice,'hybrid');
  assert.equal(a.inventory,b.inventory);
  assert.notEqual(a.queryId,b.queryId);
  fs.writeFileSync(join(cwd,'package.json'),JSON.stringify({scripts:{test:'vitest'}}));
  fs.writeFileSync(join(cwd,'note.txt'),'abc');
  assert.equal(await run(...checks,'Conte as linhas de note.txt',...checks),0);
  assert.equal(reads(),3);
  assert.notEqual(a.inventory,answers()[2].inventory);
});
