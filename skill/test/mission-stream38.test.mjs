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
