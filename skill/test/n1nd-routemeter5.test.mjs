import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {identity,runResult,routeOf,ROUTE_REASONS} from "../bin/n1nd-results.mjs";
import {netReport,netAggregate} from "../bin/n1nd-net.mjs";

const setup=()=>{
 const root=mkdtempSync(join(tmpdir(),"n1route-"));
 const env={PATHOS_MEMORY_HOME:root,PATHOS_N1ND_CLIENT:"codex",CODEX_THREAD_ID:"private-session"};
 const run=(tool,route,code=0)=>runResult(tool,root,env,async e=>{if(route!==undefined)e.n1ndRun.route=route;return code;});
 return {root,run};
};
const routing=root=>netAggregate(netReport(root)).pool.routing;

test("route reasons are stored per run and aggregated by reason and client",async()=>{
 const {root,run}=setup();
 await run("claude",{reason:"local",local:3,remote:0});
 await run("claude",{reason:"mixed",local:2,remote:4});
 await run("codex",{reason:"mixed",local:1,remote:5});
 await run("codex",{reason:"options"});
 const r=routing(root);
 assert.equal(r.byReason.local,1);
 assert.equal(r.byReason.mixed,2);
 assert.equal(r.byReason.options,1);
 assert.equal(r.unclassified,0);
 assert.deepEqual(r.deliveredLocalItems,{claude:5,codex:1});
 assert.deepEqual(r.deliveredModelItems,{claude:4,codex:5});
 const db=new DatabaseSync(join(root,"n1nd-results.sqlite"),{readOnly:true});
 try{
  assert.equal(db.prepare("SELECT count(*) n FROM run_routes").get().n,4);
  assert.ok(!JSON.stringify(db.prepare("SELECT * FROM run_routes").all()).includes("private-session"));
 }finally{db.close();}
});

test("items count only delivered runs; failed runs keep their reason",async()=>{
 const {root,run}=setup();
 await run("claude",{reason:"mixed",local:2,remote:3},1);
 await run("claude",{reason:"mixed",local:1,remote:1});
 const r=routing(root);
 assert.equal(r.byReason.mixed,2);
 assert.deepEqual(r.deliveredLocalItems,{claude:1});
 assert.deepEqual(r.deliveredModelItems,{claude:1});
});

test("invalid routes are unclassified and never stored",async()=>{
 const {root,run}=setup();
 for(const bad of [undefined,null,"local",{reason:"free text /private/path"},{reason:"local",local:13,remote:0},
  {reason:"mixed",local:-1,remote:1},{reason:"mixed",local:1.5,remote:1},{reason:"mixed",local:1},{reason:"local",local:"2",remote:0},
  {reason:"__proto__"},{reason:"toString"}])await run("claude",bad);
 await run("claude",{reason:"local",local:12,remote:0});
 const r=routing(root);
 assert.equal(r.unclassified,11);
 assert.equal(r.byReason.local,1);
 assert.deepEqual(r.deliveredLocalItems,{claude:12});
 assert.equal(routeOf({reason:"options",local:9,remote:9}).local,0);
 assert.deepEqual([...ROUTE_REASONS].sort(),["disabled","write","brief-preflight","write-preflight","write-or-unspecified","options","child-args","no-match","list-no-report","list-unresolved","local","consolidated","mixed","other-local"].sort());
});

test("a throwing route getter does not lose the closing update",async()=>{
 const {root,run}=setup();
 const route={get reason(){throw Error("boom");}};
 assert.equal(await run("claude",route),0);
 const r=routing(root);
 assert.equal(r.unclassified,1);
 assert.equal(netAggregate(netReport(root)).pool.results.runs,1);
 const db=new DatabaseSync(join(root,"n1nd-results.sqlite"),{readOnly:true});
 try{assert.equal(db.prepare("SELECT state FROM runs").get().state,"exit-ok");}finally{db.close();}
});

test("legacy database without run_routes is all unclassified",()=>{
 const root=mkdtempSync(join(tmpdir(),"n1route-"));
 const db=new DatabaseSync(join(root,"n1nd-results.sqlite"));
 try{
  db.exec(`CREATE TABLE runs(id TEXT PRIMARY KEY,project TEXT,client TEXT,parent TEXT,started INTEGER,ended INTEGER,
   state TEXT,attempts INTEGER,tokens INTEGER,missing INTEGER,receipt TEXT,coord INTEGER,coverage TEXT)`);
  const ins=db.prepare("INSERT INTO runs VALUES(?,?,?,NULL,1,2,'exit-ok',1,0,0,NULL,NULL,'unknown')");
  ins.run("a","a".repeat(64),"claude");ins.run("b","a".repeat(64),"codex");
 }finally{db.close();}
 const r=routing(root);
 assert.equal(r.unclassified,2);
 assert.equal(netAggregate(netReport(root)).pool.byOrigin.unmarked.runs,2);
 assert.ok(Object.values(r.byReason).every(n=>n===0));
 assert.deepEqual(r.deliveredLocalItems,{});
 assert.deepEqual(r.deliveredModelItems,{});
});

test("no results database leaves routing empty",()=>{
 const root=mkdtempSync(join(tmpdir(),"n1route-"));
 const r=routing(root);
 assert.equal(r.unclassified,0);
 assert.deepEqual(r.deliveredLocalItems,{});
});

test("coordinator relation requires two identities and never returns session keys",async()=>{
 const {root,run}=setup();
 await run("claude",{reason:"options"});
 for(const id of ["other-session",undefined]){
   await runResult("codex",root,{PATHOS_MEMORY_HOME:root,PATHOS_N1ND_CLIENT:"codex",CODEX_THREAD_ID:id},async e=>{
     e.n1ndRun.attempts=2;
     return 0;
   });
 }
 const key=identity({PATHOS_N1ND_CLIENT:"codex",CODEX_THREAD_ID:"private-session"});
 const report=netReport(root,undefined,new Set(),key);
 const c=netAggregate(report).pool.coordinators;
 assert.equal(c.current.runs,1);
 assert.equal(c.current.pendingWithoutStop,1);
 assert.equal(c.unknown.pendingWithoutStop,0);
 assert.equal(netAggregate(report).pool.byOrigin.work.runs,3);
 assert.equal(c.other.attempts,2);
 assert.equal(c.unknown.attempts,2);
 assert.equal(netAggregate(netReport(root)).pool.coordinators.unknown.runs,3);
 assert.ok(!JSON.stringify(report).includes(key));
 assert.equal(routeOf({reason:"mixed",local:8,remote:8}),null);
 assert.equal(routeOf({reason:"local",local:1,remote:1}),null);
});

test('diagnostic uses fixed categories and does not invent legacy reasons',async()=>{
 const {root,run}=setup();
 await run('claude',{reason:'child-args',kind:'output'});
 await run('codex',{reason:'child-args',kind:'untrusted-private-flag'});
 await run('claude',{reason:'child-args'});
 await run('codex',{reason:'local',local:1,remote:0,kind:'limits'});
 assert.deepEqual(routing(root).childArgs,{output:1,unclassified:2});
 const db=new DatabaseSync(join(root,'n1nd-results.sqlite'),{readOnly:true});
 try{assert.deepEqual(db.prepare('SELECT kind FROM run_arg_kind').all().map(r=>r.kind),['output']);}finally{db.close();}
});
