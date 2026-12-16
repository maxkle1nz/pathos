import test from "node:test";
import assert from "node:assert/strict";
import {createHash,randomUUID} from "node:crypto";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {linkSync,mkdirSync,mkdtempSync,realpathSync,rmdirSync,unlinkSync,writeFileSync} from "node:fs";
import {readReceipt} from "../bin/specialist-receipt.mjs";

function example(t,client="claude") {
  const home=realpathSync.native(mkdtempSync(join(tmpdir(),"sp-receipt-")));
  const dir=join(home,"missions","archive"),workspace=join(home,"work");
  mkdirSync(dir,{recursive:true});
  mkdirSync(workspace);
  const model=client==="claude"?"claude-sonnet-5-5":"gpt-6.3-astra";
  const id="pool-"+client+"-example",sessionId=randomUUID(),registrationId=randomUUID();
  const expected={id,workspace,client,sessionId,registrationId,model,account:"b"};
  const account={name:"b",paid:false,home};
  const m={...expected,schema:"pathos-mission-v1",account,automaticPool:true,agent:{client,log:null},
    startedAtMs:1000,startedAt:new Date(1000).toISOString(),archivedAt:new Date(2000).toISOString(),
    exitCode:0,finalState:"DONE",poolRun:{account,accounts:["b"],client,sessionId},
    usageStatus:"measured",usage:{sessionId,model,models:[model],source:"stream-json",
      inputTokens:10,cacheReadTokens:6,cacheCreationTokens:client==="claude"?2:0,outputTokens:4,reasoningOutputTokens:0,
      totalTokens:client==="claude"?22:14,costStatus:client==="claude"?"reported":"complete",costUsd:0.17,coveredUsd:0.17}};
  const file=join(dir,id+".json");
  const save=record=>writeFileSync(file,JSON.stringify(record));
  save(m);
  t.after(()=>{
    unlinkSync(file);
    rmdirSync(dir);
    rmdirSync(join(home,"missions"));
    rmdirSync(workspace);
    rmdirSync(home);
  });
  return {expected,m,home,file,save,read:()=>readReceipt(home,expected)};
}

test("archive receipt binds registration and usage, including a failed attempt",t=>{
  const {expected:e,m,read,save}=example(t);
  assert.deepEqual(read(),{tokens:22,costUsd:0.17,sessionId:e.sessionId,registrationId:e.registrationId,
    sha256:createHash("sha256").update(JSON.stringify(m)).digest("hex"),finalState:"DONE"});
  save({...m,exitCode:1,finalState:"DEAD",usage:{...m.usage,costStatus:"partial",costUsd:null}});
  assert.equal(read().costUsd,null);
  assert.equal(read().finalState,"DEAD");
});

test("Codex cache hits included once for both counter formats",t=>{
  const {m,save,read}=example(t,"codex");
  assert.equal(read().tokens,14);
  save({...m,usage:{...m.usage,source:"telemetry",inputTokens:4}});
  assert.equal(read().tokens,14);
  save({...m,usage:{...m.usage,source:"telemetry"}});
  assert.equal(read(),null);
});

test("ambiguous, forced, untrusted or malformed evidence is not a receipt",t=>{
  const {expected,m,home,read,save}=example(t);
  for(const [k,v] of Object.entries(expected))assert.equal(readReceipt(home,{...expected,[k]:v+"-other"}),null,k);
  for(const id of ["../escape","con","aux.json","a/b","a:b"])assert.equal(readReceipt(home,{...expected,id}),null);
  for(const altered of [{automaticPool:false},{forcedWhileAlive:true},{exitCode:1},{usageStatus:"unavailable"},
    {sessionId:randomUUID()},{poolRun:{...m.poolRun,accounts:["b","a"]}},{account:{...m.account,paid:true}},
    {usage:{...m.usage,totalTokens:23}},{usage:{...m.usage,models:[m.model,"fallback"]}},
    {usage:{...m.usage,costUsd:null}},{usage:{...m.usage,sessionId:null}},{usage:{...m.usage,source:"n1nd-local"}}]) {
    save({...m,...altered});
    assert.equal(read(),null);
  }
});

test("live registration and aliased archive files block reconciliation",t=>{
  const {home,expected,file,read}=example(t);
  const active=join(home,"missions",expected.id+".json");
  writeFileSync(active,"{}");
  try { assert.equal(read(),null); } finally {unlinkSync(active);}
  const twin=join(home,"other.json");
  linkSync(file,twin);
  try { assert.equal(read(),null); } finally {unlinkSync(twin);}
  writeFileSync(file,"{");
  assert.equal(read(),null);
});

test("a second archive for the same mission blocks attribution",t=>{
  const {home,m,read}=example(t);
  const sibling=join(home,"missions","archive",m.id+"--"+randomUUID()+".json");
  writeFileSync(sibling,JSON.stringify(m));
  try {assert.equal(read(),null);} finally {unlinkSync(sibling);}
});
