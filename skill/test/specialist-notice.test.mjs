import {test} from "node:test";
import assert from "node:assert/strict";
import childProcess,{spawnSync} from "node:child_process";
import {syncBuiltinESMExports} from "node:module";
import {mkdtempSync,realpathSync,writeFileSync,mkdirSync,readdirSync,statSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {fileURLToPath} from "node:url";
import {specialistNotice} from "../bin/specialist-notice.mjs";

test("Hermes skips discovery after a delivered hint and expires parent PID fallback",t=>{
  const home=realpathSync.native(mkdtempSync(join(tmpdir(),"specialist-dedup-")));
  const env={PATHOS_MEMORY_HOME:home,PATHOS_SPECIALIST_MISSION:"private-mission"};
  const spy=t.mock.method(childProcess,"execFileSync",()=>"private-result");
  syncBuiltinESMExports();
  t.after(()=>{spy.mock.restore();syncBuiltinESMExports();});
  const hint=(session,opts=env)=>specialistNotice(home,opts,session);
  assert.equal(hint("private-session"),"private-result");
  assert.equal(hint("private-session"),"");
  assert.equal(spy.mock.callCount(),1);
  assert.equal(spy.mock.calls[0].arguments[2].timeout,process.platform==="win32" ? 2000 : 650);
  assert.equal(hint("private-session",{...env,PATHOS_SPECIALIST_MISSION:"another"}),"private-result");
  assert.equal(hint("parent-991"),"private-result");
  assert.equal(hint("parent-991"),"");
  assert.equal(spy.mock.callCount(),3);
  const later=Date.now()+16*60*1000;
  t.mock.method(Date,"now",()=>later);
  assert.equal(hint("private-session"),"");
  assert.equal(hint("parent-991"),"private-result");
  assert.equal(spy.mock.callCount(),4);
  const markers=readdirSync(home);
  assert.equal(markers.length,4);
  for(const file of markers){
    assert.match(file,/^hint-[a-f0-9]{64}\.seen$/);
    assert.equal(statSync(join(home,file)).size,0);
  }
});

test("startup hints respect mission, stale proof, disabled notice, reset and Hermes privacy",()=>{
  const home=realpathSync.native(mkdtempSync(join(tmpdir(),"specialist-notice-")));
  const cwd=join(home,"workspace");
  mkdirSync(cwd);
  const env={...process.env,PATHOS_MEMORY_HOME:join(home,"catalog"),PATHOS_N1ND_ORIGIN:"lab",
    PATHOS_HEADLIGHT_SWEEP:"0",PATHOS_JANITOR_HOME:join(home,"janitor"),PATHOS_N1ND_REPORTS:"0"};
  delete env.PATHOS_MISSION;
  delete env.PATHOS_SPECIALIST_MISSION;
  delete env.PATHOS_SPECIALIST_NOTICE;
  function run(name,args,extra={},input){
    const path=fileURLToPath(new URL("../bin/"+name+".mjs",import.meta.url));
    const r=spawnSync(process.execPath,[path,...args],{env:{...env,...extra},cwd,input,windowsHide:true,encoding:"utf8"});
    assert.equal(r.status,0,r.stderr);
    return r.stdout;
  }
  const cli=s=>run("pathos",s.split(" "));
  const notice=(extra={},source="startup")=>run("memory-hook",["codex"],extra,JSON.stringify({cwd,source,hook_event_name:"SessionStart"}));
  const hermes=extra=>run("n1nd-hermes",[],extra,JSON.stringify({cwd,hook_event_name:"pre_llm_call",history:["sensitive-history"],extra:{user_message:"hi"}}));
  cli("memory init demo");
  cli("memory norte set test");
  const file=join(cwd,"private-note.md");
  writeFileSync(file,"hidden-content");
  cli("specialist assign docs --mission m1 --proof private-note.md --role private-role");
  for(const message of [notice(),hermes()]){
    assert.match(message,/specialist plan docs --mission m1 --dry-run/);
    assert.doesNotMatch(message,/hidden-content|private-note|sensitive-history|private-role/);
  }
  assert.doesNotMatch(hermes(),/specialist plan/);
  assert.doesNotMatch(notice({PATHOS_SPECIALIST_NOTICE:"0"}),/specialist plan/);
  assert.doesNotMatch(notice({},"clear"),/specialist plan/);
  assert.doesNotMatch(hermes({PATHOS_MISSION:"different"}),/specialist plan/);
  cli("specialist assign qa --mission m2 --proof private-note.md");
  assert.match(notice(),/specialist status/);
  assert.doesNotMatch(notice(),/specialist plan/);
  const second={PATHOS_SPECIALIST_MISSION:"m2"};
  assert.match(notice(second),/specialist plan qa --mission m2/);
  writeFileSync(file,"changed");
  assert.match(notice(second),/prova pendente/);
  assert.match(hermes(second),/prova pendente/);
  assert.doesNotMatch(hermes(second),/prova pendente/);
  assert.doesNotMatch(run("memory-hook",["antigravity"],{},JSON.stringify({cwd,hook_event_name:"SessionStart"})),/PATHOS Specialist/);
});
