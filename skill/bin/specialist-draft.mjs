import {createHash} from "node:crypto";
import {resource} from "./specialist-resource.mjs";
import {applyProposal} from "./specialist-proposal.mjs";
import {readProofText} from "./specialist-proof.mjs";
import {verifyPolicy,rejectDraft} from "./specialist-ledger.mjs";

const sha=s=>createHash("sha256").update(s).digest("hex");
function need(ok){if(!ok)throw new Error("Unverified proposal, budget, identity or reservation.");}
const teamOf=row=>JSON.stringify([row.project,row.root,row.workspace]);
const node=(db,id)=>db.prepare("SELECT * FROM nodes WHERE attemptId=?").get(id);

// Only a virtual copy is constructed. No checkout writes, subprocesses or model tools.
export function proposalGuard(db,row,{fence,expected},c){
  need(row.kind==="worker" && c.valid && c.revision===row.checkpoint && /^[0-9a-f]{64}$/.test(expected) && c.proof.sha256!==expected);
  verifyPolicy(db,row);
  const team=teamOf(row);
  const lease=db.prepare("SELECT * FROM leases WHERE team=? AND fence=? AND project=? AND state='held'").get(team,fence,row.project);
  const seat=db.prepare("SELECT * FROM seats WHERE team=? AND area=?").get(team,row.area);
  need(lease && lease.area===row.area && seat?.credential && seat.uid===row.owner && lease.epoch===seat.epoch);
  const paths=JSON.parse(lease.resources);
  need(paths.length===1 && paths[0].path===c.proof.path && resource(row.workspace,c.proof.path).base===paths[0].base);
  const source=readProofText(row.workspace,c.proof);
  const now=Date.now();
  need(sha(source)===c.proof.sha256 && now>=lease.stamp && now<lease.expires);
  return source;
}
function confirm(db,row,{fence,expected},c,delta){
  const permit=db.prepare("SELECT * FROM proposed WHERE fence=?").get(fence);
  need(permit?.attempt===row.attemptId && permit.expected===expected && row.state==="observed" && row.finalState==="DONE" &&
    row.tokens<=row.reserved && row.receipt);
  const before=proposalGuard(db,row,{fence,expected},c);
  const after=applyProposal(before,delta);
  const digest=sha(after);
  return {digest,after,matched:digest===expected};
}
export function saveDraft(db,original,request,c,delta){
  const row=node(db,original.attemptId);
  let checked;
  if(row.tokens>row.reserved)return rejectDraft(db,row,request,"over-budget");
  try{checked=confirm(db,row,request,c,delta);}
  catch{return rejectDraft(db,row,request,"invalid-or-stale");}
  const {digest,matched}=checked;
  if(!matched)return rejectDraft(db,row,request,"digest-mismatch");
  const state=matched?"pending":"rejected";
  db.prepare("INSERT INTO drafts VALUES(?,?,?,?,?,?,?,?,?)").run(row.attemptId,teamOf(row),request.fence,c.proof.sha256,
    digest,delta,request.expected,state,Date.now());
  return {digest,fence:request.fence,state,virtual:true};
}
export function reviewDraft({cmd,db,view,team,fence,mission,digest,inspect}){
  const draft=db.prepare("SELECT * FROM drafts WHERE team=? AND fence=? AND digest=?").get(team,fence,digest);
  need(draft);
  const row=node(db,draft.attempt);
  need(teamOf(row)===team && row.project===view.project && row.root===mission && row.workspace===view.root);
  const result={fence,digest,base:draft.base,state:draft.state,virtual:true,checkoutWritten:false};
  if(cmd==="undo-draft" && draft.state==="reverted")
    return {...result,reused:true};
  let state;
  if(cmd==="undo-draft"){
    need(draft.state==="accepted");
    state="reverted";
  }else{
    const owner=inspect(view,row.area,mission),c=owner.checkpoints[0];
    const seat=db.prepare("SELECT version FROM seats WHERE team=? AND area=?").get(team,row.area);
    need(owner.state==="active" && owner.id===row.owner && owner.version===row.generation && seat?.version===owner.teamVersion &&
      c?.proof?.sha256===draft.base && ["pending","accepted"].includes(draft.state));
    const proof=confirm(db,row,draft,c,draft.delta);
    need(proof.matched && proof.digest===digest);
    if(cmd==="draft")return {...result,preview:proof.after};
    if(cmd==="accept-draft" && draft.state==="accepted")return {...result,reused:true};
    need(cmd==="accept-draft" && draft.state==="pending");
    const conflict=db.prepare("SELECT 1 FROM drafts d JOIN leases l ON d.fence=l.fence WHERE l.project=? AND d.state='accepted' AND json_extract(l.resources,'$[0].key')=? LIMIT 1")
      .get(row.project,resource(row.workspace,c.proof.path).key);
    if(conflict)throw new Error("Another virtual acceptance exists for this path. Review and undo it first.");
    state="accepted";
  }
  need(db.prepare("UPDATE drafts SET state=? WHERE fence=? AND state=?").run(state,fence,draft.state).changes===1);
  db.prepare("INSERT INTO audit(project,node,action,at) VALUES(?,?,?,?)").run(row.project,row.id,"virtual-"+state,Date.now());
  return {...result,state};
}
