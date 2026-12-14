import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {localCatalog,policyHint} from '../bin/n1nd.mjs';
import {mine,route} from '../bin/n1nd-gold.mjs';
test('cross-project evidence, revalidation and no shell',()=>{
  const home=mkdtempSync(join(tmpdir(),'gold-'));
  const env={PATHOS_MEMORY_HOME:home};
  const roots=['a','b','c'].map(name=>{
    const dir=join(home,name);
    mkdirSync(dir);
    writeFileSync(join(dir,'x.js'),name);
    writeFileSync(join(dir,'package.json'),JSON.stringify({scripts:{verify:'sha256sum x.js'}}));
    return dir;
  });
  const [a,b,c]=roots;
  const request='Compute SHA-256 of x.js';
  const check=()=>localCatalog(c,env,'check npm verify');
  assert.equal(mine(a).length,2);
  const first=localCatalog(a,env,request);
  localCatalog(a,env,request);
  assert.equal(check(),undefined);
  localCatalog(b,env,request);
  assert.equal(check().receipt.transferred,true);
  assert.notDeepEqual(first.answer,check().answer);
  assert.match(policyHint(c,env,'Count lines in x.js'),/"x.js":1/);
  assert.equal(localCatalog(c,{...env,PATHOS_N1ND_AUTO:'0'},request),undefined);
  for(const scripts of [{verify:'sha256sum x.js && echo bad'},{verify:'sha256sum x.js',preverify:'echo bad'},{verify:'sha256sum y.js'}]){
    writeFileSync(join(c,'package.json'),JSON.stringify({scripts}));
    assert.equal(check(),undefined);
  }
});
test('coordination and cache change choice',()=>{
  const warm={input:34806,cached:395642,output:1698,coord:0};
  const fresh={input:53880,cached:71936,output:563,coord:0};
  const prices={input:1,cached:0.05,output:5};
  assert.equal(route({warm,fresh,prices}).choice,'fresh');
  assert.equal(route({warm,fresh,prices:{...prices,cached:0.04}}).choice,'warm');
  assert.equal(route({warm,fresh:{...fresh,coord:3000},prices}).choice,'warm');
  assert.equal(route({warm,fresh}).choice,'unknown');
});

test('runner transfer needs matching independent projects',()=>{
  const home=mkdtempSync(join(tmpdir(),'runner-'));
  const env={PATHOS_MEMORY_HOME:home};
  const run=(name,cmd,query)=>{
    const dir=join(home,name);
    mkdirSync(dir,{recursive:true});
    writeFileSync(join(dir,'package.json'),JSON.stringify({scripts:{test:cmd}}));
    return localCatalog(dir,env,query);
  };
  const q='Qual o executor de testes npm?';
  for (const name of ['a','a','b']) {
    assert.equal(run('c','tap',q),undefined);
    run(name,'tap','Identify npm test runner');
  }
  assert.equal(run('c','tap',q).receipt.transferred,true);
  for(const cmd of ['mocha','tap && echo bad','foo'])assert.equal(run('c',cmd,q),undefined);
});
