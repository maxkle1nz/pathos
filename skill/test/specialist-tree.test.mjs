import test from "node:test";
import assert from "node:assert/strict";
import {summarizeTree} from "../bin/specialist-tree.mjs";

function row(id, fields={}) {
  return Object.freeze({project:"demo",root:"r",id,parent:id==="r"?null:"r",
    kind:"worker",state:"done",reserved:300,tokens:75,costUsd:0.125,
    attemptId:"a-"+id,sessionId:"s-"+id,...fields});
}
const root = row("r",{kind:"coordination"});

test("unordered tree includes coordination, rework and review exactly once",()=>{
  const input=Object.freeze([row("a",{parent:"b"}),row("b"),root,row("c",{kind:"review"})]);
  const t=summarizeTree(input);
  assert.equal(t.complete,true);
  assert.equal(t.tokens,300);
  assert.equal(t.costUsd,0.5);
  assert.equal(t.byKind.coordination.knownTokens,75);
  assert.equal(t.byKind.worker.costUsd,0.25);
  assert.equal(t.byKind.review.nodes,1);
  assert.equal(t.reserved,0);
});

test("outstanding reservations are not spending and cancellation releases them",()=>{
  for (const state of ["reserved","sending","unknown"]) {
    const t=summarizeTree([root,row("x",{state,tokens:0,costUsd:0,sessionId:null}),
      row("y",{state:"cancelled",tokens:null,costUsd:null,sessionId:null})]);
    assert.equal(t.complete,false);
    assert.equal(t.tokens,null);
    assert.equal(t.costUsd,null);
    assert.equal(t.reserved,300);
    assert.equal(t.knownTokens,75);
    assert.equal(t.knownUsd,0.125);
    assert.equal(t.byKind.coordination.complete,true);
    assert.equal(t.byKind.worker.missingTokens,1);
  }
});

test("missing price and missing native usage are independent",()=>{
  const a=summarizeTree([root,row("x",{state:"observed",tokens:0,costUsd:null})]);
  assert.equal(a.tokens,75);
  assert.equal(a.costUsd,null);
  assert.equal(a.reserved,0);
  const b=summarizeTree([root,row("x",{tokens:null,costUsd:0})]);
  assert.equal(b.tokens,null);
  assert.equal(b.reserved,300);
  assert.equal(b.costUsd,0.125);
});

test("reject ambiguous histories, bad counters and disconnected graphs",()=>{
  assert.throws(()=>summarizeTree([]),/root/);
  assert.throws(()=>summarizeTree([row("x")]),/root/);
  assert.throws(()=>summarizeTree([root,root]),/node id/);
  assert.throws(()=>summarizeTree([root,row("x",{parent:"y"}),row("y",{parent:"x"})]),/cycle/);
  for (const fields of [{parent:null},{parent:"none"},{root:"x"},{project:"elsewhere"},
    {attemptId:root.attemptId},{sessionId:root.sessionId},{tokens:-1},{tokens:0.5},
    {tokens:Number.MAX_SAFE_INTEGER},{reserved:-1},{costUsd:Infinity},{state:"cancelled"},
    {costUsd:"2"},{state:"invalid"}]) {
    assert.throws(()=>summarizeTree([root,row("x",fields)]),/Invalid specialist tree/);
  }
});
