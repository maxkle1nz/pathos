import test from "node:test";
import assert from "node:assert/strict";
import {collect,requiredTokens} from "../bin/specialist-read.mjs";
test("context is part of admission, including the cost of the new request",()=>{
  assert.ok(requiredTokens({context:80000},"read")>92000);
  assert.equal(requiredTokens({},"read"),20000);
});
test("split UTF-8 read results, ambiguity and unexpected tool activity",()=>{
  const c=collect(),line=Buffer.from(JSON.stringify({type:"result",result:"ação"})+"\n");
  for(const byte of line)c.write(Buffer.from([byte]));
  assert.equal(c.finish().result.result,"ação");
  for(const text of ["invalid",line.toString()+line.toString(),JSON.stringify({type:"assistant",message:{content:[{type:"tool_use"}]}})]){
    const bad=collect();bad.write(text);assert.equal(bad.finish().bad,true);
  }
});

import {readSpecialist} from "../bin/specialist-read.mjs";
import {transaction,configure,reserve,ledger} from "../bin/specialist-ledger.mjs";
import {snapshotProof} from "../bin/specialist-proof.mjs";
import {saveClaudeAccountQuota} from "../bin/usage-quota.mjs";
import {mkdirSync,mkdtempSync,realpathSync,writeFileSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
for(const mode of ["ok","error","revoke","garbage","multi"])test("read adapter with offline pool: "+mode,async()=>{
  const dir=realpathSync.native(mkdtempSync(join(tmpdir(),"read65-")));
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
    const extra=mode==="multi"?{another:{...row,costUSD:0}}:{};
    if(mode==="garbage")console.log("unexpected");
    console.log(JSON.stringify({type:"assistant",session_id:sid,message:{usage,content:[],model}}));
    console.log(JSON.stringify({type:"result",result:"answer",session_id:sid,total_cost_usd:0.01,usage,modelUsage:{[model]:row,...extra}}));
    if(mode==="error")process.exitCode=1;
  };
  writeFileSync(script,'import {appendFileSync} from "node:fs";appendFileSync(process.env.EFFECT,"1");('+String(fake)+')();');
  const env={...process.env,PATHOS_MEMORY_HOME:home,PATHOS_POOL_CONFIG:config,PATHOS_POOL_STATE:join(dir,"state.json"),
    PATHOS_POOL_CLAUDE_BIN:script,LOCALAPPDATA:dir,EFFECT:effect,MODE:mode,PATHOS_N1ND_ORIGIN:"lab",PATHOS_HEADLIGHT_SWEEP:"0",CEREBRAS_API_KEY:""};
  saveClaudeAccountQuota(profile,{secondary:{usedPercent:2,windowMinutes:10080,resetsAt:Math.floor(Date.now()/1000)+200}},env);
  const x={project:"demo",root:"trial",id:"a",parent:null,kind:"coordinator",area:"maps",owner:"a",
    generation:1,checkpoint:"rev",workspace,client:"claude",account:"b",model,reserved:50000};
  const tx=fn=>transaction(home,fn);
  for(const scope of ["project","root","account"])tx(db=>configure(db,{...x,scope,tokens:50000,calls:1,version:0}));
  x.attemptId=tx(db=>reserve(db,x)).attemptId;
  let refreshes=0;
  const refresh=()=>({state:mode==="revoke" && ++refreshes>=3?"inactive":"active",id:"a",version:1,
    north:"Norte",role:"reader",northRevision:"n",checkpoints:[{revision:"rev",valid:true,proof,next:"go",accept:"ok"}]});
  const invoke=()=>readSpecialist({home,base:x,question:"What?",env,refresh});
  if(mode==="ok")assert.equal((await invoke()).answer,"answer");
  else await assert.rejects(invoke,/Unsuccessful|revoked|Interval|Unverified/);
  await assert.rejects(invoke,/unused/);
  assert.equal(readFileSync(effect,"utf8"),"1");
  const summary=tx(db=>ledger(db,x.project,x.root)).summary;
  if(mode!=="multi")assert.equal(summary.tokens,135);
});
