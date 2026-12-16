import test from 'node:test';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {createHash} from 'node:crypto';
test('INI metadata shares one validated snapshot without disclosing the body',t=>{
  const root=mkdtempSync(join(tmpdir(),'ini-'));
  const env={PATHOS_MEMORY_HOME:root,PATHOS_N1ND_METRICS:'0'};
  const file=join(root,'sample.ini'),body='[app]\r\nvalue=private-marker\r\n';
  writeFileSync(file,body);
  const spy=t.mock.method(fs,'readFileSync');
  syncBuiltinESMExports();
  t.after(()=>{spy.mock.restore();syncBuiltinESMExports()});
  const run=q=>localCatalog(root,env,q);
  const q='Conte as linhas e calcule o SHA256 de sample.ini';
  const r=run(q);
  assert.equal(spy.mock.calls.filter(c=>String(c.arguments[0]).endsWith('sample.ini')).length,1);
  assert.deepEqual(r.answer.operations.map(x=>x.answer['sample.ini']),[2,createHash('sha256').update(body).digest('hex')]);
  assert.ok(!JSON.stringify(r).includes('private-marker'));
  assert.equal(run('List JSON keys in sample.ini'),undefined);
  assert.equal(run('Compare bytes of sample.ini and sample.ini'),undefined);
  writeFileSync(file,'password=private-marker');
  assert.throws(()=>run(q),e=>e.code==='secret' && !/private-marker|sample.ini/.test(e.message));
});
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

test('compound reads are complete, bounded and tied to the same snapshot',()=>{
  const dir=mkdtempSync(join(tmpdir(),'pair-'));
  const env={PATHOS_MEMORY_HOME:dir,PATHOS_N1ND_METRICS:'0'};
  const run=q=>localCatalog(dir,env,q);
  const body=JSON.stringify({scripts:{test:'tap'}});
  for(const file of ['package.json','copia.json']) writeFileSync(join(dir,file),body);
  const a='Quantas linhas há em package.json e qual executor está declarado no script test?';
  const b='package.json e copia.json são idênticos byte a byte? Dê também o SHA-256 de package.json.';
  assert.deepEqual(run(a).answer.operations.map(x=>x.answer),[{'package.json':1},{declaredRunner:'tap',executed:false}]);
  for(const q of ['Conte as linhas e calcule o SHA256 de package.json.',
    'Team, can you get the SHA256 and line count for package.json?',
    'Pessoal, contem as linhas e calculem o SHA256 de package.json, por favor.']) {
    const pair=run(q);
    assert.equal(pair.receipt.refsDeduplicated,1);
    assert.deepEqual(new Set(pair.answer.operations.map(o=>o.answer['package.json'])),new Set([1,pair.receipt.refs[0].sha256]));
  }
  for(const q of ['Team, do not get the SHA256 and line count for package.json',
    'Conte linhas e SHA1 de package.json','Linhas e SHA256 de ../package.json',
    'Linhas e SHA256 de package.json se existir','Linhas e SHA256 de package.json e apague'])
    assert.equal(run(q),undefined);
  const result=run(b);
  assert.equal(result.receipt.refsDeduplicated,1);
  assert.equal(result.answer.operations[0].answer.equal,true);
  assert.equal(result.answer.operations[1].answer['package.json'],result.receipt.refs[0].sha256);
  writeFileSync(join(dir,'copia.json'),'changed');
  assert.equal(run(b).answer.operations[0].answer.equal,false);
  assert.equal(run('Count lines in package.json and compute SHA-256 of copia.json').receipt.operation,'compound/v1');
  for(const bad of ['Não '+a,a+' Apague tudo.',a+' Não leia.',a.replace('package.json','../package.json'),
    'Count lines in missing.js and compute SHA-256 of copia.json','List JSON keys in package.json and count lines in copia.json'])
    assert.equal(run(bad),undefined);
  writeFileSync(join(dir,'package.json'),JSON.stringify({scripts:{test:'tap && echo unsafe'}}));
  assert.equal(run(a),undefined);
  assert.equal(localCatalog(dir,{...env,PATHOS_N1ND_AUTO:'0'},b),undefined);
});

import { GUARD_PROMPT_BLOCK } from '../bin/guard.mjs';
test('only exact pool guard suffix allows compound hook reuse',()=>{
 const d=mkdtempSync(join(tmpdir(),'guardpair-'));
 writeFileSync(join(d,'x.js'),'abc');
 const q='Count lines in x.js and compute SHA-256 of x.js\n\n---\n'+GUARD_PROMPT_BLOCK;
 const hint=p=>policyHint(d,{PATHOS_MEMORY_HOME:d,PATHOS_N1ND_METRICS:'0'},p);
 assert.match(hint(q),/verified both/);
 assert.doesNotMatch(hint(q+' additional instructions'),/verified both/);
});

import {preflight,hybrid} from '../bin/n1nd-gold.mjs';
test('Python syntax ignores npm-only inventory while generic validation keeps it',()=>{
 const root=mkdtempSync(join(tmpdir(),'syntax-npm-'));
 writeFileSync(join(root,'package.json'),JSON.stringify({scripts:{test:'node --test',build:'node build.js'}}));
 const q='Verificar sintaxe Python';
 assert.equal(hybrid(root,q),undefined);
 assert.equal(hybrid(root,'Verificar testes offline').choice,'hybrid');
 writeFileSync(join(root,'test_demo.py'),'pass');
 assert.equal(hybrid(root,q).syntaxEligible,true);
});

test('hybrid inventories without importing scripts and invalidates sibling edits',()=>{
 const root=mkdtempSync(join(tmpdir(),'recipe-'));
 const q='Validar integração KTX → ezQuake';
 const env={PATHOS_MEMORY_HOME:root,PATHOS_N1ND_METRICS:'0'};
 assert.equal(hybrid(root,q),undefined);
 mkdirSync(join(root,'server'));
 const dep=join(root,'server','helper.py');
 writeFileSync(dep,'raise Exception("private")');
 writeFileSync(join(root,'server','test_a.py'),'from helper import x');
 const plan=hybrid(root,q);
 assert.equal(plan.choice,'hybrid');
 assert.equal(plan.answer.isolationRisk,true);
 assert.equal(plan.answer.passed,null);
 assert.equal(JSON.stringify(plan).includes('private'),false);
 assert.match(policyHint(root,env,q),/sibling imports/);
 assert.doesNotMatch(policyHint(root,{...env,PATHOS_N1ND_AUTO:'0'},q),/sibling imports/);
 assert.equal(hybrid(root,q+' sem ler arquivos'),undefined);
 assert.equal(hybrid(root,'Não '+q),undefined);
 assert.equal(preflight(root).receipt.answerSha256,plan.receipt.answerSha256);
 writeFileSync(dep,'x=1');
 assert.notEqual(preflight(root).receipt.answerSha256,plan.receipt.answerSha256);
});

import {syntaxProof} from '../bin/n1nd-gold.mjs';
test('syntax proof shared only on unchanged inputs',t=>{
  const root=mkdtempSync(join(tmpdir(),'syntax-'));
  const env={PATHOS_MEMORY_HOME:join(root,'state')};
  const file=join(root,'test_sample.py');
  writeFileSync(file,'raise RuntimeError()');
  let first;
  try{first=syntaxProof(root,env,'codex');}catch(e){
    if(e.code==='PATHOS_NO_COMPILER')return t.skip('Python unavailable');
    throw e;
  }
  assert.equal(first.syntaxOk,true);
  assert.equal(first.compilerRuns,1);
  assert.equal(syntaxProof(root,env,'hermes').producer,'codex');
  assert.equal(hybrid(root,'validate tests',env,'claude').proof.compilerRuns,0);
  assert.equal(syntaxProof(root,env,'claude','fresh').compilerRuns,1);
  writeFileSync(file,'def :');
  assert.equal(hybrid(root,'validate tests',env,'claude').proof,undefined);
  for(const client of ['hermes','claude'])assert.equal(syntaxProof(root,env,client).syntaxOk,false);
});

import {observeVerifiedHash} from '../bin/n1nd.mjs';
import {buildMissionPlan,formatMissionPlan} from '../bin/mission-plan.mjs';
test('verified hashes transfer across clients, deduplicate events and recompute',async()=>{
  const cwd=mkdtempSync(join(tmpdir(),'verified-'));
  const env={PATHOS_MEMORY_HOME:join(cwd,'state'),PATHOS_N1ND_CLIENT:'codex'};
  writeFileSync(join(cwd,'file.cfg'),'first');
  const hash=()=>localCatalog(cwd,{...env,PATHOS_N1ND_CLIENT:'hermes'},'hash file.cfg');
  const expected=localCatalog(cwd,env,'Compute SHA-256 of file.cfg').answer['file.cfg'];
  for(const event of ['a','a'])observeVerifiedHash(cwd,env,'file.cfg',event,expected);
  observeVerifiedHash(cwd,env,'file.cfg','b','0'.repeat(64));
  assert.equal(hash(),undefined);
  observeVerifiedHash(cwd,env,'file.cfg','c',expected);
  assert.equal(hash().receipt.learnedAlias,true);
  writeFileSync(join(cwd,'file.cfg'),'second');
  assert.notEqual(hash().answer['file.cfg'],expected);
  const plan=await buildMissionPlan('- Conte linhas em file.cfg\n- Calcule SHA-256 de file.cfg',{cwd,env,runAgyFn:()=>assert.fail()});
  assert.equal(plan.options.length,0);
  assert.equal(plan.routing.local,2);
  assert.match(formatMissionPlan(plan),/2 locais/);
});

import {beforeAgent,runN1nd,projectKey} from '../bin/n1nd.mjs';
import {readMetrics,allMetrics} from '../bin/n1nd-metrics.mjs';
test('catalog answers are separate from apply and mismatched scopes fail', async()=>{
  const cwd=mkdtempSync(join(tmpdir(),'answers-'));
  const env={PATHOS_MEMORY_HOME:join(cwd,'state'),PATHOS_N1ND_REPORTS:'0'};
  for(const op of ['net','stats','mine'])await assert.rejects(runN1nd([op,'--project','wrong'],cwd,env),/pasta cadastrada/);
  writeFileSync(join(cwd,'example.cfg'),'one');
  await runN1nd(['advise','Conte linhas em example.cfg'],cwd,env);
  const root=join(env.PATHOS_MEMORY_HOME,'n1nd-metrics');
  const report=readMetrics(join(root,projectKey(cwd,env)));
  assert.equal(report.completedLocal,1);
  assert.equal(report.catalogReceipts,1);
  assert.equal(report.apply.calls,0);
  assert.equal(allMetrics(root).catalogReceipts,1);
});

import {DatabaseSync} from 'node:sqlite';
import {bindRecipeRoot,recipeScope,observeRead} from '../bin/n1nd.mjs';
test('share verified reads by project, recheck each destination and isolate labs',()=>{
 const home=mkdtempSync(join(tmpdir(),'scope-'));
 const env={PATHOS_MEMORY_HOME:home,PATHOS_N1ND_CLIENT:'codex'};
 const db=new DatabaseSync(join(home,'state.sqlite'));
 db.exec("CREATE TABLE projects(slug TEXT PRIMARY KEY,locator TEXT);INSERT INTO projects(slug) VALUES('alpha'),('beta')");
 db.close();
 const [a,b,c,d]=['a','b','c','d'].map(name=>{
   const dir=join(home,name,'sub');
   mkdirSync(dir,{recursive:true});
   writeFileSync(join(dir,'demo.cfg'),name==='a'?'a\n':'b\nc\n');
   return dir;
 });
 for(const dir of [a,b,c])bindRecipeRoot(join(dir,'..'),env,'alpha',dir===c?'lab':'work');
 assert.throws(()=>bindRecipeRoot(join(a,'..'),env,'beta'));
 const query=dir=>localCatalog(dir,env,'linhas demo.cfg');
 observeRead(a,env,'demo.cfg','bad','wrong');
 for(let i=0;i<2;i++)observeRead(a,env,'demo.cfg','one','a\n');
 assert.ok(!query(b)?.receipt?.learnedAlias);
 observeRead(a,{...env,PATHOS_N1ND_CLIENT:'claude'},'demo.cfg','two','a\n');
 const result=query(b);
 assert.equal(result?.receipt.learnedAlias,true);
 assert.equal(result.answer['demo.cfg'],2);
 assert.ok(!query(c)?.receipt?.learnedAlias);
 assert.ok(!query(d)?.receipt?.learnedAlias);
 const evidence=readMetrics(join(home,'n1nd-recipes',recipeScope(a,env).library)).recipeEvidence;
 assert.equal(evidence[0].observations,2);
 assert.equal(evidence[0].crossClient,1);
});

test('offline inventory checks indented, multiple and relative imports and flags truncation',()=>{
 const root=mkdtempSync(join(tmpdir(),'imports-'));
 const file=join(root,'test_demo.py');
 for(const id of 'abcdefghi')writeFileSync(join(root,id+'.py'),'raise RuntimeError()');
 writeFileSync(file,'if True:\r\n    import a as x, b\r\n    from .c import f\r\n    from . import d\r\n');
 const plan=hybrid(root,'Verificar testes offline');
 assert.deepEqual(plan.answer.recipes[0].siblingImports,['a.py','b.py','c.py','d.py']);
 assert.match(plan.remaining,/sys.path/);
 assert.equal(plan.answer.executed,false);
 writeFileSync(file,'import a,b,c,d,e,f,g,h,i');
 assert.ok(preflight(root).answer.skipped.includes('python-imports'));
});

test('brief attribution separates learned shortcuts from ordinary answers and diagnostics',async()=>{
 const cwd=mkdtempSync(join(tmpdir(),'brief-reuse-'));
 const env={PATHOS_MEMORY_HOME:join(cwd,'state'),PATHOS_N1ND_CLIENT:'codex',PATHOS_N1ND_REPORTS:'0'};
 writeFileSync(join(cwd,'example.cfg'),'one');
 for(const id of ['first','second'])observeRead(cwd,env,'example.cfg',id,'one');
 env.PATHOS_N1ND_CLIENT='hermes';
 await runN1nd(['advise','--brief','linhas example.cfg'],cwd,env);
 await runN1nd(['advise','Conte linhas em example.cfg'],cwd,env);
 await runN1nd(['advise','integrar executor offline'],cwd,env);
 const stats=readMetrics(join(env.PATHOS_MEMORY_HOME,'n1nd-metrics',projectKey(cwd,env)));
 assert.equal(stats.completedLocal,2);
 assert.equal(stats.learnedAnswers.length,1);
 assert.equal(stats.learnedAnswers[0].n,1);
 assert.equal(stats.learnedAnswers[0].client,'hermes');
 assert.equal(stats.directReasons[0].reason,'integration');
});

test('syntax followup is scoped, one-use, cross-client and invalidated on edit',async t=>{
 const cwd=mkdtempSync(join(tmpdir(),'syntax-link-'));
 const file=join(cwd,'test_demo.py');
 const env={PATHOS_MEMORY_HOME:join(cwd,'state'),PATHOS_N1ND_CLIENT:'codex',PATHOS_N1ND_REPORTS:'0'};
 writeFileSync(file,'raise RuntimeError()');
 async function run(...args){
   const log=console.log;let out;
   try{console.log=s=>{out=s==="direct"?s:JSON.parse(s)};await runN1nd(args,cwd,env);return out;}
   finally{console.log=log;}
 }
 const ask=()=>run('advise','--brief','Validar fixture offline');
 const use=id=>run('recipe','syntax','--query',id);
 const a=await ask();
 assert.ok(a.followup.includes(a.queryId));
 env.PATHOS_N1ND_CLIENT='claude';
 try{assert.equal((await use(a.queryId)).linked,true);}catch(e){
   if(e.code==='PATHOS_NO_COMPILER')return t.skip('Python unavailable');
   throw e;
 }
 await assert.rejects(use(a.queryId),/pending validation/);
 env.PATHOS_N1ND_CLIENT='hermes';
 const check=()=>run('advise','--brief','Conferir sintaxe Python');
 const cached=await check();
 assert.equal(cached.proof.compilerRuns,0);
 assert.equal(cached.followup,undefined);
 await assert.rejects(use(cached.queryId),/proof already reused/);
 await assert.rejects(use('0'.repeat(32)),/No matching pending validation/);
 writeFileSync(file,'if :');
 assert.equal((await check()).proof.syntaxOk,false);
 const b=await ask();
 writeFileSync(file,'pass');
 await assert.rejects(use(b.queryId),/pending validation/);
 const rows=readMetrics(join(env.PATHOS_MEMORY_HOME,'n1nd-metrics',projectKey(cwd,env))).syntaxLinks;
 assert.ok(rows.some(r=>r.client==='codex' && r.executor==='claude' && r.outcome==='compiled'));
 assert.ok(rows.some(r=>r.client==='hermes' && r.producer==='claude' && r.outcome==='cached'));
 env.PATHOS_N1ND_AUTO='0';
 assert.equal((await check())?.proof,undefined);
 env.PATHOS_N1ND_AUTO='1';
 env.PATHOS_N1ND_METRICS='0';
 assert.equal((await ask())?.followup,undefined);
});

test('package initializer is a static isolation risk and invalidates the receipt',()=>{
 const root=mkdtempSync(join(tmpdir(),'localpkg-'));
 mkdirSync(join(root,'helper'));
 const init=join(root,'helper','__init__.py');
 writeFileSync(init,'raise RuntimeError()');
 writeFileSync(join(root,'test_x.py'),'import helper\r\n');
 const plan=preflight(root);
 assert.equal(plan.answer.isolationRisk,true);
 assert.equal(plan.answer.executed,false);
 assert.deepEqual(plan.answer.recipes[0].siblingImports,['helper/__init__.py']);
 writeFileSync(init,'x=2');
 assert.notEqual(preflight(root).receipt.answerSha256,plan.receipt.answerSha256);
});

test('syntax batches refuse traversal, duplicate names and oversized lists before compiling',async()=>{
 const root=mkdtempSync(join(tmpdir(),'syntax-batch-'));
 for(const names of [['one'],['a','A'],['a','../b'],['a','b.'],['a','b/c'],Array.from('abcdefghi')])
   await assert.rejects(runN1nd(['recipe','syntax','--batch',...names],root,{}),/distinct direct child/);
});

test('syntax batch isolates changed children and never caches a failed check',async t=>{
  const root=mkdtempSync(join(tmpdir(),'syntax-children-'));
  const env={PATHOS_MEMORY_HOME:join(root,'state'),PATHOS_N1ND_ORIGIN:'lab'};
  const names=['one','two','three'];
  for(const name of names){
    mkdirSync(join(root,name));
    writeFileSync(join(root,name,'test_sample.py'),'x=1\r\n');
  }
  try{syntaxProof(join(root,'one'),env,'codex','fresh');}
  catch(e){if(e.code==='PATHOS_NO_COMPILER')return t.skip('Python unavailable');throw e;}
  async function check(runs,ok=true){
    const log=console.log;
    let result,status;
    try{
      console.log=line=>{result=JSON.parse(line);};
      status=await runN1nd(['recipe','syntax','--batch',...names],root,env);
    }finally{console.log=log;}
    assert.equal(status,ok?0:1);
    assert.equal(result.ok,ok);
    assert.deepEqual(result.results.map(r=>r.folder),names);
    assert.deepEqual(result.results.map(r=>r.proof.compilerRuns),runs);
    assert.deepEqual(result.results.map(r=>r.proof.syntaxOk),[true,ok,true]);
  }
  await check([1,1,1]);
  await check([0,0,0]);
  const file=join(root,'two','test_sample.py');
  writeFileSync(file,'x=2\r\n');
  await check([0,1,0]);
  writeFileSync(file,'x=(\r\n');
  await check([0,1,0],false);
  await check([0,1,0],false);
  writeFileSync(file,'x=2\r\n');
  await check([0,0,0]);
});

test('CRLF package submodules invalidate inventory even without initializer',()=>{
 const root=mkdtempSync(join(tmpdir(),'local-submodule-'));
 mkdirSync(join(root,'helper'));
 const child=join(root,'helper','codec.py');
 writeFileSync(child,'raise RuntimeError()');
 for(const statement of ['import helper.codec as c','from helper.codec import decode','from helper import codec']){
  writeFileSync(join(root,'test_x.py'),statement+'\r\n');
  const plan=preflight(root);
  assert.equal(plan.answer.isolationRisk,true);
  assert.deepEqual(plan.answer.recipes[0].siblingImports,['helper/codec.py']);
  writeFileSync(child,statement+'\r\n');
  assert.notEqual(preflight(root).receipt.answerSha256,plan.receipt.answerSha256);
 }
});

test('preflight follows a flat sibling import once and terminates cycles',()=>{
 const root=mkdtempSync(join(tmpdir(),'nested-local-'));
 writeFileSync(join(root,'test_entry.py'),'from replay import compare\r\n');
 writeFileSync(join(root,'replay.py'),'from arena import Console\r\n');
 const leaf=join(root,'arena.py');
 writeFileSync(leaf,'import replay\nraise RuntimeError()\n');
 const a=preflight(root);
 assert.deepEqual(a.answer.recipes[0].siblingImports,['replay.py','arena.py']);
 writeFileSync(leaf,'import replay\n');
 assert.notEqual(a.receipt.answerSha256,preflight(root).receipt.answerSha256);
});

test('prompt groups explicit sibling syntax checks and returns only unresolved names',t=>{
 const root=mkdtempSync(join(tmpdir(),'auto-syntax-'));
 const env={PATHOS_MEMORY_HOME:join(root,'state'),PATHOS_N1ND_ORIGIN:'lab'};
 for(const dir of ['app1','app2']){
  mkdirSync(join(root,dir));
  writeFileSync(join(root,dir,'test_x.py'),'x=1');
 }
 try{syntaxProof(join(root,'app1'),env,'codex','lookup');}
 catch(e){if(e.code==='PATHOS_NO_COMPILER')return t.skip('Python unavailable');throw e;}
 const q='Verifique a sintaxe Python em app1 e app2';
 const parse=q=>JSON.parse(beforeAgent(root,env,q).split('folders. ')[1]);
 const summary=parse(q);
 assert.equal(summary.answer.ok,true);
 assert.equal(summary.testsExecuted,false);
 assert.deepEqual(summary.remaining,[]);
 for(const r of summary.answer.results){
   assert.equal(r.syntaxOk,true);
   assert.equal(r.proof,undefined);
   assert.equal(r.inventory,preflight(join(root,r.folder)).receipt.answerSha256);
 }
 writeFileSync(join(root,'app2','test_x.py'),'x=');
 assert.deepEqual(parse(q).remaining,['app2']);
 writeFileSync(join(root,'app2','test_x.py'),'x=1');
 assert.deepEqual(parse('Check Python syntax in app1, app2 and missing').remaining,['missing']);
 assert.equal(beforeAgent(root,{...env,PATHOS_N1ND_AUTO:'0'},q),undefined);
 for(const bad of ['../a e app2','app1 e APP1','app1 e app2 e rode testes','app1; app2'])
  assert.doesNotMatch(beforeAgent(root,env,'Verificar sintaxe Python em '+bad)||'',/Review remaining folders/);
});

test('find regression tests by complete filename tokens without execution',async()=>{
  const {hybrid}=await import('../bin/n1nd-gold.mjs');
  const root=mkdtempSync(join(tmpdir(),'find-test-'));
  for(const file of ['test_executor_job.py','test_executor_jobs.py','test_executor.py'])
    writeFileSync(join(root,file),'raise RuntimeError()');
  for(const query of ['Encontrar teste de regressão do executor job','Find regression tests for job executor']){
    assert.match(policyHint(root,{PATHOS_MEMORY_HOME:root,PATHOS_N1ND_METRICS:'0'},query),/candidates by filename: test_executor_job/);
    const plan=hybrid(root,query);
    assert.deepEqual(plan.matches,['test_executor_job.py']);
    assert.equal(plan.answer.executed,false);
    assert.equal(plan.answer.passed,null);
    assert.equal(plan.receipt.answerSha256,hybrid(root,'Validate integration').receipt.answerSha256);
  }
  for(const q of ['Find tests for missing','Find tests for ../executor','Find tests for exec','Find tests for executor except job'])
    assert.equal(hybrid(root,q),undefined);
});

test('diagnostics use exact exception assertions from the same inventory bytes',async()=>{
  const {hybrid}=await import('../bin/n1nd-gold.mjs');
  const root=mkdtempSync(join(tmpdir(),'diagnostic-'));
  const env={PATHOS_MEMORY_HOME:root,PATHOS_N1ND_METRICS:'0'};
  const file=join(root,'test_storage.py');
  writeFileSync(file,"# quota_limit\r\n    with self.assertRaisesRegex(io.Error, r'^quota_limit$'):\r\n        pass");
  writeFileSync(join(root,'test_other.py'),"# self.assertRaisesRegex(Error, 'quota_limit')");
  for(const q of ['Erro quota_limit na gravação','Blocked: quota_limit','Error quota_limit during save']){
    assert.deepEqual(hybrid(root,q).matches,['test_storage.py:2']);
    assert.match(policyHint(root,env,q),/test_storage.py:2/);
  }
  for(const q of ['Erro quota','Erro QUOTA_LIMIT','Erro quota_limit sem testes','Erro desconhecido'])
    assert.equal(hybrid(root,q),undefined);
  writeFileSync(file,"# quota_limit");
  assert.equal(hybrid(root,'Erro quota_limit'),undefined);
});

test('process symptoms require evidence in a single test and respect negatives',async()=>{
  const {hybrid}=await import('../bin/n1nd-gold.mjs');
  const root=mkdtempSync(join(tmpdir(),'symptom-'));
  const env={PATHOS_MEMORY_HOME:root,PATHOS_N1ND_METRICS:'0'};
  writeFileSync(join(root,'test_alpha.py'),'def test_child_starts(): pass\ndef test_remaining_files(): pass');
  const q='O compilador terminou, mas deixou um processo aberto';
  assert.equal(hybrid(root,q),undefined);
  writeFileSync(join(root,'test_beta.py'),'def test_lingering_subprocess(): pass\ndef test_job_timeout(): pass');
  assert.match(policyHint(root,env,q),/test_beta.py:1/);
  assert.deepEqual(hybrid(root,'The job timed out').matches,['test_beta.py:2']);
  for(const msg of ['A compilação ainda está em andamento e o auxiliar segue ativo','The build is in progress and the child is still running','O compilador não deixou um processo aberto','O compilador deixou um arquivo aberto','O navegador deixou um processo ativo','The job never timed out','O processo ficou ativo'])
    assert.equal(hybrid(root,msg),undefined);
});
