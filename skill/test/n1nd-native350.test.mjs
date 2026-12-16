import { createHash } from "node:crypto";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir, EOL } from "node:os";
import { join } from "node:path";
function fixture(client){
  const cwd=mkdtempSync(join(tmpdir(),"n1nd-parity-"));
  const env={...process.env,PATHOS_N1ND_CLIENT:client,PATHOS_MEMORY_HOME:join(cwd,"memory")};
  writeFileSync(join(cwd,"app.py"),"def calcular():\n    return 7\n");
  return {cwd,env};
}
test("Codex Bash plain text requires native shape and independently verified bytes",()=>{
  const client="codex";
  const {cwd,env}=fixture(client);
  Object.assign(env,{HOME:cwd,USERPROFILE:cwd,PATHOS_N1ND_ORIGIN:"lab"});
  function run(module,args,event){
    const file=fileURLToPath(new URL("../bin/"+module+".mjs",import.meta.url));
    const r=spawnSync(process.execPath,[file,...args],{env,cwd,windowsHide:true,encoding:"utf8",input:JSON.stringify(event)});
    assert.equal(r.status,0,r.stderr);
    return r.stdout;
  }
  const cli=(...args)=>run("pathos",["n1nd","--client",client,...args]);
  const content="def calcular():\n    return 7\n";
  const read="Get-Content -Raw app.py";
  const send=(command,output,id,extra={},target=client)=>run("n1nd-post",[target],{
    cwd,session_id:"one",turn_id:"turn",tool_use_id:id,hook_event_name:"PostToolUse",
    tool_name:"Bash",tool_input:{command},tool_response:output,...extra});
  const pending=id=>send('pathos n1nd --client codex advise "Review progress"',cli("advise","Review progress"),id);
  const counts=()=>JSON.parse(cli("stats")).afterDirect;
  pending("one");
  for(const extra of [{turn_id:""},{tool_use_id:null},{tool_name:"exec_command"},{error:true},
    {interrupted:true},{exit_code:1},{tool_input:{cmd:read}},{tool_input:{command:read,workdir:"other"}}])
    send(read,content,"invalid",extra);
  send(read,content.trim(),"short");
  send(read,content,"wrong-client",{},"claude");
  assert.equal(counts().read,0);
  send(read,content+EOL,"valid");
  assert.equal(counts().read,1);
  pending("two");
  const hash="(Get-FileHash app.py).Hash";
  send(hash,"0".repeat(64),"wrong");
  assert.equal(counts().sha256,0);
  send(hash,createHash("sha256").update(content).digest("hex")+EOL,"verified");
  assert.equal(counts().sha256,1);
});
