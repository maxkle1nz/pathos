import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtempSync,mkdirSync,realpathSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const cli=fileURLToPath(new URL("../bin/pathos.mjs",import.meta.url));
const sha=text=>createHash("sha256").update(text.trim(),"utf8").digest("hex");
const question="Count lines in proof.md";

function setup(){
  const base=realpathSync.native(mkdtempSync(join(tmpdir(),"specialist-exact-")));
  const cwd=join(base,"workspace"),file=join(cwd,"proof.md");
  mkdirSync(cwd);
  writeFileSync(file,"one\ntwo");
  const env={...process.env,PATHOS_MEMORY_HOME:join(base,"catalog"),PATHOS_JANITOR_HOME:join(base,"janitor"),
    PATHOS_N1ND_ORIGIN:"lab",PATHOS_N1ND_AUTO:"1",PATHOS_HEADLIGHT_SWEEP:"0",PATHOS_N1ND_REPORTS:"0"};
  function call(args,ok=true,input=""){
    if(typeof args==="string")args=args.split(" ");
    const r=spawnSync(process.execPath,[cli,...args],{cwd,env,input,encoding:"utf8",windowsHide:true});
    assert.equal(r.status,ok?0:1,args.join(" ")+" "+r.stderr);
    if(ok)return JSON.parse(r.stdout);
  }
  call("memory init trial");
  call("memory norte set build");
  call("specialist assign maps --mission m --proof proof.md");
  for(const target of ["project","root --mission m","account --client claude --account b"])
    call("specialist budget "+target+" --tokens 600000 --calls 10 --if-version 0");
  const reserve=node=>call("specialist reserve maps --if-version 1 --mission m --tokens 60000 --client claude --account b --model claude-sonnet-5-5 --node "+node);
  const top=reserve("top --kind coordinator");
  const worker=reserve("work --kind worker --parent top");
  const bind=(area,epoch=0)=>call("specialist bind "+area+" --mission m --local-operator --if-version "+epoch).credential;
  const lead=bind("delegator"),maps=bind("maps");
  const target="work --mission m --attempt "+worker.attemptId;
  const expect=(answer="2",ok=true,key=lead,attempt=worker.attemptId)=>call(
    "specialist expect work --mission m --attempt "+attempt+" --question-sha256 "+sha(question)+" --answer-sha256 "+sha(answer),ok,key);
  const verify=(ok=true,key=lead)=>call("specialist verify-read "+target,ok,key);
  const read=(text=question,ok=true)=>call(["specialist","read","maps","--node",...target.split(" "),"--prefer-local","--question",text],ok);
  const node=()=>call("specialist ledger --mission m").nodes.find(n=>n.id==="work");
  return {file,lead,maps,bind,expect,verify,read,node,top};
}

test("only delegator can pin an immutable question and answer before a local read",()=>{
  const {maps,lead,expect,verify,read,node,top}=setup();
  expect("2",false,maps);
  expect("2",false,lead,top.attemptId);
  expect();
  expect();
  expect("3",false);
  verify(false);
  read("Count bytes in proof.md",false);
  assert.equal(node().state,"reserved");
  const r=read("  "+question+"  ");
  assert.equal(r.answer,"2");
  assert.equal(r.accepted,false);
  assert.equal(r.acceptance.status,"accepted");
  assert.equal(r.tokens,0);
  assert.equal(r.acceptance.route,"local");
  assert.equal(r.acceptance.interval,null);
  assert.equal(verify().status,"accepted");
  verify(false,maps);
  const replay=read();
  assert.equal(replay.reused,true);
  assert.equal(replay.receipt,r.receipt);
  assert.equal(replay.acceptance.status,"accepted");
  assert.equal(verify().status,"accepted");
});

test("a mismatching result remains rejected and cannot be approved retroactively",()=>{
  const {expect,verify,read}=setup();
  expect("3");
  const r=read();
  assert.equal(r.answer,"2");
  assert.equal(r.accepted,false);
  assert.equal(r.acceptance.status,"rejected");
  expect("2",false);
  assert.equal(verify().status,"rejected");
  assert.equal(read().acceptance.status,"rejected");
});

test("an uncontracted read cannot acquire an oracle after settlement",()=>{
  const {expect,verify,read}=setup();
  const result=read();
  assert.equal(result.accepted,false);
  assert.equal(result.acceptance,undefined);
  expect("2",false);
  verify(false);
});

test("changed proof invalidates even a previously verified answer",()=>{
  const {expect,verify,read,file}=setup();
  expect();
  read();
  assert.equal(verify().status,"accepted");
  writeFileSync(file,"other\ncontent");
  verify(false);
  read(question,false);
});

test("rotating delegator credentials invalidates the old contract for both epochs",()=>{
  const {expect,verify,read,bind}=setup();
  expect();
  read();
  assert.equal(verify().status,"accepted");
  const replacement=bind("delegator",1);
  verify(false);
  verify(false,replacement);
});
