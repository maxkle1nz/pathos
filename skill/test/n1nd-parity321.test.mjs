import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { policyHint, runN1nd } from "../bin/n1nd.mjs";
import { saveMissionPlan } from "../bin/mission-plan.mjs";

function fixture(client){
  const cwd=mkdtempSync(join(tmpdir(),"n1nd-parity-"));
  const env={...process.env,PATHOS_N1ND_CLIENT:client,PATHOS_MEMORY_HOME:join(cwd,"memory")};
  writeFileSync(join(cwd,"app.py"),"def calcular():\n    return 7\n");
  return {cwd,env};
}
const list="- Conte as linhas de app.py\n- Calcule o SHA-256 de app.py";
const data=hint=>JSON.parse(hint.slice(hint.indexOf("{")));
for(const client of ["codex","claude","hermes"]){
  test(client+" groups safe requests once without counting automatic calls as voluntary",async t=>{
    const {cwd,env}=fixture(client);
    const hint=policyHint(cwd,env,list+"\n- Conte as linhas de app.py\n- Localize a função calcular em app.py\n- Conte as linhas de missing.py");
    const {results,remaining}=data(hint);
    assert.deepEqual(results.map(x=>x.items),[[1,3],[2],[4]]);
    assert.deepEqual(remaining,[5]);
    assert.equal(results[2].answer.start,1);
    const output=[];
    t.mock.method(console,"log",x=>output.push(x));
    await runN1nd(["stats"],cwd,env);
    const usage=JSON.parse(output.at(-1)).usageByClient;
    assert.equal(usage.length,1);
    const [row]=usage;
    assert.deepEqual([row.client,row.channel,row.calls,row.queries,row.completed],[client,"promptBatch",1,4,3]);
  });

  test(client+" never treats mixed requests as a completed list or runs project scripts",()=>{
    const {cwd,env}=fixture(client);
    assert.doesNotMatch(policyHint(cwd,env,list+"\n- Remova app.py"),/Reuse verified reads/);
    assert.doesNotMatch(policyHint(cwd,{...env,PATHOS_N1ND_AUTO:"0"},list),/Reuse verified reads/);
    assert.match(policyHint(cwd,env,"Prepare a release"),new RegExp("--client "+client+" advise --brief --batch"));
    writeFileSync(join(cwd,"test_x.py"),"raise RuntimeError()\n");
    assert.match(policyHint(cwd,env,"Rode os testes"),/test_x|hybrid|preflight/i);
    assert.match(policyHint(cwd,env,"Run tests"),/test_x|hybrid|preflight/i);
  });
}

test("mission history omits excerpts and symbol paths",()=>{
  const {cwd}=fixture("codex");
  saveMissionPlan(cwd,{id:"a",routing:{results:[{item:1,answer:{excerpt:"secret"},receipt:{
    operation:"symbol-location/v1",refs:[{path:"private.py"}],answerSha256:"abc"}}]}});
  const text=readFileSync(join(cwd,"missions/plans/a.json"),"utf8");
  assert.doesNotMatch(text,/secret|private\.py/);
  assert.match(text,/abc/);
});

for(const client of ["codex","claude"])test(client+" links all-direct batches once, in the original folder only",()=>{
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
  const read=id=>send("cat app.py","def calcular():\n    return 7\n",id);
  const count=()=>JSON.parse(cli("stats")).afterDirect.read;
  send(command,batch,"outside",{},join(cwd,"other"));
  read("a");
  send(command,batch,"bad",{interrupted:true});
  read("b");
  const mixed=cli("advise","--brief","--batch","Review progress","Conte as linhas de app.py");
  send(command,mixed,"partial");
  read("c");
  assert.equal(count(),0);
  send(command,batch,"good");
  read("d");
  assert.equal(count(),1);
  send(command,batch,"again");
  read("e");
  assert.equal(count(),1);
});
