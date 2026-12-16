import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,realpathSync,readFileSync,writeFileSync,mkdirSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {DatabaseSync} from "node:sqlite";
import {recoverAbsent,transaction,configure,reserve,beginSend,cancel,ledger,reconcile} from "../bin/specialist-ledger.mjs";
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
  db.exec("PRAGMA user_version=2");db.close();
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
