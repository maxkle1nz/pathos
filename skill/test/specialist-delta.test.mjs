import test from "node:test";
import assert from "node:assert/strict";
import {claudePoint, verifyInterval} from "../bin/specialist-delta.mjs";

const model = "claude-sonnet-5-5", sessionId = "12345678-1234-4234-8234-123456789abc";
const row = {inputTokens:10, outputTokens:6, cacheReadInputTokens:30, cacheCreationInputTokens:4, costUSD:0.12};
const result = {type:"result", session_id:sessionId, total_cost_usd:0.12, modelUsage:{[model]:row}, usage:{input_tokens:1}};
const start = {sessionId, model, inputTokens:10, outputTokens:6, cacheReadInputTokens:30, cacheCreationInputTokens:4, costUsd:0.12};
const end = {...start, inputTokens:14, outputTokens:10, cacheReadInputTokens:90, cacheCreationInputTokens:6, costUsd:0.2};
const receipt = {sessionId, tokens:70, costUsd:0.08};

test("Claude point preserves cumulative caches and ignores per-call fields",()=>{
  assert.deepEqual(claudePoint(result, model), start);
  assert.equal(verifyInterval(null, start, {sessionId, tokens:50, costUsd:0.12}), true);
  assert.equal(verifyInterval(undefined, start, {sessionId, tokens:50, costUsd:0.12}), false);
});

test("invalid session, ambiguous model, inconsistent or unsafe usage cannot seed a session",()=>{
  for (const changes of [{type:"assistant"}, {session_id:"invalid"}, {total_cost_usd:null}, {total_cost_usd:0.13},
    {modelUsage:{other:row}}, {modelUsage:{other:row,[model]:row}}, {modelUsage:null}])
    assert.throws(()=>claudePoint({...result,...changes}, model));
  for (const changes of [{costUSD:NaN}, {inputTokens:-1}, {cacheReadInputTokens:1.5}, {outputTokens:"6"},
    {cacheCreationInputTokens:undefined}, {inputTokens:Number.MAX_SAFE_INTEGER}])
    assert.throws(()=>claudePoint({...result, modelUsage:{[model]:{...row,...changes}}}, model));
});

test("only the measured increment is billable, with one microdollar rounding tolerance",()=>{
  assert.equal(verifyInterval(start,end,receipt),true);
  assert.equal(verifyInterval(start,end,{...receipt,costUsd:0.079999}),true);
  for (const change of [{costUsd:0.0800011},{tokens:120},{tokens:"70"},{costUsd:null},{sessionId:"wrong"}])
    assert.equal(verifyInterval(start,end,{...receipt,...change}),false);
  assert.equal(verifyInterval(start,end,null),false);
  assert.equal(verifyInterval(end,end,{...receipt,tokens:0,costUsd:0}),false);
});

test("reject session or model drift, price reset and counter rollback even when total matches",()=>{
  for (const change of [{model:"other"},{sessionId:sessionId.replace("1","2")},{costUsd:0.21},
    {inputTokens:15,outputTokens:1},{cacheCreationInputTokens:7,cacheReadInputTokens:27}])
    assert.equal(verifyInterval({...start,...change},end,receipt),false);
});
