import {test} from "node:test";
import assert from "node:assert/strict";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {mkdtempSync,writeFileSync} from "node:fs";
import {runN1nd} from "../bin/n1nd.mjs";

function fixture(t){
  const cwd=mkdtempSync(join(tmpdir(),"briefread-"));
  const env={...process.env,PATHOS_MEMORY_HOME:join(cwd,"mem"),PATHOS_N1ND_CLIENT:"codex"};
  for(const name of ["a.txt","b.txt"])writeFileSync(join(cwd,name),"hello\n");
  const log=[];
  t.mock.method(console,"log",v=>log.push(v));
  return async(args,extra={})=>{
    log.length=0;
    assert.equal(await runN1nd(args,cwd,{...env,...extra}),0);
    return [...log];
  };
}
test("single brief reads match verified batch answers and honor opt-out",async t=>{
  const run=fixture(t);
  const reads=["Conte as linhas de a.txt","Calcule o SHA-256 de a.txt","Compare byte a byte a.txt e b.txt"];
  const batch=await run(["advise","--brief","--batch",...reads]);
  for(const [i,q] of reads.entries()){
    const args=["advise","--brief",q];
    const hit=JSON.parse((await run(args))[0]);
    assert.ok(hit.receipt.answerSha256);
    assert.deepEqual(hit.answer,JSON.parse(JSON.parse(batch[i]).answer).answer);
    assert.doesNotMatch((await run(args,{PATHOS_N1ND_AUTO:"0"}))[0],/answerSha256/);
  }
});
test("direct brief and manual requests use distinct channels",async t=>{
  const run=fixture(t);
  await run(["advise","--brief","Review progress"]);
  await run(["advise","Review progress"]);
  const usage=JSON.parse((await run(["stats"]))[0]).usageByClient;
  assert.deepEqual(usage.map(r=>[r.channel,r.calls]).sort(),[["brief",1],["manual",1]]);
});
