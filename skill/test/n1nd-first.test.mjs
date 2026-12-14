import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {policyHint,beforeAgent} from "../bin/n1nd.mjs";
import {copyRequest,executeCopy} from "../bin/n1nd-auto.mjs";
import {netReport} from "../bin/n1nd-net.mjs";
import {metricClient} from "../bin/n1nd-metrics.mjs";

test("bounded preflight on all clients, no raw source in hook or aggregate",()=>{
 const cwd=mkdtempSync(join(tmpdir(),"first-"));
 writeFileSync(join(cwd,"a.cfg"),"hidden\nfoo private\n");
 writeFileSync(join(cwd,"b.cfg"),"bar");
 for(const client of ["codex","claude","hermes"]){
  const env={PATHOS_MEMORY_HOME:cwd,PATHOS_N1ND_CLIENT:client};
  const q='localize "foo" em a.cfg';
  const hint=policyHint(cwd,env,q);
  assert.match(hint,/"lines":\[2\]/);
  assert.doesNotMatch(hint,/private|foo/);
  assert.match(policyHint(cwd,env,"Compare sha256 a.cfg and b.cfg"),/"equal":false/);
  assert.match(policyHint(cwd,env,'find "none" in a.cfg'),/"lines":\[\]/);
  for(const s of [q+" e escreva",q.replace("a.cfg","../a.cfg"),q.replace("a.cfg","missing.cfg")])
    assert.equal(beforeAgent(cwd,env,s),undefined);
  assert.equal(beforeAgent(cwd,{...env,PATHOS_N1ND_AUTO:"0"},q),undefined);
 }
 const net=netReport(cwd).projects[0];
 assert.equal(net.operations.reduce((n,r)=>n+r.n,0),12);
 assert.ok(net.activity.every(x=>!x.suggestions&&!x.receipts));
 assert.doesNotMatch(JSON.stringify(net),/foo|private/);
 assert.equal(metricClient({CODEX_VERSION:"1",CODEX_WINDOWS_REGISTERED_CORE:"1"}),"codex");
});
test("pool location only for explicit scoped searches",()=>{
 const cwd=mkdtempSync(join(tmpdir(),"locate-"));
 writeFileSync(join(cwd,"x.py"),"foo");
 const q='find "foo" in x.py';
 for(const [tool,flags] of [["codex",["exec","-m","x","-s","read-only"]],["claude",["-p","--model","x","--permission-mode","plan"]]]){
   const job=copyRequest(tool,[...flags,q],cwd);
   assert.deepEqual(executeCopy(tool,job,{PATHOS_N1ND_METRICS:"0"}).lines,[1]);
   assert.equal(copyRequest(tool,[...flags,q+" then edit"],cwd),undefined);
   assert.equal(copyRequest(tool,[...flags,"--json",q],cwd),undefined);
 }
});