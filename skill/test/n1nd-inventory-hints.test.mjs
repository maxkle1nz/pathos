import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {hybrid} from '../bin/n1nd-gold.mjs';

function project(scripts){
  const root=mkdtempSync(join(tmpdir(),'inventory-hints-'));
  writeFileSync(join(root,'marker.js'),"require('fs').writeFileSync('ran','1')");
  writeFileSync(join(root,'package.json'),JSON.stringify(scripts===undefined?{}:{scripts}));
  return root;
}
const ask=(root,request)=>hybrid(root,request,{});

test('Verificar build e Check tests listam comandos npm sem executar nem expor corpo',()=>{
  const body='node marker.js && vite build';
  const root=project({build:body,test:'node marker.js && vitest'});
  const build=ask(root,'Verificar build');
  assert.deepEqual(build?.commands,['npm run build']);
  assert.ok(!JSON.stringify(build).includes(body));
  assert.ok(!JSON.stringify(build).includes('vitest'));
  assert.equal(build.answer.executed,false);
  assert.equal(build.answer.passed,null);
  assert.deepEqual(ask(root,'Check tests')?.commands,['npm test']);
  assert.equal(existsSync(join(root,'ran')),false);
});

test('Verificar testes offline lista apenas npm test, sem prometer isolamento',()=>{
  const root=project({test:'node marker.js',build:'vite build'});
  const result=ask(root,'Verificar testes offline');
  assert.deepEqual(result?.commands,['npm test']);
  assert.ok(!JSON.stringify(result).includes('node marker.js'));
  assert.match(result.remaining,/Offline use unverified/);
  assert.match(result.remaining,/No build or test ran/);
  assert.equal(existsSync(join(root,'ran')),false);
});

test('script ausente ou vazio nao gera commands',()=>{
  for(const scripts of [undefined,{},{build:''},{build:'   '},{test:'x'}]){
    const result=ask(project(scripts),'Verificar build');
    assert.equal(result?.commands,undefined);
  }
  for(const scripts of [undefined,{},{test:''},{test:'  '},{build:'x'}]){
    assert.equal(ask(project(scripts),'Check tests')?.commands,undefined);
    assert.equal(ask(project(scripts),'Verificar testes offline')?.commands,undefined);
  }
});

test('pedido com alvo especifico nao ganha commands',()=>{
  const root=project({build:'vite build',test:'vitest'});
  for(const request of ['Verificar build do cliente','Check tests do servidor','Verificar testes offline do cliente']){
    assert.equal(ask(root,request)?.commands,undefined,request);
  }
});
