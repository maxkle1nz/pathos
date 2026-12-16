import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync,writeFileSync,mkdirSync,realpathSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
const cli=fileURLToPath(new URL("../bin/pathos.mjs",import.meta.url));
function setup(){
  const base=realpathSync.native(mkdtempSync(join(tmpdir(),"specialist-")));
  const cwd=join(base,"workspace"),home=join(base,"catalog");
  mkdirSync(cwd);
  const env={...process.env,PATHOS_MEMORY_HOME:home,PATHOS_N1ND_ORIGIN:"lab",PATHOS_HEADLIGHT_SWEEP:"0"};
  const call=(args,ok=true,input="")=>{
    const r=spawnSync(process.execPath,[cli,...args.split(" ")],{cwd,env,input,encoding:"utf8",windowsHide:true});
    assert.equal(r.status,ok?0:1,args+" "+r.stderr);
    if(ok)return JSON.parse(r.stdout);
  };
  call("memory init trial");
  call("memory norte set build");

  for(const a of ["red","blue"]){
    call("specialist create "+a);
    call("specialist activate "+a+" --if-version 1");
  }
  const bind=(a,n=0)=>call("specialist bind "+a+" --mission m --local-operator --if-version "+n).credential;
  const red=bind("red"),blue=bind("blue"),lead=bind("delegator");
  const doIt=(input,args,ok=true)=>call("specialist "+args+" --mission m",ok,input);
  return {call,doIt,red,blue,lead,cwd,bind};
}
test("ordered durable inbox, bounded negotiations and coordinator arbitration",()=>{
  const {call,doIt:t,red,blue,lead,bind}=setup();
  const q="send blue --kind question --op ask --text hello";
  const a=t(red,q);
  assert.equal(t(red,q).reused,true);
  t(red,q+"2",false);
  t(red,q+" --from delegator",false);
  t(red,"team",false);
  call("specialist inbox --mission z",false,red);
  assert.equal(t(blue,"send red --kind dependency --op conflict --text wait").state,"cycle");
  const b=t(lead,"send blue --kind info --op b --text two");
  t(lead,"prioritize "+b.seq);
  assert.deepEqual(t(blue,"inbox").events.map(e=>e.priority),[0,1]);
  t(blue,"ack "+b.seq+" --state read",false);
  t(blue,"ack "+a.seq+" --state resolved",false);
  t(blue,"ack "+a.seq+" --state read");
  t(blue,"ack "+b.seq+" --state read");
  call("specialist sleep red --if-version 2");
  t(red,"inbox",false);
  call("specialist activate red --if-version 3");
  const resolve=(who,id)=>{for(const s of ["read","claimed","resolved"])t(who,"ack "+id+" --state "+s);};
  resolve(blue,a.seq);
  t(lead,"dismiss "+b.seq);
  const answer=t(blue,"send red --kind answer --text ok --op respond --reply "+a.seq);
  resolve(red,answer.seq);
  const next=t(red,q.replace("ask","follow")+" --reply "+answer.seq);
  resolve(blue,next.seq);
  const final=t(blue,"send red --kind answer --text done --op finish --reply "+next.seq);
  assert.equal(t(red,q.replace("ask","last")+" --reply "+final.seq).state,"escalated");
  bind("red",1);
  t(red,"inbox",false);
  assert.deepEqual(t(lead,"team").alerts.map(a=>a.state),["cycle","stale","escalated"]);
});
test("consultative sets freeze on drift or rotation, never release by message",()=>{
  const {doIt:t,red,blue,lead,cwd,bind,call}=setup();
  mkdirSync(join(cwd,"src"));
  writeFileSync(join(cwd,"src","x"),"a");
  const a=t(red,"claim --files src/x,out");
  assert.ok(a.granted);
  assert.equal(t(red,"claim --files out,src/x").fence,a.fence);
  t(red,"renew "+a.fence);
  assert.equal(t(blue,"claim --files src").granted,false);
  assert.equal(t(blue,"claim --files Out/child").granted,false);
  t(blue,"release "+a.fence,false);
  t(red,"send blue --kind file.released --op bogus --text ok");
  assert.equal(t(blue,"claim --files src/x").granted,false);
  writeFileSync(join(cwd,"src","x"),"b");
  assert.equal(t(red,"release "+a.fence).drift,true);
  assert.equal(t(lead,"team").drift[0].fence,a.fence);
  const b=t(blue,"claim --files src/x");
  assert.ok(b.fence>a.fence);
  bind("blue",1);
  assert.equal(t(lead,"team").claims[0].state,"frozen");
  assert.equal(call("specialist status").coordination.reservations,1);
});

test("operator revocation ignores unanswered mail, preserves reservations and shows only epochs",()=>{
  const {call,doIt:t,red,lead}=setup();
  t(red,"send blue --kind question --op a --text hello");
  const {fence}=t(red,"claim --files locked");
  call("specialist disable red --if-version 2");
  t(red,"inbox",false);
  const report=t(lead,"team");
  assert.equal(report.alerts[0].state,"stale");
  assert.equal(report.claims[0].state,"frozen");
  assert.deepEqual(call("specialist seats --mission m --local-operator").seats,report.seats);
  assert.ok(!JSON.stringify(report).includes(red));
  t(lead,"resolve-claim "+fence+" --confirm reviewed");
});
