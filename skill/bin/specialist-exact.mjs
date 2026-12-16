import {createHash} from "node:crypto";
import {readReceipt} from "./specialist-receipt.mjs";
import {verifyPolicy} from "./specialist-ledger.mjs";

const sha=text=>createHash("sha256").update(text,"utf8").digest("hex");
const digest=s=>typeof s==="string" && /^[0-9a-f]{64}$/.test(s);
const key=row=>"exact:"+row.attemptId;
function need(ok){
  if(!ok)throw Error("Invalid, missing or stale exact-read contract. Check the reserved worker, question, proof and delegator.");
}
// A private audit namespace, separate from public ledger events. No raw question or answer.
function records(db,row){
  return db.prepare("SELECT action FROM audit WHERE project=? AND node=? ORDER BY seq LIMIT 3")
    .all(row.project,key(row)).map(r=>JSON.parse(r.action));
}
function append(db,row,value){
  db.prepare("INSERT INTO audit(project,node,action,at) VALUES(?,?,?,?)")
    .run(row.project,key(row),JSON.stringify(value),Date.now());
}
function authority(db,row,contract,person){
  const team=JSON.stringify([row.project,row.root,row.workspace]);
  const lead=db.prepare("SELECT epoch,credential FROM seats WHERE team=? AND area='delegator'").get(team);
  const cp=person.checkpoints[0];
  need(row.kind==="worker" && lead?.credential && lead.epoch===contract.epoch &&
    contract.v===1 && digest(contract.question) && digest(contract.expected) &&
    person.state==="active" && person.id===row.owner && person.version===row.generation &&
    cp?.valid && cp.revision===row.checkpoint && cp.proof.sha256===contract.proof &&
    contract.scope===scope(row));
  verifyPolicy(db,row);
}
const scope=row=>sha(JSON.stringify([row.project,row.root,row.workspace,row.id,row.attemptId,
  row.checkpoint,row.generation,row.owner,row.area,row.policy]));

export function checkExact(db,row,question,refresh,proposal=false,route="local",resume=false){
  const list=records(db,row);
  if(!list.length)return;
  const [contract]=list;
  need(!proposal && (contract.route==="either" || contract.route===route) && (!resume || !contract.fresh) && contract.question===sha(question.trim()));
  authority(db,row,contract,refresh());
  return contract;
}
function report(db,row,contract,result){
  need(result && digest(result.actual) && digest(result.receipt) && result.receipt===row.receipt &&
    result.contract===sha(JSON.stringify(contract)));
  const local=row.finalState==="LOCAL_READ";
  const interval=local?null:db.prepare("SELECT ordinal FROM intervals WHERE attempt=?").get(row.attemptId)?.ordinal;
  need((local || Number.isSafeInteger(interval) && interval>0) &&
    (contract.route==="either" || contract.route===(local?"local":"remote")) &&
    (!contract.fresh || interval===1));
  return {route:local?"local":"remote",interval,status:result.actual===contract.expected?"accepted":"rejected",scope:"read-only",
    attemptId:row.attemptId,checkpoint:row.checkpoint,proofSha256:contract.proof,
    questionSha256:contract.question,answerSha256:result.actual,receipt:result.receipt};
}
function settled(db,row,home){
  need(row.tokens!==null && row.tokens<=row.reserved && digest(row.receipt));
  if(row.finalState==="LOCAL_READ"){
    need(row.state==="done" && row.tokens===0 && row.costUsd===0 && !row.registrationId);
    return;
  }
  need(row.state==="observed" && row.finalState==="DONE");
  const point=db.prepare("SELECT sid FROM intervals WHERE attempt=?").get(row.attemptId);
  const receipt=readReceipt(home,{...row,id:row.externalId,sessionId:point?.sid});
  need(receipt && receipt.sha256===row.receipt && receipt.finalState==="DONE" &&
    receipt.tokens===row.tokens && receipt.costUsd===row.costUsd);
}
export function settleExact(db,home,reservation,contract,refresh,answer){
  if(!contract)return;
  const row=db.prepare("SELECT * FROM nodes WHERE attemptId=?").get(reservation.attemptId);
  authority(db,row,contract,refresh());
  settled(db,row,home);
  const list=records(db,row);
  need(list.length>=1 && list.length<=2 && JSON.stringify(list[0])===JSON.stringify(contract));
  const result={actual:sha(answer.trim()),receipt:row.receipt,contract:sha(JSON.stringify(contract))};
  if(list.length===1){
    append(db,row,result);
    db.prepare("INSERT INTO audit(project,node,action,at) VALUES(?,?,?,?)")
      .run(row.project,row.id,result.actual===contract.expected?"exact-match":"exact-mismatch",Date.now());
  }else need(JSON.stringify(result)===JSON.stringify(list[1]));
  return report(db,row,contract,result);
}
export function exactCommand({db,home,view,inspect,actor,cmd,name,f}){
  need(actor.area==="delegator" && f.attempt);
  const row=db.prepare("SELECT * FROM nodes WHERE project=? AND id=? AND attemptId=? AND root=? AND workspace=?")
    .get(view.project,name,f.attempt,f.mission,view.root);
  need(row && row.kind==="worker");
  const person=inspect(view,row.area,row.root);
  const list=records(db,row);
  if(cmd==="expect"){
    need(row.state==="reserved" && !row.registrationId && list.length<=1);
    const route=f.route??"either",fresh=f["fresh-session"]===true;
    need(["local","remote","either"].includes(route) && (!fresh || route==="remote"));
    const contract={v:1,route,fresh,epoch:actor.epoch,scope:scope(row),proof:person.checkpoints[0]?.proof?.sha256,
      question:f["question-sha256"],expected:f["answer-sha256"]};
    authority(db,row,contract,person);
    if(list.length)need(JSON.stringify(list[0])===JSON.stringify(contract));
    else append(db,row,contract);
    return {status:"bound",attemptId:row.attemptId,checkpoint:row.checkpoint,reused:!!list.length};
  }
  need(cmd==="verify-read" && list.length===2);
  authority(db,row,list[0],person);
  settled(db,row,home);
  return report(db,row,...list);
}
