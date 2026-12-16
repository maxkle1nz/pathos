import {checkExact,settleExact} from "./specialist-exact.mjs";
import {createHash} from "node:crypto";
import {catalogRequest} from "./n1nd.mjs";
import {composeBrief} from "./n1nd-brief.mjs";
import {transaction,verifyPolicy,checkAncestors} from "./specialist-ledger.mjs";

const hash=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
function need(ok){if(!ok)throw Error("Specialist local read refused. Refresh proof, budget and assignment.");}
export function localRead({home,base,question,refresh,env=process.env}){
  if(env.PATHOS_N1ND_AUTO==="0")return;
  const spec=catalogRequest(question);
  if(!spec||spec.files?.length!==1||!["Compute SHA-256","Count bytes","Count lines","List JSON keys","Count LF bytes"].includes(spec.goal))return;
  const file=spec.files[0];
  function validate(row){
    const s=refresh(),c=s.checkpoints[0];
    need(s.state==="active" && s.id===row.owner && s.version===row.generation &&
      c?.valid && c.revision===row.checkpoint && c.proof.path===file);
    return c.proof;
  }
  return transaction(home,db=>{
    const row=db.prepare("SELECT * FROM nodes WHERE project=? AND id=?").get(base.project,base.id);
    need(row && row.root===base.root && row.workspace===base.workspace && row.area===base.area &&
      row.attemptId===base.attemptId && row.kind==="worker");
    const proof=validate(row);
    const contract=checkExact(db,row,question,refresh);
    const {answer,receipt}=composeBrief(row.workspace,spec);
    need(receipt.route==="local" && receipt.refs.length===1 && receipt.refs[0].path===file &&
      receipt.refs[0].sha256===proof.sha256 && receipt.answerSha256===hash(answer) && Object.hasOwn(answer,file));
    const digest=hash([row.attemptId,row.checkpoint,question,receipt]);
    const reused=row.finalState==="LOCAL_READ";
    if(reused)need(row.receipt===digest);
    else{
      need(row.state==="reserved" && !row.registrationId);
      verifyPolicy(db,row);
      const top=db.prepare("SELECT id FROM nodes WHERE project=? AND root=? AND parent IS NULL AND state!='cancelled'").get(row.project,row.root);
      checkAncestors(db,{...row,rootId:top?.id});
      need(validate(row).sha256===proof.sha256);
      need(db.prepare("UPDATE nodes SET state='done',tokens=0,costUsd=0,receipt=?,finalState='LOCAL_READ' WHERE attemptId=? AND state='reserved'")
        .run(digest,row.attemptId).changes===1);
      db.prepare("INSERT INTO audit(project,node,action,at) VALUES(?,?,?,?)").run(row.project,row.id,"n1nd-"+receipt.operation,Date.now());
    }
    const acceptance=settleExact(db,home,row,contract,refresh,JSON.stringify(answer[file]));
    return {...(acceptance?{acceptance}:{}),project:row.project,mission:row.root,node:row.id,local:true,reused,answer:JSON.stringify(answer[file]),
      tokens:0,costUsd:0,receipt:digest,verification:receipt,accepted:false};
  });
}
