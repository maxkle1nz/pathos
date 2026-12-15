import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,writeFileSync,mkdirSync,readFileSync,linkSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
const cli=fileURLToPath(new URL("../bin/pathos.mjs",import.meta.url));
test("shared offsets, edits, project isolation, no raw data",()=>{
 const home=mkdtempSync(join(tmpdir(),"shared-"));
 const root=join(home,"root"),outside=join(home,"outside"),mem=join(home,"mem");
 mkdirSync(root);mkdirSync(outside);
 function run(cwd,client,...args) {
  const r=spawnSync(process.execPath,[cli,...args],{cwd,windowsHide:true,encoding:"utf8",env:{...process.env,HOME:home,USERPROFILE:home,PATHOS_MEMORY_HOME:mem,PATHOS_N1ND_ORIGIN:"work",PATHOS_N1ND_CLIENT:client}});
  if(r.status) throw Error(r.stderr);
  return JSON.parse(r.stdout);
 }
 const read=(client,...args)=>run(outside,client,"n1nd",...args);
 const f=join(outside,"a.js");
 writeFileSync(f,"abc\r\nconst segredoXYZ=1;\n");
 assert.equal(read("codex","read","a.js","segredoXYZ").hit,false);
 const b=read("claude","advise",'Busque "segredoXYZ" em a.js').read;
 assert.ok(b.hit && b.crossClient);
 assert.deepEqual(b.matches,[[2,"const segredoXYZ=1;"]]);
 assert.ok(!readFileSync(join(mem,"n1nd-read-v2","work","n1nd-reads.sqlite")).includes("segredoXYZ"));
 writeFileSync(f,"abc\r\nconst segredoXYZ=2;\n");
 assert.equal(read("hermes","read","a.js","segredoXYZ").hit,false);
 assert.equal(read("codex","stats","--all").sharedReads.length,3);
 linkSync(f,join(outside,"link.js"));
 assert.throws(()=>read("codex","read","link.js","abc"));
 assert.throws(()=>read("codex","read","../outside/a.js","abc"));
 run(root,"codex","memory","init","demo-read");
 assert.equal(read("codex","advise","--project","demo-read","Check status").scope,"external-local-only");
 assert.throws(()=>read("codex","advise","--project","missing","Check status"));
});