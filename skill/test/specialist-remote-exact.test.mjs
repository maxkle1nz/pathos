import test from "node:test";
import assert from "node:assert/strict";
import {existsSync,appendFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {exactCommand} from "../bin/specialist-exact.mjs";
import {readSpecialist} from "../bin/specialist-read.mjs";
import {transaction,configure,reserve,ledger} from "../bin/specialist-ledger.mjs";
import {snapshotProof} from "../bin/specialist-proof.mjs";
import {saveClaudeAccountQuota} from "../bin/usage-quota.mjs";
import {mkdirSync,mkdtempSync,realpathSync,writeFileSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
const sha=value=>createHash("sha256").update(value).digest("hex");
function setup(mode="ok"){
  const dir=realpathSync.native(mkdtempSync(join(tmpdir(),"exact-remote-")));
  const home=join(dir,"memory"),workspace=join(dir,"work"),profile=join(dir,"profile");
  for(const path of [home,workspace,profile])mkdirSync(path);
  writeFileSync(join(profile,".credentials.json"),"{}");
  const script=join(dir,"model.mjs"),config=join(dir,"pool.json"),effect=join(dir,"effect");
  const model="claude-sonnet-5-5";
  writeFileSync(config,JSON.stringify({codex:[],claude:[{name:"b",home:profile}]}));
  writeFileSync(join(workspace,"note.md"),"Synthetic facts");
  const proof=snapshotProof(workspace,"note.md");
  const fake=()=>{
    const args=process.argv.slice(2),sid=args[args.indexOf("--session-id")+1];
    if(!args.includes("--safe-mode") || args[args.indexOf("--tools")+1]!=="")process.exit(7);
    const model=args[args.indexOf("--model")+1],mode=process.env.MODE;
    const usage={input_tokens:100,cache_read_input_tokens:20,cache_creation_input_tokens:5,output_tokens:10};
    const row={inputTokens:100,cacheReadInputTokens:20,cacheCreationInputTokens:5,outputTokens:10,costUSD:0.01};
    if(mode==="garbage")console.log("bad");
    if(mode==="error")process.exitCode=1;
    if(mode==="over")usage.input_tokens=row.inputTokens=50000;
    console.log(JSON.stringify({type:"assistant",session_id:sid,message:{usage,content:[],model}}));
    console.log(JSON.stringify({type:"result",result:"answer",session_id:sid,total_cost_usd:0.01,usage,modelUsage:{[model]:row}}));
  };
  writeFileSync(script,'import {appendFileSync} from "node:fs";appendFileSync(process.env.EFFECT,"1");('+String(fake)+')();');
  const env={...process.env,PATHOS_MEMORY_HOME:home,PATHOS_POOL_CONFIG:config,PATHOS_POOL_STATE:join(dir,"state.json"),
    PATHOS_POOL_CLAUDE_BIN:script,LOCALAPPDATA:dir,EFFECT:effect,MODE:mode,PATHOS_N1ND_ORIGIN:"lab",PATHOS_HEADLIGHT_SWEEP:"0",CEREBRAS_API_KEY:""};
  saveClaudeAccountQuota(profile,{secondary:{usedPercent:2,windowMinutes:10080,resetsAt:Math.floor(Date.now()/1000)+200}},env);
  const x={project:"demo",root:"trial",id:"a",parent:null,kind:"coordinator",area:"maps",owner:"a",
    generation:1,checkpoint:"rev",workspace,client:"claude",account:"b",model,reserved:50000};
  const tx=fn=>transaction(home,fn);
  for(const scope of ["project","root","account"])tx(db=>configure(db,{...x,scope,tokens:200000,calls:4,version:0}));
  tx(db=>reserve(db,x));
  const worker={...x,id:"read",parent:x.id,kind:"worker"};
  const base={...worker,attemptId:tx(db=>reserve(db,worker)).attemptId};
  tx(db=>db.prepare("INSERT INTO seats(team,area,uid,version,epoch,credential) VALUES(?,?,?,?,?,?)")
    .run(JSON.stringify([x.project,x.root,workspace]),"delegator","delegator",1,1,sha("offline-only")));
  const refresh=()=>({state:"active",id:x.owner,version:x.generation,north:"Norte",role:"reader",
    northRevision:"n",checkpoints:[{revision:x.checkpoint,valid:true,proof,next:"go",accept:"ok"}]});
  const question="What?";
  function command(cmd,answer){
    const f={attempt:base.attemptId,mission:x.root};
    if(mode==="local")f.route="local";
    if(cmd==="expect")Object.assign(f,{"question-sha256":sha(question),"answer-sha256":sha(answer)});
    return tx(db=>exactCommand({db,home,view:{project:x.project,root:workspace},inspect:refresh,
      actor:{area:"delegator",epoch:1},cmd,name:base.id,f}));
  }
  const expect=(answer="answer")=>command("expect",answer);
  const verify=()=>command("verify-read");
  const invoke=(text=question)=>readSpecialist({home,base,question:text,env,refresh});
  const tree=()=>tx(db=>ledger(db,x.project,x.root));
  const node=()=>tree().nodes.find(n=>n.id===base.id);
  return {expect,verify,invoke,tree,node,home,effect};
}

test("remote exact match rechecks the archived receipt before reuse",async()=>{
  const {expect,verify,invoke,node,home}=setup();
  expect();
  const result=await invoke();
  assert.equal(result.acceptance.route,"remote");
  assert.equal(result.acceptance.interval,1);
  assert.equal(result.accepted,false);
  assert.equal(result.acceptance.status,"accepted");
  assert.deepEqual(verify(),result.acceptance);
  const file=join(home,"missions","archive",node().externalId+".json");
  appendFileSync(file," ");
  assert.throws(verify);
});

test("remote mismatch stays rejected after a late attempt to replace the oracle",async()=>{
  const {expect,verify,invoke}=setup();
  expect("different");
  assert.equal((await invoke()).acceptance.status,"rejected");
  assert.throws(()=>expect("answer"));
  assert.equal(verify().status,"rejected");
});

test("a different remote question cannot spend the reservation or launch the model",async()=>{
  const {expect,verify,invoke,node,effect}=setup();
  expect();
  await assert.rejects(invoke("Why?"));
  assert.equal(existsSync(effect),false);
  assert.equal(node().state,"reserved");
  assert.throws(verify);
  assert.equal((await invoke()).acceptance.status,"accepted");
  assert.equal(readFileSync(effect,"utf8"),"1");
});

test("over-budget remote match keeps the debit and an unsettled audit without acceptance",async()=>{
  const {expect,verify,invoke,tree,node,effect}=setup("over");
  expect();
  await assert.rejects(invoke());
  assert.equal(readFileSync(effect,"utf8"),"1");
  assert.equal(node().tokens,50035);
  assert.equal(tree().events.filter(e=>e.node==="read" && e.action==="exact-unsettled").length,1);
  assert.throws(verify);
  assert.ok(!tree().events.some(e=>e.action==="exact-match"));
});

for(const mode of ["error","garbage"])test("unsettled exact read: "+mode,async()=>{
  const {expect,verify,invoke,tree}=setup(mode);
  expect();
  await assert.rejects(invoke(),/unsettled/);
  assert.throws(verify);
  assert.equal(tree().events.filter(e=>e.action==="exact-unsettled").length,1);
});
test("local-only contract blocks remote call before dispatch",async()=>{
  const {expect,invoke,node,effect}=setup("local");
  expect();
  await assert.rejects(invoke());
  assert.equal(node().state,"reserved");
  assert.equal(existsSync(effect),false);
});
