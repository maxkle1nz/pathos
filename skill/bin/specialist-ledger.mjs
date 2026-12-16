import {DatabaseSync} from "node:sqlite";
import {readFileSync,lstatSync,realpathSync,readdirSync,copyFileSync,chmodSync,constants} from "node:fs";
import {join,resolve} from "node:path";
import {createHash,randomUUID} from "node:crypto";
import {summarizeTree} from "./specialist-tree.mjs";
import {missionAccount,resumeState} from "./mission-measurement.mjs";
import {claudePoint,verifyInterval} from "./specialist-delta.mjs";
import {readReceipt} from "./specialist-receipt.mjs";

function need(ok,reason){if(!ok)throw new Error(reason);}
function count(n){need(Number.isSafeInteger(n)&&n>0&&n<=1e9,"Invalid positive budget.");return n;}
const key=s=>typeof s==="string" && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(s);
const stable=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const continuity = [
  "CREATE TABLE intervals (attempt TEXT PRIMARY KEY REFERENCES nodes(attemptId),sid TEXT NOT NULL,ordinal INTEGER NOT NULL,"+
    "scope TEXT NOT NULL,prior TEXT,point TEXT,context INTEGER,compacted INTEGER NOT NULL DEFAULT 0,UNIQUE(sid,ordinal))",
  "CREATE UNIQUE INDEX sessionLease ON intervals(sid) WHERE point IS NULL",
  "PRAGMA user_version=2",
].join(";\n");
const teamSchema = [
  "CREATE TABLE seats (team TEXT,area TEXT,uid TEXT,version INTEGER,epoch INTEGER,credential TEXT UNIQUE, PRIMARY KEY(team,area))",
  "CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT,team TEXT,sender TEXT,recipient TEXT,origin INTEGER,destination INTEGER,"+
    "op TEXT,kind TEXT,body TEXT,reply INTEGER,thread INTEGER,stamp INTEGER,expires INTEGER,state TEXT,priority INTEGER, UNIQUE(team,sender,op))",
  "CREATE INDEX pendingMail ON events(team,state,seq)",
  "CREATE TABLE leases (fence INTEGER PRIMARY KEY AUTOINCREMENT,project TEXT,team TEXT,area TEXT,epoch INTEGER,resources TEXT,stamp INTEGER,expires INTEGER,state TEXT)",
  "CREATE INDEX projectClaims ON leases(project,state)",
  "PRAGMA user_version=3",
].join(";\n");
const draftSchema = [
  "CREATE TABLE proposed (fence INTEGER PRIMARY KEY REFERENCES leases(fence),attempt TEXT UNIQUE NOT NULL REFERENCES nodes(attemptId),expected TEXT NOT NULL)",
  "CREATE TABLE drafts (attempt TEXT PRIMARY KEY REFERENCES nodes(attemptId),team TEXT NOT NULL,fence INTEGER NOT NULL UNIQUE REFERENCES leases(fence),"+
    "base TEXT NOT NULL,digest TEXT NOT NULL,delta TEXT NOT NULL,expected TEXT NOT NULL,state TEXT NOT NULL,stamp INTEGER NOT NULL)",
  "PRAGMA user_version=4",
].join(";\n");
const artifactSchema = "CREATE TABLE artifacts (fence INTEGER PRIMARY KEY REFERENCES leases(fence),key TEXT NOT NULL UNIQUE,identity TEXT NOT NULL,origin TEXT NOT NULL,catalog TEXT NOT NULL,stamp INTEGER NOT NULL); PRAGMA user_version=5";
const schema = [
  "CREATE TABLE caps (scope TEXT PRIMARY KEY, tokens INTEGER NOT NULL, calls INTEGER NOT NULL, version INTEGER NOT NULL)",
  "CREATE TABLE nodes (project TEXT NOT NULL,root TEXT NOT NULL,id TEXT NOT NULL,parent TEXT,kind TEXT NOT NULL,"+
    "area TEXT NOT NULL,owner TEXT NOT NULL,generation INTEGER NOT NULL,checkpoint TEXT NOT NULL,workspace TEXT NOT NULL,"+
    "client TEXT NOT NULL,account TEXT NOT NULL,model TEXT NOT NULL,policy TEXT NOT NULL,request TEXT NOT NULL,"+
    "attemptId TEXT UNIQUE NOT NULL,externalId TEXT UNIQUE NOT NULL,state TEXT NOT NULL,reserved INTEGER NOT NULL,"+
    "registrationId TEXT UNIQUE,sessionId TEXT UNIQUE,receipt TEXT,tokens INTEGER,costUsd REAL,finalState TEXT,"+
    "PRIMARY KEY(project,id),FOREIGN KEY(project,parent) REFERENCES nodes(project,id))",
  "CREATE INDEX roots ON nodes(project,root)",
  "CREATE UNIQUE INDEX holder ON nodes(project,owner) WHERE state IN ('reserved','sending','unknown') AND kind='coordinator'",
  "CREATE TABLE audit (seq INTEGER PRIMARY KEY,project TEXT NOT NULL,node TEXT NOT NULL,action TEXT NOT NULL,at INTEGER NOT NULL)",
  continuity,teamSchema,draftSchema,artifactSchema,
].join(";\n");

// Separate from Memory. The caller closes the transaction before invoking any external adapter.
export function transaction(home,fn,readOnly=false){
  const dir=resolve(home), path=join(dir,"specialist.sqlite");
  need(realpathSync.native(dir)===dir && lstatSync(dir).isDirectory(),"Unsafe catalog root.");
  for(const file of [path,path+"-journal",path+"-wal",path+"-shm"]){
    const st=lstatSync(file,{throwIfNoEntry:false});
    if(st)need(st.isFile() && st.nlink===1,"Unsafe catalog file.");
    else if(readOnly && file===path)return null;
  }
  const db=new DatabaseSync(path,{readOnly});
  try{
    db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;");
    db.exec(readOnly?"BEGIN":"BEGIN IMMEDIATE");
    const version=db.prepare("PRAGMA user_version").get().user_version;
    if(!version && !db.prepare("SELECT 1 FROM sqlite_master LIMIT 1").get()){
      if(readOnly)return null;
      db.exec(schema);
    }
    else if([1,2,3,4].includes(version) && !readOnly){
      need(db.prepare("PRAGMA journal_mode").get().journal_mode==="delete","Offline migration required.");
      const digest=file=>createHash("sha256").update(readFileSync(file)).digest("hex");
      const sourceHash=digest(path),backup=path+".v"+version+"-"+sourceHash+".bak";
      if(!lstatSync(backup,{throwIfNoEntry:false})){
        copyFileSync(path,backup,constants.COPYFILE_EXCL);
        chmodSync(backup,0o600);
      }
      const bs=lstatSync(backup);
      need(bs.isFile() && bs.nlink===1 && digest(backup)===sourceHash,"Unsafe migration backup.");
      const old=new DatabaseSync(backup,{readOnly:true});
      try{
        need(old.prepare("PRAGMA integrity_check").get().integrity_check==="ok" &&
          old.prepare("PRAGMA user_version").get().user_version===version,"Unverified backup.");
      }finally{old.close();}
      if(version===1)db.exec(continuity);
      if(version<3)db.exec(teamSchema);
      if(version<4)db.exec(draftSchema);
      db.exec(artifactSchema);
    }else need(version===5 || ([1,2,3,4].includes(version) && readOnly),"Specialist schema requires an explicit migration.");
    const result=fn(db);
    need(!result?.then,"Async work is forbidden inside the coordinator transaction.");
    db.exec("COMMIT");
    return result;
  }finally{if(db.isTransaction)db.exec("ROLLBACK");db.close();}
}
function log(db,project,id,action){
  db.prepare("INSERT INTO audit(project,node,action,at) VALUES(?,?,?,?)").run(project,id,action,Date.now());
}
const get=(db,p,id)=>db.prepare("SELECT * FROM nodes WHERE project=? AND id=?").get(p,id);
function scopeKeys({project,root,client,account}){
  return ["project:"+project,"root:"+project+":"+root,"account:"+client+":"+account];
}
function limits(db,x){
  return scopeKeys(x).map(k=>{
    const cap=db.prepare("SELECT * FROM caps WHERE scope=?").get(k);
    need(cap,"Missing budget for "+k);
    return cap;
  });
}
export function configure(db,x){
  const {project,root,client,account,scope,tokens,calls,version}=x;
  const i=["project","root","account"].indexOf(scope);
  need(i>=0 && (i!==1 || root) && (i!==2 || (["codex","claude"].includes(client)&&key(account))),"Invalid budget scope.");
  const id=scopeKeys(x)[i];
  count(tokens);count(calls);
  if(version===0)db.prepare("INSERT INTO caps VALUES(?,?,?,1)").run(id,tokens,calls);
  else need(db.prepare("UPDATE caps SET tokens=?,calls=?,version=version+1 WHERE scope=? AND version=?")
    .run(tokens,calls,id,count(version)).changes===1,"Budget version changed.");
  log(db,project,id,"policy");
  return {scope:id,tokens,calls,version:version+1};
}
export function booked(db,where,...args){
  return db.prepare("SELECT coalesce(sum(coalesce(tokens,reserved)),0) AS tokens,count(*) AS calls FROM nodes WHERE state!='cancelled' AND (finalState IS NULL OR finalState NOT IN ('LOCAL_ONLY','LOCAL_READ')) AND "+where).get(...args);
}
function capacity(db,x,additional){
  const filters=[["project=?",x.project],["project=? AND root=?",x.project,x.root],["client=? AND account=?",x.client,x.account]];
  return limits(db,x).map((cap,i)=>{
    const [where,...args]=filters[i];
    const used=booked(db,where,...args);
    need(used.tokens+additional<=cap.tokens && used.calls+(additional?1:0)<=cap.calls,"Budget exhausted: "+cap.scope);
    return cap;
  });
}
export function checkAncestors(db,x){
  let node=x;
  const seen=new Set([x.id]);
  while(node.parent!==null){
    node=get(db,x.project,node.parent);
    need(node?.kind==="coordinator","Invalid ancestor: only the coordinator can delegate.");
    need(node && node.root===x.root && !seen.has(node.id) && ["reserved","observed"].includes(node.state),"Missing, blocked or closed ancestor.");
    seen.add(node.id);
  }
  need(node.id===x.rootId && node.kind==="coordinator","Invalid mission root.");
}
function match(x,row){
  need(row && row.root===x.root && row.owner===x.owner && row.generation===x.generation &&
    row.checkpoint===x.checkpoint && row.workspace===x.workspace,"Stale assignment or wrong scope.");
}
export function reserve(db,x){
  const {project,root,id,parent=null,kind,area,owner,generation,checkpoint,workspace,client,account,model,reserved}=x;
  need(key(id) && ["coordinator","worker","review","compact","retry","index"].includes(kind) &&
    (kind==="coordinator"?parent===null:key(parent)),"Invalid node, kind or parent.");
  need(["claude","codex"].includes(client)&&key(account)&&typeof model==="string"&&/^[a-z0-9][a-z0-9._-]{0,94}[a-z0-9_-]$/.test(model),"Invalid execution target.");
  count(reserved);
  const fields=[project,root,id,parent,kind,area,owner,generation,checkpoint,workspace,client,account,model];
  const request=stable([...fields,reserved]);
  const prior=get(db,project,id);
  if(prior){
    need(prior.request===request,"Operation id reused with different parameters.");
    return {...publicNode(prior),reused:true};
  }
  const top=db.prepare("SELECT * FROM nodes WHERE project=? AND root=? AND parent IS NULL AND state!='cancelled'").get(project,root);
  if(parent===null)need(!top,"Mission already assigned.");
  else {
    need(top && top.workspace===workspace,"Unknown root or workspace.");
    checkAncestors(db,{project,id,root,parent,rootId:top.id});
    const active=db.prepare("SELECT count(*) AS n FROM nodes WHERE project=? AND root=? AND owner=? AND state IN ('reserved','sending','unknown') AND kind!='coordinator'").get(project,root,owner);
    need(active.n<2,"Worker limit reached.");
  }
  const policy=stable(capacity(db,x,reserved));
  const attemptId=randomUUID(),externalId="sp-"+attemptId;
  db.prepare("INSERT INTO nodes(project,root,id,parent,kind,area,owner,generation,checkpoint,workspace,client,account,model,policy,request,attemptId,externalId,state,reserved) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'reserved',?)")
    .run(...fields,policy,request,attemptId,externalId,reserved);
  log(db,project,id,"reserved");
  return {...publicNode(get(db,project,id)),reused:false};
}
function publicNode(row){
  const {workspace,policy,request,...safe}=row;
  return safe;
}
export function ledger(db,project,root){
  const rows=db.prepare("SELECT * FROM nodes WHERE project=? AND root=? ORDER BY rowid").all(project,root);
  if(!rows.length)return null;
  if(db.prepare("PRAGMA user_version").get().user_version>=2){
    const v4=db.prepare("PRAGMA user_version").get().user_version>=4;
    for(const node of rows){
      const draft=v4 && db.prepare("SELECT fence,digest,state FROM drafts WHERE attempt=?").get(node.attemptId);
      if(draft)node.draft=draft;
      const interval=db.prepare("SELECT sid,ordinal,context,compacted FROM intervals WHERE attempt=?").get(node.attemptId);
      if(interval)Object.assign(node,{sessionId:interval.sid,interval:interval.ordinal,context:interval.context,compacted:!!interval.compacted});
    }
  }
  const roots=rows.filter(r=>r.parent===null);
  const id=(roots.find(r=>r.state!=="cancelled")??roots.at(-1)).id;
  const byId=new Map(rows.map(r=>[r.id,r]));
  function belongs(r){
    const seen=new Set();
    while(r.parent!==null){
      need(!seen.has(r.id) && byId.has(r.parent),"Broken tree.");
      seen.add(r.id);r=byId.get(r.parent);
    }
    return r.id===id;
  }
  const current=rows.filter(belongs);
  need(rows.every(r=>r.state==="cancelled" || belongs(r)),"Multiple active roots.");
  const scopes=new Set(rows.flatMap(scopeKeys));
  const policies=[...scopes].map(k=>db.prepare("SELECT * FROM caps WHERE scope=?").get(k));
  const policyEvents=db.prepare("SELECT seq,node,action,at FROM audit WHERE action='policy' ORDER BY seq").all().filter(e=>scopes.has(e.node));
  return {project,mission:root,nodes:rows.map(publicNode),activeRoot:id,policies,policyEvents,summary:summarizeTree(current.map(n=>({...n,root:id}))),
    events:db.prepare("SELECT seq,node,action,at FROM audit WHERE project=? AND node IN (SELECT id FROM nodes WHERE project=? AND root=?) ORDER BY seq").all(project,project,root)};
}
export function cancel(db,x){
  const row=get(db,x.project,x.id);
  need(row && row.root===x.root && row.area===x.area && row.workspace===x.workspace && row.attemptId===x.attemptId,"Unknown reservation.");
  if(row.state==="cancelled")return publicNode(row);
  need(row.state==="reserved","Already sent. Reconcile before proceeding.");
  need(!db.prepare("SELECT 1 FROM nodes WHERE project=? AND parent=? AND state!='cancelled'").get(x.project,x.id),"Resolve children first.");
  db.prepare("UPDATE nodes SET state='cancelled' WHERE attemptId=?").run(row.attemptId);
  log(db,x.project,x.id,"cancelled");
  return publicNode(get(db,x.project,x.id));
}
// Only the adapter receives the one-shot permit. Repeated calls never return another permit.
export function verifyPolicy(db,row){
  need(row.policy===stable(capacity(db,row,0)),"Policy changed.");
}
export function beginSend(db,x,prepared){
  const row=get(db,x.project,x.id);
  match(x,row);
  need(row.attemptId===x.attemptId && row.state==="reserved","No dispatch permit.");
  need(row.policy===stable(capacity(db,row,0)),"Policy changed.");
  const top=db.prepare("SELECT * FROM nodes WHERE project=? AND root=? AND parent IS NULL AND state!='cancelled'").get(x.project,x.root);
  checkAncestors(db,{...row,rootId:top.id});
  need(prepared?.automaticPool===true && /^pool-(claude|codex)-[a-z0-9]+-[a-f0-9]{12}$/.test(prepared.id) &&
    prepared.workspace===row.workspace && prepared.agent?.client===row.client && prepared.model===row.model &&
    prepared.account?.name===row.account && prepared.account.paid===false &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(prepared.registrationId),"Pool registration mismatch.");
  db.prepare("UPDATE nodes SET state='sending',externalId=?,registrationId=? WHERE attemptId=?")
    .run(prepared.id,prepared.registrationId,row.attemptId);
  log(db,x.project,x.id,"sending");
  return prepared.id;
}
export function reconcile(home,x){
  const row=transaction(home,db=>get(db,x.project,x.id),true);
  need(row && row.root===x.root && row.area===x.area && row.workspace===x.workspace && row.attemptId===x.attemptId &&
    ["sending","unknown","observed","done"].includes(row.state),"No matching dispatch.");
  if(row.state==="done" && ["LOCAL_READ","LOCAL_ONLY"].includes(row.finalState)){
    need(!row.registrationId && !row.sessionId && !x.registrationId && !x.sessionId &&
      row.tokens===0 && row.costUsd===0 && (row.finalState==="LOCAL_ONLY"||/^[a-f0-9]{64}$/.test(row.receipt)),
      "Invalid local settlement.");
    return publicNode(row);
  }
  const {externalId:id,workspace,client,account,model}=row;
  const interval=transaction(home,db=>db.prepare("PRAGMA user_version").get().user_version===1?undefined:
    db.prepare("SELECT * FROM intervals WHERE attempt=?").get(row.attemptId),true);
  const sessionId=interval?.sid??row.sessionId??x.sessionId,registrationId=row.registrationId??x.registrationId;
  need(!x.sessionId || x.sessionId===sessionId,"Wrong session.");
  need(!x.registrationId || registrationId===x.registrationId,"Wrong registration.");
  const receipt=readReceipt(home,{id,workspace,client,account,model,registrationId,sessionId});
  let point=x.point;
  if(receipt && interval && !point && !row.receipt){
    try{
      const auth=missionAccount(client,account,process.env);
      const native=resumeState(auth.home,workspace,["--resume",sessionId]);
      if(native?.state.verified)point=claudePoint({type:"result",session_id:sessionId,
        modelUsage:native.state.models,total_cost_usd:native.state.usd},model);
    }catch{/* an unavailable point never authorizes continuation */}
  }
  const exact=!interval || (point?.model===model && verifyInterval(JSON.parse(interval.prior),point,receipt));
  return transaction(home,db=>{
    const current=get(db,x.project,x.id);
    need(current?.attemptId===row.attemptId && current.state===row.state,"Concurrent reconciliation.");
    if(row.state==="done" && !row.receipt)return publicNode(row);
    if(row.receipt){
      need(receipt?.sha256===row.receipt,"Receipt changed. Review required.");
      return publicNode(row);
    }
    if(!receipt){
      if(row.state!=="unknown"){
        db.prepare("UPDATE nodes SET state='unknown' WHERE attemptId=?").run(row.attemptId);
        log(db,x.project,x.id,"unknown");
      }
    }else{
      // A verified receipt with no matching cumulative point is terminal. Never reuse the session.
      db.prepare("UPDATE nodes SET state=?,registrationId=?,sessionId=?,tokens=?,costUsd=?,receipt=?,finalState=? WHERE attemptId=?")
        .run(exact?"observed":"done",registrationId,interval && interval.ordinal>1?null:sessionId,
          receipt.tokens,receipt.costUsd,receipt.sha256,receipt.finalState,row.attemptId);
      if(interval){
        const resumable=exact && x.point && !x.compacted && !x.quarantine;
        need(db.prepare("UPDATE intervals SET point=?,context=?,compacted=? WHERE attempt=? AND point IS NULL")
          .run(JSON.stringify(exact?point:null),resumable?x.context??null:null,x.compacted?1:0,row.attemptId).changes===1,"Lost interval.");
      }
      log(db,x.project,x.id,exact?"observed":"closed-unverified-interval");
      const permit=db.prepare("SELECT * FROM proposed WHERE attempt=?").get(row.attemptId);
      if(permit){
        if(exact && x.recordDraft)x.recordDraft(db);
        else rejectDraft(db,row,permit,"response-unavailable");
      }
      if(receipt.tokens>row.reserved)log(db,x.project,x.id,"over-budget");
    }
    return publicNode(get(db,x.project,x.id));
  });
}

export function rejectDraft(db,row,permit,reason){
  const team=JSON.stringify([row.project,row.root,row.workspace]);
  db.prepare("INSERT INTO drafts VALUES(?,?,?,?,?,?,?,?,?)").run(row.attemptId,team,permit.fence,"","","",permit.expected,"rejected",Date.now());
  log(db,row.project,row.id,"draft-"+reason);
  return {state:"rejected",fence:permit.fence,reason,virtual:true};
}
export function finishLocal(db,x){
  const row=get(db,x.project,x.id);
  need(row?.kind==="coordinator" && row.state==="reserved" && row.root===x.root && row.area===x.area &&
    row.workspace===x.workspace && row.attemptId===x.attemptId && !row.registrationId,"Unused coordinator required.");
  const children=db.prepare("SELECT * FROM nodes WHERE project=? AND root=? AND parent IS NOT NULL AND state!='cancelled'").all(x.project,x.root);
  need(children.length && children.every(c=>["observed","done"].includes(c.state)),"Pending children.");
  db.prepare("UPDATE nodes SET state='done',tokens=0,costUsd=0,finalState='LOCAL_ONLY' WHERE attemptId=?").run(row.attemptId);
  log(db,row.project,row.id,"no-coordinator-model");
  return publicNode(get(db,row.project,row.id));
}
export function outstanding(db,project,owner){
  return !!db.prepare("SELECT 1 FROM nodes WHERE project=? AND owner=? AND state IN ('reserved','sending','unknown') LIMIT 1").get(project,owner);
}
// Explicit operator attestation only after investigating a failed handoff. Not an automatic retry.
export function recoverAbsent(db,home,x){
  const row=get(db,x.project,x.id);
  need(row && row.root===x.root && row.area===x.area && row.attemptId===x.attemptId &&
    row.workspace===x.workspace && row.state==="unknown" && row.registrationId===x.registrationId &&
    x.confirm==="verified-no-effect","Explicit confirmation required for this unknown attempt.");
  const dir=join(home,"missions"),archive=join(dir,"archive");
  for(const path of [dir,archive]){
    const st=lstatSync(path,{throwIfNoEntry:false});
    if(!st)continue;
    need(st.isDirectory() && realpathSync.native(path)===path && !readdirSync(path).some(n=>
      n.toLowerCase().startsWith(row.externalId.toLowerCase())),"Mission evidence exists. Reconcile instead.");
  }
  need(!db.prepare("SELECT 1 FROM nodes WHERE project=? AND parent=? AND state!='cancelled'").get(row.project,row.id),"Resolve children first.");
  db.prepare("UPDATE nodes SET state='cancelled' WHERE attemptId=?").run(row.attemptId);
  db.prepare("DELETE FROM intervals WHERE attempt=? AND point IS NULL").run(row.attemptId);
  db.prepare("DELETE FROM proposed WHERE attempt=?").run(row.attemptId);
  log(db,x.project,x.id,"operator-verified-no-effect");
  return publicNode(get(db,x.project,x.id));
}

// A new node per invocation. The previous completed interval remains immutable.
// Concurrent resumes of one predecessor cannot both acquire the following ordinal.
export function beginRead(db,x,prepared,session) {
  const id=beginSend(db,x,prepared);
  const {sid,prior,ordinal,scope}=session;
  const last=db.prepare("SELECT i.*,n.state,n.finalState FROM intervals i JOIN nodes n ON n.attemptId=i.attempt WHERE sid=? ORDER BY ordinal DESC LIMIT 1").get(sid);
  if(ordinal===1)need(!last && !db.prepare("SELECT 1 FROM nodes WHERE sessionId=?").get(sid) && prior===null,"Session exists.");
  else need(last?.state==="observed" && last.finalState==="DONE" && !last.compacted && last.scope===scope &&
    last.ordinal+1===ordinal && last.point && last.point===JSON.stringify(prior),"Stale or busy session.");
  db.prepare("INSERT INTO intervals(attempt,sid,ordinal,scope,prior) VALUES(?,?,?,?,?)")
    .run(x.attemptId,sid,ordinal,scope,JSON.stringify(prior));
  return id;
}
export function previousRead(db,row,source,scope) {
  const old=get(db,row.project,source);
  need(old && old.root===row.root && old.owner===row.owner && old.state==="observed" && old.finalState==="DONE","Unknown predecessor.");
  const interval=db.prepare("SELECT * FROM intervals WHERE attempt=?").get(old.attemptId);
  need(interval && interval.scope===scope && interval.point && !interval.compacted &&
    interval.context>0 && interval.context<90000,"Session needs a fresh start.");
  return {sid:interval.sid,prior:JSON.parse(interval.point),ordinal:interval.ordinal+1,context:interval.context,scope};
}

// The operator can quarantine an unresolved execution without claiming it was free.
// The original debit still counts against all three limits. No session may resume it.
export function quarantine(db,x) {
  const row=get(db,x.project,x.id);
  need(x.confirm==="hold-full-debit" && row?.state==="unknown" && row.workspace===x.workspace &&
    row.root===x.root && row.area===x.area && row.attemptId===x.attemptId &&
    row.registrationId===x.registrationId,"Expected an unresolved attempt and explicit full debit.");
  db.prepare("UPDATE nodes SET state='done',finalState='UNVERIFIED' WHERE attemptId=?").run(row.attemptId);
  db.prepare("UPDATE intervals SET point='null',context=NULL WHERE attempt=? AND point IS NULL").run(row.attemptId);
  log(db,x.project,x.id,"operator-quarantine-hold-debit");
  return publicNode(get(db,x.project,x.id));
}
