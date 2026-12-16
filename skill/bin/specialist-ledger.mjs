import {DatabaseSync} from "node:sqlite";
import {lstatSync,realpathSync,readdirSync} from "node:fs";
import {join,resolve} from "node:path";
import {createHash,randomUUID} from "node:crypto";
import {summarizeTree} from "./specialist-tree.mjs";
import {readReceipt} from "./specialist-receipt.mjs";

function need(ok,reason){if(!ok)throw new Error(reason);}
function count(n){need(Number.isSafeInteger(n)&&n>0&&n<=1e9,"Invalid positive budget.");return n;}
const key=s=>typeof s==="string" && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(s);
const stable=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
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
  "PRAGMA user_version=1",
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
    else need(version===1,"Specialist schema requires an explicit migration.");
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
function capacity(db,x,additional){
  const filters=[["project=?",x.project],["project=? AND root=?",x.project,x.root],["client=? AND account=?",x.client,x.account]];
  return limits(db,x).map((cap,i)=>{
    const [where,...args]=filters[i];
    const used=db.prepare("SELECT coalesce(sum(coalesce(tokens,reserved)),0) AS tokens,count(*) AS calls FROM nodes WHERE state!='cancelled' AND "+where).get(...args);
    need(used.tokens+additional<=cap.tokens && used.calls+(additional?1:0)<=cap.calls,"Budget exhausted: "+cap.scope);
    return cap;
  });
}
function checkAncestors(db,x){
  let node=x;
  const seen=new Set([x.id]);
  while(node.parent!==null){
    node=get(db,x.project,node.parent);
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
  const {externalId:id,workspace,client,account,model}=row;
  const sessionId=row.sessionId??x.sessionId,registrationId=row.registrationId??x.registrationId;
  need(!x.registrationId || registrationId===x.registrationId,"Wrong registration.");
  const receipt=readReceipt(home,{id,workspace,client,account,model,registrationId,sessionId});
  return transaction(home,db=>{
    const current=get(db,x.project,x.id);
    need(current?.attemptId===row.attemptId && current.state===row.state,"Concurrent reconciliation.");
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
      db.prepare("UPDATE nodes SET state='observed',registrationId=?,sessionId=?,tokens=?,costUsd=?,receipt=?,finalState=? WHERE attemptId=?")
        .run(registrationId,sessionId,receipt.tokens,receipt.costUsd,receipt.sha256,receipt.finalState,row.attemptId);
      log(db,x.project,x.id,"observed");
      if(receipt.tokens>row.reserved)log(db,x.project,x.id,"over-budget");
    }
    return publicNode(get(db,x.project,x.id));
  });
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
  log(db,x.project,x.id,"operator-verified-no-effect");
  return publicNode(get(db,x.project,x.id));
}
