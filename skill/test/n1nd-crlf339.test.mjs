import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
function fixture(client){
  const cwd=mkdtempSync(join(tmpdir(),"n1nd-parity-"));
  const env={...process.env,PATHOS_N1ND_CLIENT:client,PATHOS_MEMORY_HOME:join(cwd,"memory")};
  writeFileSync(join(cwd,"app.py"),"def calcular():\n    return 7\n");
  return {cwd,env};
}
for(const client of ["codex","claude"])test(client+" native Read on CRLF files",()=>{
  const {cwd,env}=fixture(client);
  Object.assign(env,{HOME:cwd,USERPROFILE:cwd,PATHOS_N1ND_ORIGIN:"lab"});
  function run(module,args,event){
    const file=fileURLToPath(new URL("../bin/"+module+".mjs",import.meta.url));
    const r=spawnSync(process.execPath,[file,...args],{env,cwd,windowsHide:true,encoding:"utf8",input:JSON.stringify(event)});
    assert.equal(r.status,0,r.stderr);
    return r.stdout;
  }
  const cli=(...args)=>run("pathos",["n1nd","--client",client,...args]);
  const command='pathos n1nd --client '+client+' advise --brief --batch "Review progress" "Outline next work"';
  const batch=cli("advise","--brief","--batch","Review progress","Outline next work");
  const send=(command,stdout,id,overrides={},workdir=cwd)=>run("n1nd-post",[client],{
    cwd,session_id:"one",tool_use_id:id,hook_event_name:"PostToolUse",tool_name:client==="codex"?"exec_command":"Bash",
    tool_input:{command,workdir},tool_response:{...(client==="claude"?{stdout,stderr:"",interrupted:false}:{exit_code:0,output:stdout}),...overrides}});

  const content="def calcular():\n    return 7\n";
  const path=join(cwd,"app.py");
  const disk=content.replaceAll("\n","\r\n");
  writeFileSync(path,disk);
  const read=(text,id,extra={})=>run("n1nd-post",[client],{
    cwd,session_id:"one",tool_use_id:id,hook_event_name:"PostToolUse",tool_name:"Read",
    tool_input:{file_path:path,...extra},tool_response:{file:{content:text}}});
  const count=()=>JSON.parse(cli("stats")).afterDirect.read;
  send(command,batch,"pending");
  read(content,"offset",{offset:1});
  read(content,"limit",{limit:2});
  read(content.trimEnd(),"partial");
  read(content.replace("7","8"),"wrong");
  read(content.replace("\n","\r\n"),"mixed");
  send("Get-Content -Raw app.py",content,"raw");
  writeFileSync(path,content.replace("\n","\r\n"));
  read(content,"mixed-disk");
  assert.equal(count(),0);
  writeFileSync(path,disk);
  read(content,"valid");
  assert.equal(count(),client==="claude"?1:0);
});
