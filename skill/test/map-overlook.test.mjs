import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, linkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { overlookIndex } from "../bin/map.mjs";
import { netAggregate } from "../bin/n1nd-net.mjs";

test("latest delivery and heading agree, no claims about playtest",()=>{
  const root=mkdtempSync(join(tmpdir(),"overlook-"));
  const read=()=>overlookIndex(root,"sample");
  assert.equal(read(),undefined);
  mkdirSync(join(root,"docs"));
  const put=(name,text="")=>writeFileSync(join(root,"docs",name),text);
  put("DELTA-OVERLOOK.md","~~~\n## bancada 99\n~~~\n## Projeto · rodada 147");
  assert.equal(read().status,"review");
  put("ENTREGA-V147.md","lab");
  assert.equal(read().status,"aligned");
  assert.equal(read().line,4);
  assert.equal(read().playtestVerified,false);
  put("ENTREGA-V148.md");
  assert.equal(read().status,"review");
  put("DELTA-OVERLOOK.md","## rodada 148\n## rodada 148");
  assert.deepEqual(read().duplicateRounds,[148]);
  assert.equal(read().status,"review");
  linkSync(join(root,"docs/DELTA-OVERLOOK.md"),join(root,"alias"));
  assert.equal(read().reason,"unsafe-or-unreadable");
});

test("no measured pairs leaves savings unknown",()=>{
  const a=netAggregate({projects:[]});
  assert.equal(a.pool.measurement.pairing,"no-paired-experiment");
  assert.equal(a.tokens.net,null);
  assert.equal(a.pool.measurement.manualWindowsAdditive,false);
});
