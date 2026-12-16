import {transaction,ledger,booked} from "./specialist-ledger.mjs";

function snapshot(db,project,root,workspace,now){
  const l=ledger(db,project,root);
  const schema=db.prepare("PRAGMA user_version").get().user_version;
  if(schema<3)throw Error("Team data unavailable on this schema. Review migration first.");
  if(db.prepare("SELECT 1 FROM nodes WHERE project=? AND root=? AND workspace<>?").get(project,root,workspace))
    throw Error("Mission belongs to another workspace.");
  const origins=new Set();
  const nodes=(l?.nodes??[]).map(n=>{
    const {id,area,kind,client,account,model,state,finalState,tokens,costUsd,context,compacted}=n;
    const row=db.prepare("SELECT action FROM audit WHERE project=? AND node=? ORDER BY seq LIMIT 1").get(project,"source:"+n.attemptId);
    const origin=["lab","proof","work"].includes(row?.action)?row.action:"unclassified";
    origins.add(origin);
    return {id,area,kind,client,account,model,state,finalState,tokens,costUsd,context,compacted,draft:n.draft?.state??null,origin};
  });
  const limits=[];
  function add(scope,where,...args){
    const cap=db.prepare("SELECT * FROM caps WHERE scope=?").get(scope);
    if(!cap)return;
    const used=booked(db,where,...args);
    limits.push({scope,tokens:cap.tokens,calls:cap.calls,usedTokens:used.tokens,usedCalls:used.calls});
  }
  add("project:"+project,"project=?",project);
  add("root:"+project+":"+root,"project=? AND root=?",project,root);
  for(const account of new Set(nodes.map(n=>n.client+":"+n.account)))
    add("account:"+account,"client=? AND account=?",...account.split(":"));
  const team=JSON.stringify([project,root,workspace]);
  const pending="state IN ('received','read','claimed')";
  const count=(table,where,...args)=>db.prepare("SELECT count(*) AS n FROM "+table+" WHERE team=? AND ("+where+")").get(team,...args).n;
  return {nodes,limits,unsettledReads:l?.events.filter(e=>e.action==="exact-unsettled").length??0,localReads:nodes.filter(n=>n.state==="done"&&n.finalState==="LOCAL_READ").length,
    origins:[...origins],lab:origins.has("lab")||origins.has("proof"),
    pendingMessages:count("events",pending+" AND stamp<=? AND expires>?",now,now),
    alerts:count("events","state IN ('cycle','stale','escalated') OR ("+pending+" AND (stamp>? OR expires<=?))",now,now),
    openClaims:count("leases","state!='released'"),
    frozenClaims:count("leases","state='frozen' OR (state='held' AND (stamp>? OR expires<=?))",now,now),
    summary:l?.summary};
}
export function overview(home,view,mission,specialists){
  const now=Date.now();
  const areas=specialists.filter(s=>!s.mission||s.mission===mission).map(s=>({
    area:s.area,state:s.blocked?"blocked":s.state,version:s.version??null,
    proof:s.blocked?"blocked":!s.checkpoints.length?"missing":s.checkpoints[0].valid?"valid":"stale",
  }));
  const state=transaction(home,db=>snapshot(db,view.project,mission,view.root,now),true);
  return {project:view.project,mission,asOf:new Date(now).toISOString(),areas,localReads:0,
    nodes:[],limits:[],unsettledReads:0,pendingMessages:0,alerts:0,openClaims:0,frozenClaims:0,origins:[],lab:false,
    ...state,summary:state?.summary??{knownTokens:0,knownUsd:0,reserved:0,missingTokens:0,missingUsd:0,complete:false},
    netSavings:null,spontaneous:null};
}
