import {artifact} from "../bin/specialist-artifact.mjs";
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
  const home=realpathSync.native(mkdtempSync(join(tmpdir(),"lab-objects-")));
  const review=cmd=>tx(db=>(["draft","accept-draft"].includes(cmd)?reviewDraft:artifact)({db,cmd,home,team,fence:1,mission:"m",view:{project:"p",root:workspace},digest,
    inspect:()=>({state:"active",id:"owner",version:2,teamVersion:2,checkpoints:[c]})}));
  const finish=()=>tx(db=>finishLocal(db,{...base,id:"main",attemptId:db.prepare("SELECT attemptId FROM nodes WHERE id='main'").get().attemptId}));
  return {save,review,tx,file,finish,home};
}

test("only approved text reaches separate storage, single version survives replay and rollback",()=>{
  const {save,review,file,home}=setup();
  save();
  assert.throws(()=>review("stage-draft"));
  review("accept-draft");
  assert.throws(()=>review("show-draft"));
  const first=review("stage-draft");
  assert.ok(first.active.startsWith(home));
  assert.equal(readFileSync(first.active,"utf8"),"B");
  assert.equal(review("stage-draft").active,first.active);
  const restored=review("undo-draft");
  assert.equal(restored.version,2);
  assert.equal(readFileSync(restored.active,"utf8"),"A");
  assert.equal(review("undo-draft").reused,true);
  assert.equal(review("show-draft").active,restored.active);
  assert.equal(readFileSync(file,"utf8"),"A");
  assert.equal(readFileSync(first.active,"utf8"),"B");
});
test("recheck drift, expiry and revoked specialist before returning a materialized candidate",()=>{
  for(const event of ["seat","expires","source","artifact","catalog","missing"]){
    const {save,review,file,tx}=setup();
    save();review("accept-draft");
    const active=review("stage-draft");
    if(event==="seat")tx(db=>db.exec("UPDATE seats SET credential=NULL"));
    if(event==="expires")tx(db=>db.exec("UPDATE leases SET expires=0"));
    if(event==="source")writeFileSync(file,"drift");
    if(event==="artifact")writeFileSync(active.active,"tampered");
    if(event==="catalog")tx(db=>db.exec("UPDATE artifacts SET catalog='replaced'"));
    if(event==="missing")tx(db=>db.exec("UPDATE artifacts SET key='00000000-0000-0000-0000-000000000000'"));
    assert.throws(()=>review("show-draft"));
    const undo=review("undo-draft");
    assert.equal(undo.version,2);
    assert.equal(undo.state,"reverted");
    if(["missing","catalog","artifact"].includes(event)){
      assert.equal(undo.labIntact,false);
      assert.equal(undo.active,null);
    }
    assert.equal(tx(db=>db.prepare("SELECT count(*) AS n FROM drafts WHERE state='accepted'").get().n),0);
  }
});
