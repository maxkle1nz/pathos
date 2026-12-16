import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {syntaxProof} from '../bin/n1nd-gold.mjs';

const counts=r=>[r.filesReused,r.filesCompiled];
const invariant=r=>{
  assert.ok(Number.isInteger(r.filesReused) && r.filesReused>=0);
  assert.ok(Number.isInteger(r.filesCompiled) && r.filesCompiled>=0);
  assert.equal(r.filesReused+r.filesCompiled,r.filesChecked);
};
const setup=prefix=>{
  const root=mkdtempSync(join(tmpdir(),prefix));
  const a=join(root,'test_a.py'),b=join(root,'test_b.py');
  writeFileSync(a,'x = 1\n');
  writeFileSync(b,'y = 2\n');
  return {root,a,b,env:{PATHOS_MEMORY_HOME:join(root,'state')}};
};
const python=(t,fn)=>{
  try{return fn();}catch(e){
    if(e.code==='ENOENT' || /Python compiler unavailable|ENOENT/.test(String(e.message))){t.skip('Python unavailable');return null;}
    throw e;
  }
};

test('incremental syntax: first 0/2, other account 2/0, one changed 1/1',t=>{
  const {root,a,env}=setup('syninc-');
  const first=python(t,()=>syntaxProof(root,env,'codex'));
  if(!first)return;
  invariant(first);
  assert.equal(first.filesChecked,2);
  assert.deepEqual(counts(first),[0,2]);
  assert.equal(first.reused,false);
  assert.equal(first.compilerRuns,1);

  const other=syntaxProof(root,env,'hermes');
  invariant(other);
  assert.deepEqual(counts(other),[2,0]);
  assert.equal(other.reused,true);
  assert.equal(other.compilerRuns,0);
  assert.equal(other.producer,'codex');

  writeFileSync(a,'x = 10\n');
  const changed=syntaxProof(root,env,'claude');
  invariant(changed);
  assert.deepEqual(counts(changed),[1,1]);
  assert.equal(changed.reused,false);
  assert.equal(changed.compilerRuns,1);
  assert.equal(changed.syntaxOk,true);

  const again=syntaxProof(root,env,'codex');
  invariant(again);
  assert.deepEqual(counts(again),[2,0]);
});

test('incremental syntax: errors are never reused',t=>{
  const {root,a,env}=setup('synerr-');
  if(!python(t,()=>syntaxProof(root,env,'codex')))return;
  writeFileSync(a,'def :\n');
  for(const client of ['codex','hermes','claude']){
    const r=syntaxProof(root,env,client);
    invariant(r);
    assert.equal(r.syntaxOk,false);
    assert.equal(r.reused,false);
    assert.equal(r.compilerRuns,1);
    assert.ok(r.filesReused<r.filesChecked);
  }
  assert.equal(syntaxProof(root,env,'claude','lookup'),undefined);
});

test('incremental syntax: lab and work do not share proofs',t=>{
  const {root,env}=setup('synorg-');
  const work={...env};
  const lab={...env,PATHOS_N1ND_ORIGIN:'lab'};
  if(!python(t,()=>syntaxProof(root,work,'codex')))return;
  const l=syntaxProof(root,lab,'codex');
  invariant(l);
  assert.deepEqual(counts(l),[0,2]);
  assert.deepEqual(counts(syntaxProof(root,lab,'hermes')),[2,0]);
  assert.deepEqual(counts(syntaxProof(root,work,'hermes')),[2,0]);
});

test('incremental syntax: --fresh ignores the cache',t=>{
  const {root,env}=setup('synfresh-');
  if(!python(t,()=>syntaxProof(root,env,'codex')))return;
  const f=syntaxProof(root,env,'claude','fresh');
  invariant(f);
  assert.deepEqual(counts(f),[0,2]);
  assert.equal(f.reused,false);
  assert.equal(f.compilerRuns,1);
});

test('incremental syntax: lookup never compiles',t=>{
  const {root,a,env}=setup('synlook-');
  // no cache at all
  if(!python(t,()=>{assert.equal(syntaxProof(root,env,'codex','lookup'),undefined);return true;}))return;
  if(!python(t,()=>syntaxProof(root,env,'codex')))return;
  const hit=syntaxProof(root,env,'hermes','lookup');
  invariant(hit);
  assert.deepEqual(counts(hit),[2,0]);
  assert.equal(hit.compilerRuns,0);
  // partial cache: lookup refuses and does not store anything
  writeFileSync(a,'x = 99\n');
  assert.equal(syntaxProof(root,env,'hermes','lookup'),undefined);
  assert.equal(syntaxProof(root,env,'hermes','lookup'),undefined);
  const real=syntaxProof(root,env,'hermes');
  invariant(real);
  assert.deepEqual(counts(real),[1,1]);
  assert.equal(real.compilerRuns,1);
});
test('invalidates a changed sibling and rejects unstable inventories without running Python source',t=>{
  const {root,a,env}=setup('synscope-');
  const helper=join(root,'helper.py');
  writeFileSync(helper,'x=1\n');
  writeFileSync(a,'import helper\nraise RuntimeError()\n');
  const first=python(t,()=>syntaxProof(root,env,'codex'));
  if(!first)return;
  assert.equal(first.syntaxOk,true);
  assert.equal(first.testsExecuted,false);
  writeFileSync(helper,'x=2\n');
  const next=syntaxProof(root,env,'claude');
  assert.equal(next.crossAgentFiles,1);
  assert.deepEqual(counts(next),[1,1]);
  writeFileSync(a,'x = 4\n');
  assert.deepEqual(counts(syntaxProof(root,{...env,PATHOS_N1ND_METRICS:'0'},'hermes')),[0,2]);
  assert.equal(syntaxProof(root,env,'hermes','lookup'),undefined);
});
test('failed batch keeps only the successful independent syntax check',t=>{
  const {root,a,env}=setup('synpart-');
  writeFileSync(a,'def :\n');
  const first=python(t,()=>syntaxProof(root,env,'codex'));
  if(!first)return;
  assert.equal(first.syntaxOk,false);
  assert.deepEqual(counts(first),[0,2]);
  const second=syntaxProof(root,env,'hermes');
  assert.equal(second.syntaxOk,false);
  assert.deepEqual(counts(second),[1,1]);
});
test('file counters count a proof once and exclude lab from work totals',async()=>{
  const {recordMetric,allMetrics,syntaxLink}=await import('../bin/n1nd-metrics.mjs');
  const root=mkdtempSync(join(tmpdir(),'syncounts-'));
  const proof={syntaxOk:true,filesChecked:3,filesReused:2,filesCompiled:1,crossAgentFiles:1};
  for(const origin of ['lab','work']){
    const dir=join(root,(origin==='work'?'a':'b').repeat(64));
    const env={PATHOS_N1ND_CLIENT:'codex',PATHOS_N1ND_ORIGIN:origin};
    const binding='c'.repeat(64),id='d'.repeat(32);
    assert.ok(recordMetric(dir,'advice',{channel:'manual',detected:true,suggested:false,elapsed:1,query:id,status:'partial',syntaxLink:binding},env));
    assert.equal(syntaxLink(dir,id,binding),true);
    assert.equal(syntaxLink(dir,id,binding,'codex',proof),true);
    assert.equal(syntaxLink(dir,id,binding,'codex',proof),false);
    assert.ok(recordMetric(dir,'syntaxRecipe',{proof,mode:'single'},env));
    assert.ok(recordMetric(dir,'advice',{channel:'manual',detected:true,suggested:false,elapsed:1,query:'e'.repeat(32),status:'partial',syntaxLink:binding,syntaxProof:proof},env));
  }
  assert.deepEqual(allMetrics(root).syntaxFiles,{reused:6,compiled:3,crossAgent:3});
});
