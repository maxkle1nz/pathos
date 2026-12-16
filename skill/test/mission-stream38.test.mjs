import test from "node:test";
import assert from "node:assert/strict";
import {createMissionStream} from "../bin/mission-measurement.mjs";
test("resumed Claude stream distinguishes cumulative cost from incremental usage",()=>{
  const {out,line}=createMissionStream();
  const send=(sid,delta,total,usd)=>line(JSON.stringify({type:"result",session_id:sid,total_cost_usd:usd,
    usage:{input_tokens:delta,output_tokens:delta,cache_read_input_tokens:delta,cache_creation_input_tokens:delta},
    modelUsage:{sonnet:{inputTokens:total,outputTokens:total,cacheReadInputTokens:total,cacheCreationInputTokens:total}}}));
  send("A",10,10,50);send("A",3,13,55);
  assert.equal(out.costUsd,55);
  assert.equal(out.usage.inputTokens,13);
  send("B",4,4,6);send("A",3,3,5);
  assert.equal(out.costUsd,66);
  send("C",1,200,100);
  assert.equal(out.pricedResults,4);
  assert.equal(out.results,5);
  assert.equal(out.costUsd,66);
});

import {mkdtempSync,writeFileSync,mkdirSync,unlinkSync,rmdirSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
const id="abcdef12-1234-1234-1234-abcdef123456";
const boundary=JSON.stringify({type:"system",subtype:"compact_boundary",session_id:id,
  compact_metadata:{pre_tokens:50000,post_tokens:20000}});
const usage=n=>({inputTokens:n,outputTokens:n,cacheReadInputTokens:n,cacheCreationInputTokens:n,costUSD:n});
const result=(n,delta,models={sonnet:usage(n)})=>JSON.stringify({type:"result",session_id:id,total_cost_usd:n,
  usage:{input_tokens:delta,output_tokens:delta,cache_read_input_tokens:delta,cache_creation_input_tokens:delta},
  modelUsage:models});

test("compact boundary counts only hidden tokens and consumes the marker once",()=>{
  const {line,out}=createMissionStream();
  line(result(2,2)); line(boundary);
  assert.equal(line(result(7,3,{sonnet:usage(6),other:usage(1)})),8);
  assert.equal(out.costUsd,7);
  assert.equal(out.usage.cacheCreationTokens,7);
  assert.equal(Object.values(out.usage).reduce((a,n)=>a+n),28);
  line(result(10,1)); assert.equal(out.pricedResults,2);
  assert.equal(out.compactionTokens,8);
});

test("no inferred charge on a missing baseline, invalid marker, session or model drift",()=>{
  for (const events of [[boundary],[result(2,2),boundary,boundary],
    [result(2,2),boundary.replace("50000","0")],[result(2,2),boundary.replace(id,"other")],
    [result(2,2,{sonnet:usage(1)}),boundary],[result(2,2,{other:usage(2)}),boundary]]) {
    const {line,out}=createMissionStream();
    for(const raw of events)line(raw);
    const prior=out.pricedResults;
    line(result(7,3)); assert.equal(out.pricedResults,prior);
    assert.equal(out.compactionTokens,undefined);
  }
});

test("explicit resume seeds from only the final matching cost-state in this workspace",()=>{
  const home=mkdtempSync(join(tmpdir(),"mission62-"));
  const dir=join(home,"projects",home.replace(/[^a-z0-9]/gi,"-"));
  mkdirSync(dir,{recursive:true});
  const path=join(dir,id+".jsonl");
  const state={type:"cost-state",sessionId:id,totalCostUSD:2,modelUsage:{sonnet:usage(2)},hasUnknownModelCost:false};
  try {
    for(const [change,expected] of [[{},5],[{sessionId:"other"},null],[{hasUnknownModelCost:true},null],[{type:"assistant"},null]]) {
      writeFileSync(path,JSON.stringify({...state,...change})+"\n");
      const {seedResume,line,out}=createMissionStream();
      seedResume(home,home,["--resume",id]); line(boundary);
      assert.equal(line(result(7,3)),expected?8:null);
      assert.equal(out.costUsd,expected);
    }
  } finally {unlinkSync(path); rmdirSync(dir); rmdirSync(join(home,"projects")); rmdirSync(home);}
});
