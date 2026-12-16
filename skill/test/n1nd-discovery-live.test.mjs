import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {fileURLToPath} from "node:url";
import {projectKey} from "../bin/n1nd.mjs";
import {netReport} from "../bin/n1nd-net.mjs";

function setup(){
 const cwd=mkdtempSync(join(tmpdir(),"live-")), home=join(cwd,"mem");
 writeFileSync(join(cwd,"src.py"),"def soma(a,b):\n"+"    # private\n".repeat(120)+"    return a+b\n");
 function call(script,args,input={}){
  const p=spawnSync(process.execPath,[fileURLToPath(new URL("../bin/"+script+".mjs",import.meta.url)),...args],{
    cwd,env:{...process.env,HOME:cwd,USERPROFILE:cwd,PATHOS_MEMORY_HOME:home,PATHOS_N1ND_REPORTS:"0"},
    windowsHide:true,input:JSON.stringify(input),encoding:"utf8"});
  assert.equal(p.status,0,p.stderr+p.stdout);
  return p.stdout.trim()?JSON.parse(p.stdout):null;
 }
 return {call,cwd,net:()=>netReport(home,projectKey(cwd,{...process.env,PATHOS_MEMORY_HOME:home})).projects[0]};
}
for(const who of ["codex","claude"])test(who+" discovers a source after the prompt",()=>{
 const {call,cwd,net}=setup();
 const hook=data=>call("n1nd-post",[who],{cwd,session_id:"one",...data});
 const read={hook_event_name:"PostToolUse",tool_name:"Read",tool_input:{file_path:"src.py"}};
 const ask=prompt=>hook({hook_event_name:"UserPromptSubmit",prompt});
 ask("investigue a função soma e explique o impacto");
 assert.equal(hook({...read,session_id:"two"}),null);
 assert.equal(hook({...read,error:true}),null);
 const hint=hook(read).hookSpecificOutput.additionalContext;
 assert.match(hint,/"lines":\[1\]/);
 assert.doesNotMatch(hint,/private|soma/);
 assert.equal(hook(read),null);
 const row=net().recentQueries[0];
 assert.ok(hint.includes(row.id));
 assert.equal(row.state,"completed");
 assert.equal(row.channel,"discovered");
 ask("não investigue a função soma");
 assert.equal(hook(read),null);
 assert.equal(net().recentQueries.length,1);
 ask("compare SHA256 dos dois arquivos que você ler");
 assert.equal(hook(read),null);
 assert.equal(hook(read),null);
 writeFileSync(join(cwd,"second.cfg"),"x");
 const second={...read,tool_name:"exec_command",tool_input:{cmd:"Get-Content second.cfg"}};
 assert.match(hook(second).hookSpecificOutput.additionalContext,/"equal":false/);
 assert.equal(hook(second),null);
 assert.equal(net().recentQueries.length,2);
});
test("identical offers stay separate through apply, replay and undo",()=>{
 const {call,net}=setup();
 const cli=(who,args,data)=>call("pathos",["n1nd","--client",who,...args],data);
 const args=["advise","Copy function soma from src.py to result.py"];
 const a=cli("codex",args),b=cli("claude",args);
 assert.deepEqual(a.plan,b.plan);
 assert.equal(a.validation.sha256,b.validation.sha256);
 assert.notEqual(a.proposal.key,b.proposal.key);
 const exec=(op,data)=>cli("hermes",["--root",".","--write",op],data);
 const r=exec("apply",a.proposal);
 assert.equal(exec("apply",a.proposal).receipt,r.receipt);
 const row=id=>net().recentQueries.find(q=>q.id===id);
 assert.equal(row(a.queryId).state,"applied");
 assert.equal(row(a.queryId).executor,"hermes");
 assert.equal(row(b.queryId).state,"suggested");
 exec("undo",{receipt:r.receipt,key:"undo-live"});
 assert.equal(row(a.queryId).state,"reverted");
 assert.equal(row(b.queryId).state,"suggested");
});
