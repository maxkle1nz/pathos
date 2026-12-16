import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync,execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdtempSync,mkdirSync,realpathSync,writeFileSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
const cli=fileURLToPath(new URL("../bin/pathos.mjs",import.meta.url));
const exec=promisify(execFile);

function setup(){
  const base=realpathSync.native(mkdtempSync(join(tmpdir(),"specialist-assign-")));
  const cwd=join(base,"workspace"),home=join(base,"catalog");
  mkdirSync(cwd);
  const env={...process.env,PATHOS_MEMORY_HOME:home,PATHOS_N1ND_ORIGIN:"lab",PATHOS_HEADLIGHT_SWEEP:"0",
    PATHOS_JANITOR_HOME:join(base,"janitor"),PATHOS_N1ND_REPORTS:"0"};
  const options={cwd,env,encoding:"utf8",windowsHide:true};
  function call(args,ok=true){
    const r=spawnSync(process.execPath,[cli,...args.split(" ")],options);
    assert.equal(r.status,ok?0:1,args+" "+r.stderr);
    if(ok)return JSON.parse(r.stdout);
  }
  call("memory init trial");
  call("memory norte set build");
  const file=join(cwd,"case.md");
  writeFileSync(file,"v1");
  return {file,call,options,snapshot:()=>readFileSync(join(home,"state.sqlite"))};
}

const assign="specialist assign maps --mission m1 --proof case.md";
test("one assignment creates active mission identity and proof, replay preserves both revisions",()=>{
  const {file,call,snapshot}=setup();
  const result=call(assign);
  assert.equal(result.area,"maps");
  assert.equal(result.version,1);
  assert.equal(result.ready,true);
  assert.equal(result.dispatch,false);
  assert.equal(result.reused,false);
  assert.ok(result.revision && result.checkpoint && result.proof);
  const before=snapshot();
  const again=call(assign);
  assert.equal(again.reused,true);
  for(const k of ["revision","checkpoint","proof"])assert.deepEqual(again[k],result[k]);
  const [owner]=call("specialist status maps").specialists;
  assert.equal(owner.state,"active");
  assert.equal(owner.mission,"m1");
  assert.equal(owner.checkpoints.length,1);
  assert.equal(owner.checkpoints[0].valid,true);
  assert.equal(call("specialist plan maps --mission m1 --dry-run").ready,true);
  call(assign.replace("m1","m2"),false);
  writeFileSync(file,"v2");
  call(assign,false);
  assert.deepEqual(snapshot(),before);
  assert.equal(call("specialist plan maps --mission m1 --dry-run").ready,false);
});

test("project scope preserves role, acceptance and decision; supersession blocks replay",()=>{
  const {call}=setup();
  call("memory decide keep --id keep");
  const args=assign+" --scope project --role geometry --next inspect --accept exact --decision keep";
  call(args);
  const [owner]=call("specialist status maps").specialists;
  assert.equal(owner.mission,null);
  assert.equal(owner.role,"geometry");
  assert.equal(owner.checkpoints[0].next,"inspect");
  assert.equal(owner.checkpoints[0].accept,"exact");
  assert.equal(owner.checkpoints[0].decisionId,"keep");
  call("memory decide replace --supersedes keep");
  call(args,false);
});

test("invalid assignments leave no residue and never activate an existing inactive area",()=>{
  const {call,snapshot}=setup();
  const before=snapshot();
  for(const request of [assign+" --decision missing",assign+" --scope invalid",assign+" --next password=bad",
    assign.replace("case.md","missing.md"),assign.replace("maps","delegator"),assign+" --proof case.md"]){
    call(request,false);
    assert.deepEqual(snapshot(),before);
  }
  assert.equal(call("specialist status").specialists.length,0);
  call("specialist create maps");
  const inactive=snapshot();
  call(assign,false);
  assert.deepEqual(snapshot(),inactive);
  assert.equal(call("specialist status maps").specialists[0].state,"inactive");
});

test("competing mission assignments commit exactly one identity with its own checkpoint",async()=>{
  const {options,call}=setup();
  const missions=["m1","m2"];
  const outcomes=await Promise.allSettled(missions.map(mission=>
    exec(process.execPath,[cli,...assign.replace("m1",mission).split(" ")],options)));
  const winners=outcomes.filter(r=>r.status==="fulfilled");
  assert.equal(winners.length,1,JSON.stringify(outcomes));
  assert.equal(outcomes.find(r=>r.status==="rejected").reason.code,1);
  const winner=missions[outcomes.indexOf(winners[0])];
  const {specialists}=call("specialist status");
  assert.equal(specialists.length,1);
  assert.equal(specialists[0].mission,winner);
  assert.deepEqual(specialists[0].checkpoints.map(c=>c.mission),[winner]);
  assert.equal(specialists[0].checkpoints[0].valid,true);
  assert.equal(JSON.parse(winners[0].value.stdout).reused,false);
});

test("assign requires evidence readable by workers, including the exact byte boundary",()=>{
  const {file,call,snapshot}=setup();
  const before=snapshot();
  for(const value of ["\n\t ","é".repeat(4096)+"x",Buffer.from([255])]){
    writeFileSync(file,value);
    call(assign,false);
    assert.deepEqual(snapshot(),before);
  }
  writeFileSync(file,"é".repeat(4096));
  assert.equal(call(assign).proof.bytes,8192);
});

test("replacement, closure, scope change and retirement prevent assignment replay",()=>{
  const {call}=setup();
  const start=call(assign+" --next inspect --accept exact");
  const args=assign+" --next inspect --accept exact";
  call(args+" --scope project",false);
  const next=call(args.replace("assign","checkpoint")+" --if-version 1 --parent "+start.checkpoint);
  call(args,false);
  call("specialist close maps --if-version 1 --mission m1 --parent "+next.revision);
  call(args,false);
  call("specialist disable maps --if-version 1");
  call("specialist retire maps --if-version 2");
  call(args,false);
});

test("two identical concurrent requests obtain the same pair of revisions",async()=>{
  const {options}=setup();
  const results=await Promise.all([1,2].map(async()=>
    JSON.parse((await exec(process.execPath,[cli,...assign.split(" ")],options)).stdout)));
  assert.deepEqual(results.map(r=>r.reused).sort(),[false,true]);
  for(const key of ["checkpoint","revision"])assert.equal(results[0][key],results[1][key]);
});
