import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,realpathSync,existsSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {transaction,configure,reserve} from "../bin/specialist-ledger.mjs";
import {overview} from "../bin/specialist-overview.mjs";

test("private overview isolates queues, secrets, expired messages and booked amounts",()=>{
  const home=realpathSync.native(mkdtempSync(join(tmpdir(),"summary-")));
  const view={project:"p",root:home};
  const show=()=>overview(home,view,"m",[{area:"test",state:"active",version:2,checkpoints:[{valid:false}]}]);
  assert.equal(show().summary.complete,false);
  assert.equal(existsSync(join(home,"specialist.sqlite")),false);
  transaction(home,db=>{
    const x={project:"p",root:"m",id:"c",parent:null,kind:"coordinator",area:"test",owner:"uid",generation:2,checkpoint:"rev",
      workspace:home,client:"claude",account:"b",model:"sonnet",reserved:80};
    for(const scope of ["project","account","root"])configure(db,{...x,scope,tokens:500,calls:5,version:0});
    reserve(db,x);
    for(const root of ["m","other"]){
      const team=JSON.stringify(["p",root,home]);
      db.prepare("INSERT INTO events(team,body,stamp,expires,state) VALUES(?,'private-sentinel',1,2,'received')").run(team);
      db.prepare("INSERT INTO leases(project,team,state,stamp,expires) VALUES('p',?,'held',1,2)").run(team);
    }
  });
  const o=show();
  assert.equal(o.alerts,1);assert.equal(o.pendingMessages,0);
  assert.equal(o.frozenClaims,1);assert.equal(o.openClaims,1);
  assert.equal(o.areas[0].proof,"stale");assert.equal(o.spontaneous,null);
  assert.equal(o.summary.reserved,80);assert.equal(o.summary.missingTokens,1);
  assert.equal(o.origins[0],"unclassified");
  assert.equal(o.limits.length,3);assert.ok(o.limits.every(l=>l.usedTokens===80 && l.usedCalls===1));
  assert.ok(!JSON.stringify(o).includes("private-sentinel"));
  assert.throws(()=>overview(home,{...view,root:"other"},"m",[]));
});
