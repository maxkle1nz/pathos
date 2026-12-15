import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {runResult} from "../bin/n1nd-results.mjs";
import {netReport,netAggregate} from "../bin/n1nd-net.mjs";

const setup=()=>{
 const root=mkdtempSync(join(tmpdir(),"n1miss-"));
 const env={PATHOS_MEMORY_HOME:root,PATHOS_N1ND_CLIENT:"codex",CODEX_THREAD_ID:"private-session"};
 const run=(route,code=0,extra={},cwd=root)=>runResult("claude",cwd,{...env,...extra},async e=>{
  if(route!==undefined)e.n1ndRun.route=route;
  return code;
 });
 return {root,run};
};
const routing=root=>netAggregate(netReport(root)).pool.routing;
const dump=root=>{
 const db=new DatabaseSync(join(root,"n1nd-results.sqlite"),{readOnly:true});
 try{
  const out={};
  for(const {name} of db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all())
   out[name]=db.prepare(`SELECT * FROM "${name}"`).all();
  return out;
 }finally{db.close();}
};

test("no-match validation is counted by fixed kind",async()=>{
 const {root,run}=setup();
 await run({reason:"no-match",kind:"validation"});
 const r=routing(root);
 assert.equal(r.byReason["no-match"],1);
 assert.deepEqual(r.noMatch,{unclassified:0,validation:1});
});

test("analysis is a second accepted kind",async()=>{
 const {root,run}=setup();
 await run({reason:"no-match",kind:"validation"});
 await run({reason:"no-match",kind:"analysis"});
 await run({reason:"no-match",kind:"analysis"});
 assert.deepEqual(routing(root).noMatch,{unclassified:0,validation:1,analysis:2});
});

test("unauthorized or missing kind goes to unclassified and no text is stored",async()=>{
 const {root,run}=setup();
 await run({reason:"no-match",kind:"/private/path secret text"});
 await run({reason:"no-match",kind:"output"});
 await run({reason:"no-match",kind:"__proto__"});
 await run({reason:"no-match"});
 await run({reason:"no-match",kind:"validation",note:"/private/path secret text"});
 const r=routing(root);
 assert.equal(r.byReason["no-match"],5);
 assert.deepEqual(r.noMatch,{unclassified:4,validation:1});
 const text=JSON.stringify(dump(root));
 assert.ok(!text.includes("private/path"));
 assert.ok(!text.includes("secret"));
 assert.ok(!text.includes("private-session"));
});

test("lab runs stay out of the aggregate",async()=>{
 const {root,run}=setup();
 await run({reason:"no-match",kind:"validation"});
 const labCwd=mkdtempSync(join(tmpdir(),"n1miss-lab-"));
 await run({reason:"no-match",kind:"validation"},0,{PATHOS_N1ND_ORIGIN:"lab"},labCwd);
 await run({reason:"no-match",kind:"analysis"},0,{PATHOS_N1ND_ORIGIN:"lab"},labCwd);
 const r=routing(root);
 assert.equal(r.byReason["no-match"],1);
 assert.deepEqual(r.noMatch,{unclassified:0,validation:1});
});

test("no-match kinds do not mix with child-args kinds",async()=>{
 const {root,run}=setup();
 await run({reason:"child-args",kind:"output"});
 await run({reason:"no-match",kind:"validation"});
 await run({reason:"local",local:1,remote:0,kind:"validation"});
 const r=routing(root);
 assert.equal(r.childArgs.output,1);
 assert.equal(r.childArgs.validation??0,0);
 assert.equal(r.childArgs.unclassified??0,0);
 assert.deepEqual(r.noMatch,{unclassified:0,validation:1});
 assert.equal(r.byReason["child-args"],1);
 assert.equal(r.byReason["no-match"],1);
 assert.equal(r.byReason.local,1);
});

test("reclassification to local leaves no no-match kind behind",async()=>{
 const {root,run:_}=setup();
 await runResult("claude",root,{PATHOS_MEMORY_HOME:root,PATHOS_N1ND_CLIENT:"codex"},async e=>{
  e.n1ndRun.route={reason:"no-match",kind:"validation"};
  e.n1ndRun.route={reason:"local",local:2,remote:0};
  return 0;
 });
 const r=routing(root);
 assert.equal(r.byReason.local,1);
 assert.equal(r.byReason["no-match"],0);
 assert.deepEqual(r.deliveredLocalItems,{claude:2});
 assert.deepEqual(r.noMatch??{unclassified:0},{unclassified:0});
});
