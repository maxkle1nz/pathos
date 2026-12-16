import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdirSync,mkdtempSync,realpathSync,writeFileSync,readFileSync,readdirSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {runPool,injectGuardBlock} from "../bin/pool.mjs";
import {transaction,configure,reserve,beginSend,reconcile,ledger} from "../bin/specialist-ledger.mjs";

test("real pool binds its own automatic id to the committed permit before an offline child",async()=>{
  const dir=realpathSync.native(mkdtempSync(join(tmpdir(),"spec64-")));
  const home=join(dir,"memory"),workspace=join(dir,"work"),profile=join(dir,"profile");
  for(const path of [home,workspace,profile])mkdirSync(path);
  writeFileSync(join(profile,".credentials.json"),"{}");
  const script=join(dir,"model.mjs"),config=join(dir,"pool.json"),effect=join(dir,"effect");
  const model="claude-sonnet-5-5",sessionId="13131313-1313-4313-8313-131313131313";
  writeFileSync(config,JSON.stringify({codex:[],claude:[{name:"b",home:profile}]}));
  const result={type:"result",session_id:sessionId,total_cost_usd:0.01,usage:{input_tokens:100,
    cache_read_input_tokens:20,cache_creation_input_tokens:5,output_tokens:10},modelUsage:{[model]:{}}};
  writeFileSync(script,'import {appendFileSync} from "node:fs";appendFileSync(process.env.EFFECT,"1");console.log(JSON.stringify('+JSON.stringify(result)+'));');
  const env={...process.env,PATHOS_MEMORY_HOME:home,PATHOS_POOL_CONFIG:config,PATHOS_POOL_STATE:join(dir,"state.json"),
    PATHOS_POOL_CLAUDE_BIN:script,LOCALAPPDATA:dir,EFFECT:effect,PATHOS_N1ND_ORIGIN:"lab",PATHOS_HEADLIGHT_SWEEP:"0",CEREBRAS_API_KEY:""};
  const x={project:"demo",root:"trial",id:"a",parent:null,kind:"coordinator",area:"maps",owner:"a",
    generation:1,checkpoint:"rev",workspace,client:"claude",account:"b",model,reserved:200};
  const tx=fn=>transaction(home,fn);
  for(const scope of ["project","root","account"])tx(db=>configure(db,{...x,scope,tokens:300,calls:1,version:0}));
  x.attemptId=tx(db=>reserve(db,x)).attemptId;
  let registered;
  const options={env,account:"b",cwd:workspace,readOnly:true,stdout:{write(){}},stderr:{write(){}},
    specialistPermit:record=>{registered=record;return tx(db=>beginSend(db,x,record));}};
  const invoke=()=>runPool("claude",["-p","--model",model,"--permission-mode","plan","--tools","Read","offline"],options);
  assert.equal(await invoke(),0);
  const path=join(home,"missions","archive",registered.id+".json");
  const archived=JSON.parse(readFileSync(path,"utf8"));
  assert.equal(archived.registrationId,registered.registrationId);
  assert.equal(archived.sessionId,sessionId);
  const observed=reconcile(home,{...x,sessionId});
  assert.equal(observed.state,"observed");
  assert.equal(observed.tokens,135);
  assert.deepEqual(reconcile(home,x),observed);
  assert.equal(tx(db=>ledger(db,"demo","trial")).summary.tokens,135);
  await assert.rejects(invoke,/permit/);
  assert.equal(readFileSync(effect,"utf8"),"1");
  assert.equal(readdirSync(join(home,"missions","archive")).length,1);
  writeFileSync(path,"{}");
  assert.throws(()=>reconcile(home,x),/changed/);
});

test("setting sources is a value, never a guard injection destination",()=>{
  const {args}=injectGuardBlock("claude",["-p","brief","--setting-sources","user","--max-turns","1"]);
  assert.equal(args[3],"user");
  assert.ok(args[1].startsWith("brief\n\n---"));
});
