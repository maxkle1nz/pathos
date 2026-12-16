import {test} from "node:test";
import assert from "node:assert/strict";
import {lightBatchRow,expandBatchRow} from "../bin/n1nd-light-batch.mjs";

const id=c=>c.repeat(32);
const ans=(q,extra={})=>JSON.stringify({queryId:q,kind:"sha256",value:"x".repeat(80),...extra});

test("primeira ocorrencia intacta, duplicada vira referencia",()=>{
  const seen=new Map();
  const a={index:0,answer:ans(id("a")),batchId:"b"};
  const b={index:1,answer:ans(id("b")),batchId:"b"};
  assert.equal(lightBatchRow(a,seen),a);
  const r=lightBatchRow(b,seen);
  assert.deepEqual(JSON.parse(r.answer),{sameAs:0,queryId:id("b")});
  assert.equal(r.batchId,"b");
  assert.equal(b.answer,ans(id("b")));
});

test("preserva erro, texto, conteudo diferente, id invalido e respostas pequenas",()=>{
  const seen=new Map();
  const e={index:0,error:"falha"};
  const t={index:1,answer:"direct: ok"};
  assert.equal(lightBatchRow(e,seen),e);
  assert.equal(lightBatchRow(t,seen),t);
  const a={index:2,answer:ans(id("a"))};
  const d={index:3,answer:ans(id("b"),{extra:1})};
  const bad={index:4,answer:ans("zz")};
  for(const r of [a,d,bad])assert.equal(lightBatchRow(r,seen),r);
  const s2=new Map();
  const p={index:0,answer:JSON.stringify({queryId:id("a")})};
  const q={index:1,answer:JSON.stringify({queryId:id("b")})};
  lightBatchRow(p,s2);
  assert.equal(lightBatchRow(q,s2),q);
});

test("ida e volta restaura objeto com queryId atual",()=>{
  const seen=new Map(),prior=[];
  const rows=[{index:0,answer:ans(id("a"))},{index:1,error:"x"},{index:2,answer:ans(id("c"))}];
  const out=rows.map(r=>lightBatchRow(r,seen));
  assert.notEqual(out[2].answer,rows[2].answer);
  for(const r of out)prior.push(expandBatchRow(r,prior));
  assert.deepEqual(JSON.parse(prior[2].answer),JSON.parse(rows[2].answer));
  assert.equal(prior[0].answer,rows[0].answer);
});

test("expand falha fechada",()=>{
  const base=[{index:0,answer:ans(id("a"))}];
  const ref=(s,q,i=1)=>({index:i,answer:JSON.stringify({sameAs:s,queryId:q})});
  assert.throws(()=>expandBatchRow(ref(0,"zz"),base));
  assert.throws(()=>expandBatchRow(ref(5,id("b")),base));
  assert.throws(()=>expandBatchRow(ref(-1,id("b")),base));
  assert.throws(()=>expandBatchRow(ref(1,id("b"),1),base));
  assert.throws(()=>expandBatchRow(ref(0,id("b")),[]));
  assert.throws(()=>expandBatchRow(ref(0,id("b")),null));
  const chain=[{index:0,answer:ans(id("a"))},ref(0,id("b"))];
  assert.throws(()=>expandBatchRow(ref(1,id("c"),2),chain));
  assert.throws(()=>expandBatchRow(ref(0,id("b")),[{index:0,error:"x"}]));
  const orig={index:0,answer:JSON.stringify({sameAs:0,queryId:id("a")})};
  assert.throws(()=>lightBatchRow(orig,new Map()));
});

test("linhas sem referencia passam intactas no expand",()=>{
  const r={index:3,answer:"texto"},e={index:4,error:"x"},j={index:5,answer:ans(id("a"))};
  for(const x of [r,e,j])assert.equal(expandBatchRow(x,[]),x);
});

import {mkdtempSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {runN1nd} from '../bin/n1nd.mjs';

test('light stays opt-in and references only the first complete row of the current batch',async t=>{
  const cwd=mkdtempSync(join(tmpdir(),'n1nd-light-'));
  writeFileSync(join(cwd,'a.txt'),'a\nb\n');
  const env={PATHOS_MEMORY_HOME:join(cwd,'state'),PATHOS_N1ND_REPORTS:'0'};
  const spy=t.mock.method(console,'log',()=>{});
  const q='Conte as linhas de a.txt';
  const run=async(...opts)=>{
    const start=spy.mock.calls.length;
    assert.equal(await runN1nd(['advise','--brief','--batch',...opts,q,'Calcule o SHA256 de a.txt',q,q],cwd,env),0);
    return spy.mock.calls.slice(start).map(c=>JSON.parse(c.arguments[0]));
  };
  const old=await run();
  assert.ok(old.every(r=>JSON.parse(r.answer).receipt));
  const rows=await run('--light');
  assert.notEqual(old[0].batchId,rows[0].batchId);
  assert.deepEqual(rows.map(r=>JSON.parse(r.answer).sameAs),[undefined,undefined,0,0]);
  const prior=[];
  for(const row of rows)prior.push(expandBatchRow(row,prior));
  assert.equal(new Set(prior.map(r=>JSON.parse(r.answer).queryId)).size,4);
  const payload=r=>{const {queryId,...rest}=JSON.parse(r.answer);return rest};
  assert.deepEqual(prior.map(payload),old.map(payload));
  assert.ok(Buffer.byteLength(JSON.stringify(rows))<Buffer.byteLength(JSON.stringify(old)));
});
