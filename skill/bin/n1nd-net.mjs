import {createHash} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {existsSync,readdirSync,lstatSync} from "node:fs";
import {join} from "node:path";
const hash=s=>createHash("sha256").update(s).digest("hex");
const valid=x=>Number.isSafeInteger(x)&&x>=0;
const clients=["codex","claude","hermes"];
export function accounting(o,client) {
  const tasks=o.usage?.filter(u=>u.role==="task")||[];
  const who=tasks[0]?.before.metric.client??client;
  const meta={client:clients.includes(who)?who:"unknown"};
  if (!o.pair) return meta;
  if (!/^[a-zA-Z0-9._-]{1,100}$/.test(o.pair) || typeof o.pair!=="string" ||
      tasks.length!==1 || meta.client==="unknown" || o.coordinationComplete!==true ||
      !o.usage.every(u=>clients.includes(u.before.metric.client) && u.before.metric.source==="native-"+u.before.metric.client))
    throw Error("Pair requires one native task, all coordination intervals and coordinationComplete");
  if (o.costNanoUsd!==undefined && !valid(o.coordinationCostNanoUsd)) throw Error("Missing coordination price");
  return {...meta,pair:hash(o.pair),model:hash(tasks[0].before.metric.currentModel),
    requestKey:hash(o.request),answer:hash(o.output)};
}
export function ledger(events) {
  const groups=new Map(), pairs=new Map();
  for (const e of events) {
    const client=clients.includes(e.client)?e.client:"unknown";
    const id=client+"/"+e.family;
    if (!groups.has(id)) groups.set(id,{client,family:e.family,attempts:0,matched:0,unpaired:0,tokens:0,
      coordinationTokens:0,baseTokens:0,n1ndTokens:0,baseCoord:0,n1ndCoord:0,netTokens:null,netUsd:null});
    const g=groups.get(id);
    g.attempts++;g.tokens+=e.tokens;
    g.coordinationTokens=valid(g.coordinationTokens)&&valid(e.coordinationTokens)?g.coordinationTokens+e.coordinationTokens:null;
    if (!e.pair) continue;
    if (!pairs.has(e.pair)) pairs.set(e.pair,[]);
    pairs.get(e.pair).push([e,g]);
  }
  for (const rows of pairs.values()) {
    const [a,g]=rows[0];
    const methods=new Set(rows.map(([e])=>e.method));
    if(methods.size!==2 || ![...methods].some(m=>m==="direct"||m==="script") ||
       ![...methods].some(m=>["plan","route","dispatch"].includes(m)) ||
       rows.some(([e,h])=>h!==g||e.requestKey!==a.requestKey||e.model!==a.model)) continue;
    const base=rows.filter(([e])=>["direct","script"].includes(e.method));
    const n=rows.filter(r=>!base.includes(r));
    const successes=list=>list.filter(([e])=>e.verified);
    if(successes(base).length!==1||successes(n).length!==1||successes(base)[0][0].answer!==successes(n)[0][0].answer) continue;
    const sum=(list,k)=>list.reduce((v,[e])=>v+e[k],0);
    g.baseTokens+=sum(base,"tokens");g.n1ndTokens+=sum(n,"tokens");
    g.baseCoord+=sum(base,"coordinationTokens");g.n1ndCoord+=sum(n,"coordinationTokens");
    g.netTokens=g.baseTokens-g.n1ndTokens;
    if ((!g.matched||g.netUsd!==null)&&rows.every(([e])=>valid(e.costNanoUsd)))
      g.netUsd=(g.netUsd??0)+(sum(base,"costNanoUsd")-sum(n,"costNanoUsd"))/1e9;
    else g.netUsd=null;
    g.matched++;g.pairedAttempts=(g.pairedAttempts||0)+rows.length;
  }
  for(const g of groups.values()){
    g.unpaired=g.attempts-(g.pairedAttempts||0);
    g.recommendation=g.matched<3||g.unpaired?"insufficient":
      (g.netUsd??g.netTokens)>0?"n1nd":"direct";
  }
  return [...groups.values()];
}
export function netReport(home,only,excluded=new Set()) {
  const result={projects:[],unavailable:0};
  const projects=new Map();
  function project(id){
    if(!projects.has(id)) projects.set(id,{project:id.slice(0,12),agents:[],activity:[],reads:[]});
    return projects.get(id);
  }
  function read(file,fn){
    let db;
    try {
      if(!existsSync(file)||!lstatSync(file).isFile()) return;
      db=new DatabaseSync(file,{readOnly:true,timeout:300});
      db.exec("PRAGMA trusted_schema=OFF");
      fn(db);
    } catch {result.unavailable++;} finally {db?.close();}
  }
  for(const [dir,file] of [["n1nd","policy.sqlite"],["n1nd-metrics","metrics.sqlite"]]){
    const root=join(home,dir);
    if(!existsSync(root)) continue;
    for (const ent of readdirSync(root,{withFileTypes:true})) {
      if(!ent.isDirectory()||!/^[a-f0-9]{64}$/.test(ent.name)||only&&only!==ent.name) continue;
      if(!only && excluded.has(ent.name))continue;
      read(join(root,ent.name,file),db=>{
        if(!only && dir==='n1nd-metrics' && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='metric_origin'").get())return;
        if(dir==="n1nd-metrics" && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='operations'").get())
          project(ent.name).operations=db.prepare("SELECT client,channel,operation,state,n FROM operations").all();
        if(dir==="n1nd-metrics" && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='consultations'").get()){
          const rows=db.prepare("SELECT client,channel,state,executor,count(*) n,sum(ms) localMs FROM consultations GROUP BY client,channel,state,executor").all();
          if(rows.length){
            project(ent.name).consultations=rows;
            project(ent.name).recentQueries=db.prepare("SELECT id,at,client,channel,state,executor,ms FROM consultations ORDER BY rowid DESC LIMIT 20").all();
            if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='advice_batches'").get()){
              project(ent.name).adviceBatches=db.prepare(`SELECT client, count(*) batches, sum(n) queries, sum(n=size) complete FROM
                (SELECT client,group_id,size,count(*) n FROM consultations JOIN advice_batches USING(id) GROUP BY client,group_id,size)
                GROUP BY client`).all();
              const batch=db.prepare("SELECT group_id AS batchId,position,size FROM advice_batches WHERE id=?");
              for(const q of project(ent.name).recentQueries)Object.assign(q,batch.get(q.id));
            }
            if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='direct_reasons'").get()){
              project(ent.name).directReasons=db.prepare("SELECT client,channel,reason,count(*) n FROM consultations JOIN direct_reasons USING(id) GROUP BY client,channel,reason").all();
              const find=db.prepare("SELECT reason FROM direct_reasons WHERE id=?");
              for(const q of project(ent.name).recentQueries)if(q.state==="direct")q.reason=find.get(q.id)?.reason;
            }
            if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='query_checks'").get()){
              const checks=db.prepare("SELECT op,state FROM query_checks WHERE id=? ORDER BY seq");
              for(const q of project(ent.name).recentQueries)q.checks=checks.all(q.id);
            }
          }
        }
        if(dir==="n1nd"){
          const events=db.prepare("SELECT data FROM observations").all().map(r=>JSON.parse(r.data));
          if(events.length) project(ent.name).agents=ledger(events);
        } else if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='usage_daily'").get()){
          if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='attribution'").get())
            project(ent.name).unknownReasons=db.prepare("SELECT reason,n FROM attribution").all();
          project(ent.name).activity=db.prepare("SELECT client,sum(checks) checks,sum(suggestions) suggestions,sum(receipts) receipts,sum(undos) undos FROM usage_daily GROUP BY client").all();
        }
      });
    }
  }
  read(join(home,"n1nd-reads.sqlite"),db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='read_cost'").get()) return;
    for(const {project:id,...r} of db.prepare("SELECT project,client,bucket,calls,hits,probes,scanMs,indexMs,bypassed FROM read_cost").all()){
      if(/^[a-f0-9]{64}$/.test(id)&&(!only||id===only)) project(id).reads.push(r);
    }
  });
  read(join(home,"n1nd-turns.sqlite"),db=>{
    for(const {project:id,...row} of db.prepare("SELECT project,client,turns,tokens FROM usage").all()){
      if(!only||only===id) (project(id).sessionDeltas??=[]).push(row);
    }
  });
  read(join(home,"n1nd-pool.sqlite"),db=>{
    for(const {project:id,...row} of db.prepare("SELECT * FROM attempts").all()){
      if(!only||only===id){
        const coord=db.prepare("SELECT count(*) intervals,sum(end-start) observedCoordTokens FROM coordination WHERE project=? AND client=? AND mode=?").get(id,row.client,row.mode);
        (project(id).pool??=[]).push({...row,...coord,netTokens:null});
      }
    }
  });
  read(join(home,"n1nd-results.sqlite"),db=>{
    for(const {project:id,...row} of db.prepare(`SELECT project,client,state,coverage,count(*) runs,
      sum(attempts) attempts,sum(tokens) streamTokens,sum(missing) missing,sum(coord) turnWindowTokens
      FROM runs GROUP BY project,client,state,coverage`).all()){
      if(!only||only===id)(project(id).results??=[]).push({...row,netTokens:null});
    }
  });
  result.projects=[...projects.values()];
  return result;
}

export function recordStop(home,project,{metric:m}={}){
  if(!m || !clients.includes(m.client) || m.source!=="native-"+m.client ||
    !m.session || !valid(m.totalTokens) || !/^[a-f0-9]{64}$/.test(project)) return;
  const session=hash(m.client+":"+m.session);
  const db=new DatabaseSync(join(home,"n1nd-turns.sqlite"),{timeout:100});
  try{
    db.exec("PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS last(session TEXT PRIMARY KEY,project TEXT,n INTEGER); CREATE TABLE IF NOT EXISTS usage(project TEXT,client TEXT,turns INTEGER,tokens INTEGER,PRIMARY KEY(project,client))");
    const prev=db.prepare("SELECT project,n FROM last WHERE session=?").get(session);
    if(!prev || prev.n<m.totalTokens){
      db.prepare("INSERT OR REPLACE INTO last VALUES(?,?,?)").run(session,project,m.totalTokens);
      if(prev?.project===project)
        db.prepare("INSERT INTO usage VALUES(?,?,1,?) ON CONFLICT(project,client) DO UPDATE SET turns=turns+1,tokens=tokens+excluded.tokens").run(project,m.client,m.totalTokens-prev.n);
    }
    db.exec("COMMIT");
  } finally {db.close();}
}
