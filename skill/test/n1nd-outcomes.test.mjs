import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {netReport,netAggregate,markOrigin} from "../bin/n1nd-net.mjs";

const A="a".repeat(64),B="b".repeat(64),C="c".repeat(64),D="d".repeat(64);
function results(root,rows){
  const db=new DatabaseSync(join(root,"n1nd-results.sqlite"));
  try{
    db.exec(`CREATE TABLE runs(id TEXT PRIMARY KEY,project TEXT,client TEXT,parent TEXT,started INTEGER,ended INTEGER,
      state TEXT,attempts INTEGER,tokens INTEGER,missing INTEGER,receipt TEXT,coord INTEGER,coverage TEXT)`);
    const ins=db.prepare("INSERT INTO runs VALUES(?,?,?,NULL,1,2,?,?,?,?,NULL,NULL,'unknown')");
    rows.forEach(([project,client,state,attempts,tokens,missing],i)=>ins.run("r"+i,project,client,state,attempts,tokens,missing));
  }finally{db.close();}
}
const agg=root=>netAggregate(netReport(root));

test("byOutcome groups by client, origin and state; failure before any attempt is not a retry",()=>{
  const root=mkdtempSync(join(tmpdir(),"n1out-"));
  markOrigin(root,A,"work");markOrigin(root,C,"lab");markOrigin(root,D,"proof");
  results(root,[
    [A,"codex","exit-ok",1,10,0],
    [A,"codex","failed",3,30,1],
    [A,"codex","failed",0,0,0],
    [A,"codex","receipt",2,5,0],
    [A,"claude","weird",null,null,null],
    [A,"mystery","running",0,0,0],
    [B,"codex","exit-ok",1,7,0],
    [C,"codex","failed",9,99,9],
    [D,"claude","exit-ok",4,44,0],
  ]);
  const r=agg(root).pool.results;
  const row=(client,origin,state,runs,attempts,missing,streamTokens,withoutAttempt,retries)=>
    ({client,origin,state,runs,attempts,missing,streamTokens,withoutAttempt,retries});
  assert.deepEqual(r.byOutcome,[
    row("claude","work","unknown",1,0,0,0,0,0),
    row("codex","unmarked","exit-ok",1,1,0,7,0,0),
    row("codex","work","exit-ok",1,1,0,10,0,0),
    row("codex","work","failed",2,3,1,30,1,2),
    row("codex","work","receipt",1,2,0,5,0,1),
    row("unknown","work","running",1,0,0,0,1,0),
  ]);
  // Compatibility: existing totals are untouched and lab/proof stay out of every table.
  assert.equal(r.runs,7);
  const text=JSON.stringify(r);
  assert.ok(!text.includes(A)&&!text.includes(B)&&!text.includes(C)&&!text.includes(D));
  assert.ok(r.byOutcome.every(x=>x.origin==="work"||x.origin==="unmarked"));
});

test("no results database gives an empty byOutcome and keeps other fields",()=>{
  const root=mkdtempSync(join(tmpdir(),"n1out-"));
  const a=agg(root);
  assert.deepEqual(a.pool.results.byOutcome,[]);
  assert.equal(a.pool.results.runs,0);
  assert.deepEqual(a.pool.results.byCoverage,{});
});

test("retries are summed per run, not derived from totals",()=>{
  const root=mkdtempSync(join(tmpdir(),"n1out-"));
  markOrigin(root,A,"work");
  // Totals say 4 attempts over 3 runs; per run only the 3-attempt run retried (2), not max(4-1,0)=3.
  results(root,[[A,"claude","failed",0,0,0],[A,"claude","failed",1,1,0],[A,"claude","failed",3,9,2]]);
  const [x,...rest]=agg(root).pool.results.byOutcome;
  assert.equal(rest.length,0);
  assert.equal(x.runs,3);assert.equal(x.attempts,4);assert.equal(x.withoutAttempt,1);assert.equal(x.retries,2);
  assert.equal(x.missing,2);assert.equal(x.streamTokens,10);
});

test("an excluded root leaves byOutcome",()=>{
  const root=mkdtempSync(join(tmpdir(),"n1out-"));
  markOrigin(root,A,"work");
  results(root,[[A,"codex","exit-ok",1,1,0]]);
  assert.equal(agg(root).pool.results.byOutcome.length,1);
  const report=netReport(root,undefined,new Set([A]));
  assert.deepEqual(netAggregate(report).pool.results.byOutcome,[]);
});
