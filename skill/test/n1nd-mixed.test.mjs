import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {policyHint,mixedReads} from "../bin/n1nd.mjs";
import {netReport} from "../bin/n1nd-net.mjs";
const cwd=mkdtempSync(join(tmpdir(),"mixed-"));
const env={PATHOS_MEMORY_HOME:cwd,PATHOS_N1ND_CLIENT:"codex"};
writeFileSync(join(cwd,"a.cfg"),"private\nvolume\n");
writeFileSync(join(cwd,"b.cfg"),"other");
const q='localize "volume" em a.cfg', h="compare SHA256 a.cfg e b.cfg";
const check=s=>mixedReads(cwd,env,s,"mixedPrompt");
test("compound reads are deduplicated and partial",()=>{
 const hint=policyHint(cwd,env,[q,q,h,"explique"].join("; "));
 for(const part of ['"lines":[2]','"steps":[1,2]','"equal":false','"partial":true'])assert.ok(hint.includes(part),hint);
 assert.doesNotMatch(hint,/private|volume/);
 assert.equal(netReport(cwd).projects[0].operations.reduce((n,r)=>n+r.n,0),2);
});
test("stop before dependencies, unknown or invalid steps",()=>{
 for(const s of ["edite a.cfg; "+q,"não "+q+"; explique",q+"; se puder",q.replace("a.cfg","missing.cfg")+"; "+h])assert.equal(check(s),undefined);
 assert.equal(check(q+"; edite a.cfg; "+h).checked.length,1);
 assert.equal(mixedReads(cwd,{...env,PATHOS_N1ND_AUTO:"0"},q+"; explique","mixedPrompt"),undefined);
});
test("numbered, natural language and bounded requests",()=>{
 assert.equal(check("1. "+q+"\n2. "+h+"\n3. explique").checked.length,2);
 assert.equal(check(q+" e explique o resultado").checked.length,1);
 assert.equal(check([1,2,3,4].map(i=>q.replace("volume","x"+i)).join("; ")).checked.length,3);
});
