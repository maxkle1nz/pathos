import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {policyFor} from "../bin/n1nd.mjs";
import {netReport,recordStop} from "../bin/n1nd-net.mjs";
test("stop counts consecutive same-project deltas once",()=>{
 const root=mkdtempSync(join(tmpdir(),"stops-"));
 const stop=(n,p="a")=>recordStop(root,p.repeat(64),{metric:{session:"s",client:"codex",source:"native-codex",totalTokens:n}});
 stop(20);stop(30);stop(30);stop(50,"b");stop(60);
 assert.deepEqual({...netReport(root).projects[0].sessionDeltas[0]},{client:"codex",turns:1,tokens:10});
});
const request="Copy lines 7-11 from file A";
function setup(){
 const cwd=mkdtempSync(join(tmpdir(),"net-"));
 const env={PATHOS_MEMORY_HOME:cwd,PATHOS_N1ND_CLIENT:"codex"};
 let seq=0;
 function record(pair,method,t,c,other={}){
   const id="job"+seq++;
   const interval=(role,n)=>{
     const sample=v=>({metric:{client:"codex",session:id+role,source:"native-codex",currentModel:"x",inputTokens:v,totalTokens:v,cacheReadTokens:0,cacheCreationTokens:0,outputTokens:0}});
     return {role,before:sample(0),after:sample(n)};
   };
   return policyFor(cwd,env,null,{request,id,pair,method,coordinationComplete:true,verified:true,output:"ok",usage:[interval("task",t),interval("coordination",c)],...other});
 }
 return {record,get:()=>netReport(cwd).projects[0].agents[0],pick:client=>policyFor(cwd,{...env,PATHOS_N1ND_CLIENT:client},request).choice};
}
test("coordination reverses savings for one client only",()=>{
 const {record,get,pick}=setup();
 for(const p of ["a","b","c"]){
   record(p,"direct",100,10);
   record(p,"plan",60,70);
 }
 assert.equal(get().netTokens,-60);
 assert.equal(get().netUsd,null);
 assert.equal(pick("codex"),"direct");
 assert.equal(pick("claude"),"plan");
});
test("failed retries charged, unmatched results withheld",()=>{
 const {record,get}=setup();
 assert.throws(()=>record("x","plan",1,2,{coordinationComplete:false}));
 record("a","direct",100,10);
 record("a","plan",60,10,{verified:false});
 record("a","plan",50,5);
 assert.equal(get().netTokens,-15);
 record("b","direct",90,1);
 record("b","plan",1,1,{output:"different"});
 assert.equal(get().unpaired,2);
 assert.equal(get().matched,1);
});
test("charges include coordination once",()=>{
 const {record,get}=setup();
 record("x","direct",100,5,{costNanoUsd:1000000,coordinationCostNanoUsd:100});
 assert.equal(get().netTokens,null);
 record("x","plan",110,5,{costNanoUsd:500000,coordinationCostNanoUsd:100});
 assert.equal(get().netUsd,0.0005);
});