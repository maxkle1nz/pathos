import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,realpathSync,writeFileSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {transaction,configure,reserve,finishLocal} from "../bin/specialist-ledger.mjs";
import {snapshotProof} from "../bin/specialist-proof.mjs";
import {resource} from "../bin/specialist-resource.mjs";
import {saveDraft,reviewDraft} from "../bin/specialist-draft.mjs";

function setup(){
  const workspace=realpathSync.native(mkdtempSync(join(tmpdir(),"draft-")));
  const path="demo.txt",file=join(workspace,path);
  writeFileSync(file,"A");
  const proof=snapshotProof(workspace,path);
  const c={proof,valid:true,revision:"rev"};
  const tx=f=>transaction(workspace,f);
  const base={project:"p",workspace,root:"m",area:"bot",owner:"owner",generation:2,checkpoint:"rev",client:"claude",
    account:"b",model:"sonnet",reserved:50};
  const team=JSON.stringify(["p","m",workspace]);
  const digest=createHash("sha256").update("B").digest("hex");
  const request={fence:1,expected:digest};
  const row=tx(db=>{
    for(const scope of ["account","root","project"])configure(db,{...base,scope,version:0,tokens:500,calls:5});
    reserve(db,{...base,id:"main",kind:"coordinator"});
    const child=reserve(db,{...base,id:"work",kind:"worker",parent:"main"});
    db.prepare("UPDATE nodes SET state='observed',finalState='DONE',tokens=20,receipt='sample' WHERE id='work'").run();
    db.prepare("INSERT INTO seats VALUES(?,?,?,?,?,?)").run(team,"bot","owner",2,1,"fixture");
    db.prepare("INSERT INTO leases VALUES(1,'p',?,'bot',1,?,?,?,'held')").run(team,JSON.stringify([resource(workspace,path)]),Date.now(),Date.now()+60000);
    db.prepare("INSERT INTO proposed VALUES(1,?,?)").run(child.attemptId,digest);
    return child;
  });
  const save=(after="B")=>tx(db=>saveDraft(db,row,request,c,JSON.stringify({before:"A",after})));
  const review=cmd=>tx(db=>reviewDraft({db,cmd,team,fence:1,mission:"m",view:{project:"p",root:workspace},digest,
    inspect:()=>({state:"active",id:"owner",version:2,teamVersion:2,checkpoints:[c]})}));
  const finish=()=>tx(db=>finishLocal(db,{...base,id:"main",attemptId:db.prepare("SELECT attemptId FROM nodes WHERE id='main'").get().attemptId}));
  return {save,review,tx,file,finish};
}
test("virtual decisions survive restart, no checkout writes",()=>{
  const {save,review,file}=setup();
  assert.equal(save().state,"pending");
  assert.equal(review("draft").preview,"B");
  assert.equal(review("accept-draft").state,"accepted");
  assert.ok(review("accept-draft").reused);
  assert.equal(review("undo-draft").state,"reverted");
  assert.throws(()=>review("accept-draft"));
  assert.equal(readFileSync(file,"utf8"),"A");
});
test("unexpected digest, drift, expiry, overrun or revoked seat cannot be accepted",()=>{
  const wrong=setup();
  assert.equal(wrong.save("C").state,"rejected");
  assert.throws(()=>wrong.review("accept-draft"));
  for(const sql of ["UPDATE nodes SET tokens=60","UPDATE seats SET epoch=2","UPDATE leases SET expires=0","UPDATE caps SET version=version+1",null]){
    const {save,review,tx,file}=setup();
    save();
    if(sql)tx(db=>db.exec(sql));else writeFileSync(file,"D");
    assert.throws(()=>review("accept-draft"));
  }
});
test("bad answers and overruns are terminal, no coordinator call charged",()=>{
  for(const over of [true,false]){
    const {save,tx,finish}=setup();
    if(over)tx(db=>db.exec("UPDATE nodes SET tokens=100 WHERE id='work'"));
    assert.equal(save("").reason,over?"over-budget":"invalid-or-stale");
    assert.equal(tx(db=>db.prepare("SELECT state FROM drafts").get().state),"rejected");
    assert.equal(finish().tokens,0);
  }
});
test("an existing virtual acceptance blocks another fence for the same project resource",()=>{
  const {save,review,tx}=setup();
  save();
  tx(db=>db.exec("INSERT INTO nodes SELECT project,root,'other',parent,kind,area,owner,generation,checkpoint,workspace,client,account,model,policy,request,'other','other',state,reserved,NULL,NULL,NULL,tokens,costUsd,finalState FROM nodes WHERE id='work';"+
    "INSERT INTO leases SELECT 2,project,team,area,epoch,resources,stamp,expires,'released' FROM leases;"+
    "INSERT INTO drafts SELECT 'other',team,2,base,digest,delta,expected,'accepted',stamp FROM drafts"));
  assert.throws(()=>review("accept-draft"),/Another virtual/);
});
