import test from "node:test";
import assert from "node:assert/strict";
import {readdirSync,mkdtempSync,realpathSync,readFileSync,writeFileSync,mkdirSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {DatabaseSync} from "node:sqlite";
import {quarantine,beginRead,recoverAbsent,transaction,configure,reserve,beginSend,cancel,ledger,reconcile} from "../bin/specialist-ledger.mjs";
const prep=x=>({automaticPool:true,id:"pool-claude-abc-0123456789ab",agent:{client:x.client},model:x.model,
  workspace:x.workspace,account:{name:x.account,paid:false},registrationId:"12345678-1234-1234-1234-123456789abc"});
const fixture=()=>{
  const home=realpathSync.native(mkdtempSync(join(tmpdir(),"specialist-64-")));
  const tx=fn=>transaction(home,fn);
  const x={project:"test",root:"scope/now",id:"main",kind:"coordinator",area:"bots",owner:"uuid",generation:1,
    checkpoint:"revision",workspace:home,client:"claude",account:"b",model:"sonnet",reserved:100};
  for(const scope of ["project","account","root"])tx(db=>configure(db,{...x,scope,version:0,tokens:300,calls:3}));
  const top=tx(db=>reserve(db,x));
  const child={...x,id:"work",kind:"worker",parent:x.id};
  const tree=()=>tx(db=>ledger(db,x.project,x.root));
  return {home,tx,x:{...x,attemptId:top.attemptId},child,top,tree};
};
test("frozen plan, budget and immutable parentage",()=>{
  const {tx,x,child,top,tree}=fixture();
  assert.equal(tx(db=>reserve(db,x)).attemptId,top.attemptId);
  assert.throws(()=>tx(db=>reserve(db,{...x,reserved:1})),/reused/);
  assert.throws(()=>tx(db=>reserve(db,{...child,parent:"work"})),/ancestor/);
  assert.throws(()=>tx(db=>reserve(db,{...child,reserved:201})),/exhausted/);
  const worker=tx(db=>reserve(db,child));
  assert.throws(()=>tx(db=>reserve(db,{...child,id:"nested",parent:"work"})),/ancestor/);
  assert.throws(()=>tx(db=>cancel(db,x)),/children/);
  assert.equal(tree().summary.reserved,200);
  tx(db=>cancel(db,{...child,attemptId:worker.attemptId}));
  tx(db=>cancel(db,x));
  assert.equal(tree().summary.tokens,0);
  assert.throws(()=>tx(db=>reserve(db,{...child,id:"late"})),/Unknown root/);
});
test("one dispatch, ambiguous crash, repeated reconciliation, no refund",()=>{
  const {tx,x,home,tree,top}=fixture();
  assert.throws(()=>tx(db=>beginSend(db,{...x,generation:2})),/Stale/);
  assert.equal(tx(db=>beginSend(db,x,prep(x))),prep(x).id);
  assert.throws(()=>tx(db=>beginSend(db,x)),/permit/);
  assert.equal(reconcile(home,x).state,"unknown");
  assert.equal(reconcile(home,x).state,"unknown");
  assert.throws(()=>tx(db=>cancel(db,x)),/Reconcile/);
  assert.equal(tree().summary.tokens,null);
  assert.equal(tree().summary.reserved,100);
  assert.deepEqual(tree().events.map(e=>e.action),["reserved","sending","unknown"]);
});
test("policy change freezes reserved work, rollback leaves no orphan or charge",()=>{
  const {tx,x,child,tree}=fixture();
  assert.throws(()=>tx(db=>{reserve(db,child);throw new Error("crash");}),/crash/);
  assert.equal(tree().nodes.length,1);
  tx(db=>configure(db,{...x,scope:"project",version:1,tokens:300,calls:3}));
  assert.throws(()=>tx(db=>beginSend(db,x)),/Policy changed/);
  assert.throws(()=>tx(db=>configure(db,{...x,scope:"project",version:1,tokens:300,calls:3})),/version/);
});
test("offline schema backup restore, fail closed on future version",()=>{
  const {home,tree,x}=fixture();
  const copy=join(home,"backup");
  mkdirSync(copy);
  const name="specialist.sqlite";
  writeFileSync(join(copy,name),readFileSync(join(home,name)));
  assert.deepEqual(transaction(copy,db=>ledger(db,x.project,x.root),true),tree());
  const db=new DatabaseSync(join(copy,name));
  db.exec("PRAGMA user_version=6");db.close();
  assert.throws(()=>transaction(copy,()=>{}),/migration/);
});

test("cancelled root replaced, policy audit, dotted model, operator recovery",()=>{
  const {tx,x,home,tree}=fixture();
  tx(db=>beginSend(db,x,prep(x)));
  reconcile(home,x);
  const recovery={...x,registrationId:prep(x).registrationId};
  assert.throws(()=>tx(db=>recoverAbsent(db,home,recovery)),/confirmation/);
  tx(db=>recoverAbsent(db,home,{...recovery,confirm:"verified-no-effect"}));
  tx(db=>reserve(db,{...x,id:"again",model:"gpt-6.3-astra"}));
  assert.equal(tree().activeRoot,"again");
  assert.equal(tree().policyEvents.length,3);
  assert.equal(tree().summary.reserved,100);
});
test("rollback on first mutation leaves readable empty ledger",()=>{
  const home=realpathSync.native(mkdtempSync(join(tmpdir(),"rollback64-")));
  assert.throws(()=>transaction(home,()=>{throw Error("fail");}),/fail/);
  assert.equal(transaction(home,()=>true,true),null);
});

test("upgrade preserves v1 records and makes a restorable offline backup",()=>{
  const {home,tree,tx}=fixture();
  const file=join(home,"specialist.sqlite");
  const before=tree();
  const db=new DatabaseSync(file);
  db.exec("DROP TABLE artifacts; DROP TABLE proposed; DROP TABLE drafts; DROP TABLE events; DROP TABLE leases; DROP TABLE seats; DROP TABLE intervals;PRAGMA user_version=1");db.close();
  assert.throws(()=>tx(()=>{throw Error("rollback");}),/rollback/);
  tx(db=>assert.equal(db.prepare("PRAGMA user_version").get().user_version,5));
  assert.deepEqual(tree(),before);
  const names=readdirSync(home).filter(n=>n.endsWith(".bak"));
  assert.equal(names.length,1);
  const copy=join(home,"old");
  mkdirSync(copy);
  writeFileSync(join(copy,"specialist.sqlite"),readFileSync(join(home,names[0])));
  assert.deepEqual(transaction(copy,db=>ledger(db,"test","scope/now"),true),before);
});
test("late and duplicate session acquisition cannot commit a second dispatch",()=>{
  const {x,tx,child,tree}=fixture();
  const session={sid:"sid",prior:null,ordinal:1,scope:"ctx"};
  const q=tx(db=>reserve(db,child));
  tx(db=>beginRead(db,{...child,attemptId:q.attemptId},prep(child),session));
  const another={...prep(x),registrationId:"12345678-1234-1234-1234-123456789abd",id:"pool-claude-def-0123456789ab"};
  assert.throws(()=>tx(db=>beginRead(db,x,another,session)),/Session exists/);
  assert.throws(()=>tx(db=>beginRead(db,x,another,{...session,ordinal:2})),/busy/);
  assert.equal(tree().nodes.find(n=>n.id==="main").state,"reserved");
});

test("quarantine frees the holder but retains the debit and refuses reuse",()=>{
  const {tx,x,tree,home}=fixture();
  const p=prep(x);
  tx(db=>beginRead(db,x,p,{sid:"session",ordinal:1,prior:null,scope:"test"}));
  reconcile(home,x);
  assert.throws(()=>tx(db=>quarantine(db,x)),/debit/);
  tx(db=>quarantine(db,{...x,registrationId:p.registrationId,confirm:"hold-full-debit"}));
  assert.equal(tree().summary.reserved,100);
  assert.equal(tree().summary.tokens,null);
  assert.equal(tree().nodes[0].finalState,"UNVERIFIED");
  assert.throws(()=>tx(db=>beginSend(db,x,p)),/permit/);
});
test("v2 migration keeps measured interval data and recoverable backup",()=>{
  const {home,tree,tx,top}=fixture();
  tx(db=>db.prepare("INSERT INTO intervals(attempt,sid,ordinal,scope,context) VALUES(?,?,?,?,?)").run(top.attemptId,"demo",1,"area",41));
  const before=tree();
  const db=new DatabaseSync(join(home,"specialist.sqlite"));
  db.exec("DROP TABLE artifacts; DROP TABLE proposed; DROP TABLE drafts; DROP TABLE events; DROP TABLE leases; DROP TABLE seats; PRAGMA user_version=2");
  db.close();
  assert.deepEqual(transaction(home,db=>ledger(db,"test","scope/now"),true),before);
  assert.deepEqual(tree(),before);
  const saved=readdirSync(home).find(n=>n.startsWith("specialist.sqlite.v2-"));
  const backup=new DatabaseSync(join(home,saved),{readOnly:true});
  assert.equal(backup.prepare("SELECT context FROM intervals").get().context,41);
  assert.equal(backup.prepare("PRAGMA user_version").get().user_version,2);
  backup.close();
});
