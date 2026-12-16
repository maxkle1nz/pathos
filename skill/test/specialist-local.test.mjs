import assert from "node:assert/strict";
import test from "node:test";
import {mkdtempSync,realpathSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {configure,transaction,reserve,ledger,finishLocal,reconcile} from "../bin/specialist-ledger.mjs";
import {snapshotProof} from "../bin/specialist-proof.mjs";
import {localRead} from "../bin/specialist-local.mjs";

function fixture(){
  const home=realpathSync.native(mkdtempSync(join(tmpdir(),"local-read-")));
  const file=join(home,"data.txt");
  writeFileSync(file,"one\ntwo");
  const proof=snapshotProof(home,"data.txt");
  const tx=fn=>transaction(home,fn);
  const x={project:"demo",root:"job",kind:"coordinator",area:"audit",owner:"owner",generation:2,checkpoint:"rev",
    id:"coord",workspace:home,client:"claude",account:"b",model:"sonnet",reserved:50};
  for(const scope of ["account","project","root"])tx(db=>configure(db,{...x,scope,version:0,tokens:100,calls:2}));
  const top=tx(db=>reserve(db,x));
  const worker=id=>tx(db=>reserve(db,{...x,id,parent:"coord",kind:"worker"}));
  const row=worker("read");
  const data={home,base:{...row,workspace:home},env:{},question:"Count lines in data.txt",refresh:()=>({
    state:"active",version:2,id:x.owner,checkpoints:[{revision:"rev",valid:true,proof}]})};
  return {file,data,worker,top,x,tx,tree:()=>tx(db=>ledger(db,x.project,x.root))};
}

test("L1GHT exact read is attributable, replay-safe and leaves capacity for actual dispatch",()=>{
  const {data,worker,tree}=fixture();
  const answer=localRead(data);
  assert.equal(answer.answer,"2");
  assert.equal(answer.verification.operation,"lines/v1");
  assert.equal(answer.tokens,0);
  assert.equal(localRead(data).reused,true);
  assert.throws(()=>localRead({...data,question:"Compute SHA-256 of data.txt"}));
  assert.equal(tree().events.filter(e=>e.action==="n1nd-lines/v1").length,1);
  assert.equal(worker("extra").state,"reserved");
});
test("refuse drift, revoked owner, other paths and other attempts without using the reservation",()=>{
  const {data,file,tree}=fixture();
  for(const override of [{question:"Count lines in other.txt"},{base:{...data.base,attemptId:"bad"}},
    {refresh:()=>({...data.refresh(),state:"sleeping"})}])assert.throws(()=>localRead({...data,...override}));
  assert.equal(localRead({...data,env:{PATHOS_N1ND_AUTO:"0"}}),undefined);
  assert.equal(localRead({...data,question:"Count lines in data.txt then publish"}),undefined);
  writeFileSync(file,"new");
  assert.throws(()=>localRead(data));
  assert.equal(tree().nodes[1].state,"reserved");
});

test("local-only coordinator and worker reconcile twice without consuming future model calls",()=>{
  const {data,top,x,tx,tree}=fixture();
  localRead(data);
  const coord={...x,attemptId:top.attemptId};
  tx(db=>finishLocal(db,coord));
  const before=tree();
  for(const row of [data.base,coord]){
    assert.deepEqual(reconcile(data.home,row),reconcile(data.home,row));
    assert.throws(()=>reconcile(data.home,{...row,sessionId:"fake"}));
  }
  assert.deepEqual(tree(),before);
  tx(db=>configure(db,{...x,root:"new",scope:"root",version:0,tokens:100,calls:2}));
  for(const id of ["next","another"])tx(db=>reserve(db,{...x,id,root:"new",...(id==="next"?{}:{kind:"worker",parent:"next"})}));
});
