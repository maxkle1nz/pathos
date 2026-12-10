import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectQuotaErrorInLog } from "../bin/mission.mjs";
import { extract, validateProposals } from "../bin/memory-extract.mjs";
import { listModels } from "../bin/usage-models.mjs";

function fixture(t) { const d = mkdtempSync(join(tmpdir(), "clipack-")); t.after(() => rmSync(d,{recursive:true,force:true})); return d; }

test("fnd-14 quoted error is not a structured quota event", t => {
  const d=fixture(t), f=join(d,"log"); writeFileSync(f,"README example: you hit your usage limit, quota exceeded\n"); const old=new Date(Date.now()-300000); utimesSync(f,old,old);
  assert.equal(detectQuotaErrorInLog(f),null);
  writeFileSync(f,JSON.stringify({type:"error",error:{code:"quota_exceeded"}})); utimesSync(f,old,old);
  assert.match(detectQuotaErrorInLog(f),/quota_exceeded/);
});

test("fnd-15 empty completions explain failure and invalid quote drops only its item", async t => {
  const d=fixture(t), f=join(d,"excerpt"), response=join(d,"response"); writeFileSync(f,"A real observation was recorded.");
  writeFileSync(response,JSON.stringify({choices:[{finish_reason:"length",message:{content:""}}]}));
  await assert.rejects(extract({file:f,response}),/empty content.*length/);
  const r=validateProposals("A real observation was recorded.",{proposals:[{kind:"test",title:"Valid",quote:"A real observation was recorded."},{kind:"test",title:"Invalid",quote:"A fictional observation."}]});
  assert.equal(r.proposals.length,1); assert.equal(r.discarded,1);
});

test("fnd-17 both Terra models appear for code with catalog prices", () => {
  const rows=listModels({client:"codex",task:"code"}).models;
  for (const id of ["gpt-6.1-terra","gpt-5.6-terra"]) { const row=rows.find(x=>x.model===id); assert.equal(row?.line,"terra"); assert.ok(row.inputUsd>0 && row.outputUsd>0); }
});

