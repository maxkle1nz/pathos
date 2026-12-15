import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {setTimeout as wait} from "node:timers/promises";
import {runResult,linkMark} from "../bin/n1nd-results.mjs";
import {netReport,netAggregate} from "../bin/n1nd-net.mjs";
import {projectKey} from "../bin/n1nd.mjs";

const setup=()=>{
 const root=mkdtempSync(join(tmpdir(),"n1win-"));
 const env={PATHOS_MEMORY_HOME:root,PATHOS_N1ND_CLIENT:"codex",CODEX_THREAD_ID:"private-session"};
 const id=projectKey(root,env);
 const mark=(n,label,model="x",project=id)=>linkMark(root,project,{client:"codex",currentModel:model,source:"native-codex",totalTokens:n},"private-session",label);
 const run=(code=0)=>runResult("claude",root,env,async e=>{e.n1ndRun.attempts++;e.n1ndRun.tokens+=5;return code;});
 return {root,env,id,mark,run};
};

test("two complete runs between marks become one unsplit window",async()=>{
 const {root,id,mark,run}=setup();
 assert.equal(mark(100,"a"),"no-baseline");
 await wait(5);await run();await run();await wait(5);
 assert.equal(mark(160,"b"),"window");
 assert.equal(mark(160,"b"),"identical");
 const p=netReport(root).projects[0];
 assert.deepEqual(p.delegationWindows,[{client:"codex",windows:1,runs:2,attempts:2,streamTokens:10,missing:0,observedTokens:60}]);
 const agg=netAggregate(netReport(root));
 assert.equal(agg.pool.delegationWindows.observedTokens,60);
 assert.equal(agg.tokens.net,null);
 assert.equal(agg.pool.coordination.observedTokens,null);
 const db=new DatabaseSync(join(root,"n1nd-results.sqlite"),{readOnly:true});
 try{
  assert.ok(db.prepare("SELECT count(*) n FROM runs WHERE coord IS NOT NULL").get().n===0);
  const dump=JSON.stringify([db.prepare("SELECT * FROM marks").all(),db.prepare("SELECT * FROM windows").all()]);
  assert.ok(!dump.includes("private-session"));
 }finally{db.close();}
});

test("no attribution without baseline, with failure, divergence, reset or a single run",async()=>{
 const {root,id,mark,run}=setup();
 await run();await run();
 assert.equal(mark(10,"a"),"no-baseline");
 await wait(5);await run();await run(1);await wait(5);
 assert.equal(mark(20,"b"),"incomplete");
 await wait(5);await run();await run();await wait(5);
 assert.equal(mark(30,"c","other-model"),"diverged");
 await wait(5);await run();await run();await wait(5);
 assert.equal(mark(40,"d"),"diverged");
 assert.equal(mark(5,"e"),"counter-reset");
 await wait(5);await run();await wait(5);
 assert.equal(mark(9,"f"),"single-run");
 assert.equal(mark(12,"g","x","0".repeat(64)),"diverged");
 assert.equal(netReport(root).projects[0].delegationWindows,undefined);
});

test("invalid input stores nothing",()=>{
 const {root,mark,id}=setup();
 assert.equal(linkMark(root,id,{client:"codex",currentModel:"x",source:"native-claude",totalTokens:1},"s","a"),"invalid");
 assert.equal(linkMark(root,id,{client:"codex",currentModel:"x",source:"native-codex",totalTokens:1},"","a"),"invalid");
 assert.equal(mark(1,"a"),"no-baseline");
});
