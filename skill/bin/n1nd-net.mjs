import { DIRECT_REASONS } from "./n1nd-reasons.mjs";
import {readerHome} from "./n1nd-read.mjs";
import { READ_ARG_REASONS as ARG_KINDS } from "./n1nd-read-args.mjs";
import {createHash} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {existsSync,readdirSync,lstatSync,mkdirSync} from "node:fs";
import {join} from "node:path";
const hash=s=>createHash("sha256").update(s).digest("hex");
const valid=x=>Number.isSafeInteger(x)&&x>=0;
const clients=["codex","claude","hermes"];
const OUTCOME_STATES=["running","receipt","exit-ok","failed"];
// Origin registry: every writer marks its catalog key BEFORE storing anything, so the aggregate can
// leave lab/proof data out even when no metrics catalog exists. A failed mark means nothing is written.
export function markOrigin(home,key,origin){
  if(!/^[a-f0-9]{64}$/.test(key)||!["work","lab","proof"].includes(origin)) throw Error("Invalid origin mark");
  mkdirSync(home,{recursive:true,mode:0o700});
  const db=new DatabaseSync(join(home,"n1nd-origins.sqlite"),{timeout:300});
  try{
    db.exec("PRAGMA trusted_schema=OFF; CREATE TABLE IF NOT EXISTS origins(key TEXT PRIMARY KEY,origin TEXT NOT NULL)");
    db.prepare("INSERT OR IGNORE INTO origins VALUES(?,?)").run(key,origin);
    if(db.prepare("SELECT origin FROM origins WHERE key=?").get(key)?.origin!==origin) throw Error("Conflicting origin mark");
  } finally {db.close();}
}
function readOrigins(home){
  const file=join(home,"n1nd-origins.sqlite");
  if(!existsSync(file)) return new Map();
  if(!lstatSync(file).isFile()) throw Error("Origin registry is not a file");
  const db=new DatabaseSync(file,{readOnly:true,timeout:300});
  try{
    db.exec("PRAGMA trusted_schema=OFF");
    return new Map(db.prepare("SELECT key,origin FROM origins").all().map(r=>[r.key,r.origin]));
  } finally {db.close();}
}
export function accounting(o,client,local) {
  const tasks=o.usage?.filter(u=>u.role==="task")||[];
  const who=local?.client??tasks[0]?.before.metric.client??client;
  const meta={client:clients.includes(who)?who:"unknown"};
  if (!o.pair) return meta;
  if (!/^[a-zA-Z0-9._-]{1,100}$/.test(o.pair) || typeof o.pair!=="string" ||
      tasks.length!==(local?0:1) || meta.client==="unknown" || o.coordinationComplete!==true ||
      !o.usage.every(u=>clients.includes(u.before.metric.client) && u.before.metric.source==="native-"+u.before.metric.client))
    throw Error("Pair requires one native task, all coordination intervals and coordinationComplete");
  if (o.costNanoUsd!==undefined && !valid(o.coordinationCostNanoUsd)) throw Error("Missing coordination price");
  // Hashed counter windows let the ledger refuse pairs whose intervals overlap one already counted.
  const windows=o.usage.map(u=>[hash(u.before.metric.client+":"+u.before.metric.session),
    u.before.metric.totalTokens,u.after.metric.totalTokens]);
  return {...meta,pair:hash(o.pair),model:hash(local?.model??tasks[0].before.metric.currentModel),
    ...(local?{localReceipt:local.id}:{}),
    requestKey:hash(o.request),answer:hash(o.output),windows};
}
function claim(list,used){
  const mine=new Map();
  for(const [s,a,b] of list){
    if(!valid(a)||!valid(b)||b<=a) return false;
    for(const [x,y] of [...(used.get(s)||[]),...(mine.get(s)||[])]) if(a<y&&b>x) return false;
    if(!mine.has(s)) mine.set(s,[]);
    mine.get(s).push([a,b]);
  }
  for(const [s,v] of mine) used.set(s,[...(used.get(s)||[]),...v]);
  return true;
}
function mergedLength(rows){
  let total=0,bySession=new Map();
  for(const r of rows){ if(!bySession.has(r.session)) bySession.set(r.session,[]); bySession.get(r.session).push([r.start,r.end]); }
  for(const spans of bySession.values()){
    spans.sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
    let [s,e]=spans[0];
    for(const [a,b] of spans.slice(1)){ if(a<=e) e=Math.max(e,b); else {total+=e-s;[s,e]=[a,b];} }
    total+=e-s;
  }
  return total;
}
// strict (aggregate audit): pairs recorded before counter windows existed cannot be checked for overlap,
// so they stay out of the economy and are counted in noWindows. Policy decisions keep the lenient mode.
export function ledger(events,used=new Map(),strict=false) {
  const groups=new Map(), pairs=new Map();
  for (const e of events) {
    const client=clients.includes(e.client)?e.client:"unknown";
    const id=client+"/"+e.family;
    if (!groups.has(id)) groups.set(id,{client,family:e.family,attempts:0,matched:0,unpaired:0,tokens:0,
      coordinationTokens:0,baseTokens:0,n1ndTokens:0,baseCoord:0,n1ndCoord:0,netTokens:null,netUsd:null,overlapExcluded:0,noWindows:0});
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
    if(strict&&rows.some(([e])=>!Array.isArray(e.windows)||!e.windows.length)){g.noWindows++;continue;}
    if(!claim(rows.flatMap(([e])=>Array.isArray(e.windows)?e.windows:[]),used)){g.overlapExcluded++;continue;}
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
    g.unpairedTokens=g.tokens-g.baseTokens-g.n1ndTokens;
    g.recommendation=g.matched<3||g.unpaired?"insufficient":
      (g.netUsd??g.netTokens)>0?"n1nd":"direct";
  }
  return [...groups.values()];
}
export function netReport(home,only,excluded=new Set(),viewer=null,intervals=null) {
  const result={projects:[],unavailable:0};
  if(intervals)result.intervalsRequested=true;
  const projects=new Map(), claimed=new Map();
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
  // Aggregate scope is work only: lab/proof catalogs and excluded roots leave every table.
  const nonWork=new Set(excluded), skipped=new Set(), unmarked=new Set();
  let origins=new Map(), registryFailed=false;
  // Origin verification failure excludes every catalog from the aggregate (fail closed).
  try{origins=readOrigins(home);}catch{registryFailed=true;result.unavailable++;}
  if(!only) for(const [k,o] of origins) if(o!=="work") nonWork.add(k);
  const metricsRoot=join(home,"n1nd-metrics");
  if(!only && existsSync(metricsRoot)) for(const ent of readdirSync(metricsRoot,{withFileTypes:true})){
    if(!ent.isDirectory()||!/^[a-f0-9]{64}$/.test(ent.name)) continue;
    let db;
    try{
      const file=join(metricsRoot,ent.name,"metrics.sqlite");
      if(!existsSync(file)||!lstatSync(file).isFile()) continue;
      db=new DatabaseSync(file,{readOnly:true,timeout:300});
      if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='metric_origin'").get()) nonWork.add(ent.name);
    }catch{nonWork.add(ent.name);/* origin unverifiable: out of the aggregate */}finally{db?.close();}
  }
  const inScope=id=>{
    if(only) return only===id;
    if(registryFailed||nonWork.has(id)){skipped.add(id);return false;}
    if(!origins.has(id)) unmarked.add(id);
    return true;
  };
  for(const [dir,file] of [["n1nd","policy.sqlite"],["n1nd-metrics","metrics.sqlite"]]){
    const root=join(home,dir);
    if(!existsSync(root)) continue;
    for (const ent of readdirSync(root,{withFileTypes:true})) {
      if(!ent.isDirectory()||!/^[a-f0-9]{64}$/.test(ent.name)||only&&only!==ent.name) continue;
      if(!inScope(ent.name))continue;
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
          if(events.length && (only || origins.get(ent.name)==="work"))
            project(ent.name).agents=ledger(events,claimed,true);
        } else if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='usage_daily'").get()){
          if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='attribution'").get())
            project(ent.name).unknownReasons=db.prepare("SELECT reason,n FROM attribution").all();
          project(ent.name).activity=db.prepare("SELECT client,sum(checks) checks,sum(suggestions) suggestions,sum(receipts) receipts,sum(undos) undos FROM usage_daily GROUP BY client").all();
        }
      });
    }
  }
  read(join(readerHome(home,"work"),"n1nd-reads.sqlite"),db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='read_cost'").get()) return;
    for(const {project:id,...r} of db.prepare("SELECT project,client,bucket,calls,hits,probes,scanMs,indexMs,bypassed FROM read_cost").all()){
      if(/^[a-f0-9]{64}$/.test(id)&&inScope(id)) project(id).reads.push(r);
    }
  });
  read(join(home,"n1nd-turns.sqlite"),db=>{
    for(const {project:id,...row} of db.prepare("SELECT project,client,turns,tokens FROM usage").all()){
      if(inScope(id)) (project(id).sessionDeltas??=[]).push(row);
    }
  });
  read(join(home,"n1nd-pool.sqlite"),db=>{
    for(const {project:id,...row} of db.prepare("SELECT * FROM attempts").all()){
      if(inScope(id)){
        const spans=db.prepare("SELECT session,start,end FROM coordination WHERE project=? AND client=? AND mode=?").all(id,row.client,row.mode);
        const raw=spans.reduce((n,s)=>n+(s.end-s.start),0), merged=spans.length?mergedLength(spans):null;
        const coord={intervals:spans.length,observedCoordTokens:merged,overlapTokens:spans.length?raw-merged:0};
        (project(id).pool??=[]).push({...row,...coord,netTokens:null});
      }
    }
  });
  read(join(home,"n1nd-results.sqlite"),db=>{
    for(const {project:id,...row} of db.prepare(`SELECT project,client,state,coverage,count(*) runs,
      sum(attempts) attempts,sum(tokens) streamTokens,sum(missing) missing,sum(coord) turnWindowTokens
      FROM runs GROUP BY project,client,state,coverage`).all()){
      if(inScope(id))(project(id).results??=[]).push({...row,netTokens:null});
    }
    // Outcome per run, grouped without ids. attempts=0 (no recorded attempt) is kept apart from retries.
    // NULL attempts (damaged history) count as 0 in sums but never as withoutAttempt.
    for(const {project:id,...row} of db.prepare(`SELECT project,
      CASE WHEN client IN ('codex','claude','hermes') THEN client ELSE 'unknown' END client,
      CASE WHEN state IN ('running','receipt','exit-ok','failed') THEN state ELSE 'unknown' END state,count(*) runs,
      sum(coalesce(attempts,0)) attempts,sum(coalesce(missing,0)) missing,sum(coalesce(tokens,0)) streamTokens,
      sum(CASE WHEN attempts=0 THEN 1 ELSE 0 END) withoutAttempt,
      sum(max(coalesce(attempts,0)-1,0)) retries
      FROM runs GROUP BY project,client,state`).all()){
      if(inScope(id))(project(id).outcomes??=[]).push({...row,origin:origins.get(id)||"unmarked"});
    }
    // Classify in SQL without exposing a session, including its hash, in a report.
    if(db.prepare("SELECT 1 FROM pragma_table_info('runs') WHERE name='parent'").get()){
      const stopCheck=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='stops'").get()
        ? "EXISTS(SELECT 1 FROM stops s WHERE s.parent=r.parent)" : "0";
      const observer=typeof viewer==="string" && /^[a-f0-9]{64}$/.test(viewer)?viewer:null;
      for(const {project:id,...row} of db.prepare(`SELECT project,
        CASE WHEN parent IS NULL OR ? IS NULL THEN 'unknown' WHEN parent=? THEN 'current' ELSE 'other' END AS relation,
        count(*) runs,sum(attempts) attempts,sum(missing) missing,sum(tokens) streamTokens,
        sum(CASE WHEN coverage='pending' AND parent IS NOT NULL AND NOT ${stopCheck} THEN 1 ELSE 0 END) pendingWithoutStop
        FROM runs r GROUP BY project,relation`).all(observer,observer)){
        if(inScope(id))(project(id).coordinators??=[]).push({...row,origin:origins.get(id)||"unmarked"});
      }
    }
    if(intervals && !registryFailed){
      // Keep all runs in the interval check, including other projects and lab runs.
      // A parent session can switch workspaces between two native readings.
      read(join(home,"state.sqlite"),usage=>{
        if(!usage.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='usage'").get())return;
        const runs=db.prepare("SELECT id,parent,project,started,ended,state,attempts,tokens,missing,coverage FROM runs WHERE parent IS NOT NULL").all();
        const parents=new Set(runs.filter(r=>r.coverage==="pending" && origins.get(r.project)==="work" && !nonWork.has(r.project) &&
          (!only||only===r.project)).map(r=>r.parent));
        if(!parents.size)return;
        const samples=[];
        for(const row of usage.prepare(`SELECT project,json_extract(payload,'$.session') parent,
          json_extract(payload,'$.measuredAt') measured,json_extract(payload,'$.totalTokens') n,
          json_extract(payload,'$.currentModel') model,json_extract(payload,'$.client') client,
          json_extract(payload,'$.source') source FROM usage ORDER BY seq`).iterate()){
          if(!parents.has(row.parent))continue;
          const at=typeof row.measured==="string"?Date.parse(row.measured):NaN;
          samples.push({...row,at,project:hash("project:"+row.project)});
        }
        const allowExternal=(dest,source)=>origins.get(dest)==="work" && !nonWork.has(dest) &&
          !nonWork.has(source) && (!origins.has(source) || origins.get(source)==="work") && (!only || only===dest);
        for(const {project:id,external,...interval} of intervals(runs.filter(r=>parents.has(r.parent)),samples,allowExternal)){
          if(origins.get(id)==="work" && !nonWork.has(id) && inScope(id))
            (project(id)[external?"externalIntervals":"nativeIntervals"]??=[]).push(interval);
        }
      });
    }
    // Optional per-run route reasons; legacy databases have no table and every run stays unclassified.
    // Items count only for delivered runs (receipt/exit-ok). Reasons and counts are re-validated on read.
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='run_routes'").get())
      for(const {project:id,...row} of db.prepare(`SELECT r.project,r.client,x.reason,count(*) runs,
        sum(CASE WHEN r.state IN ('receipt','exit-ok') THEN x.local ELSE 0 END) localItems,
        sum(CASE WHEN r.state IN ('receipt','exit-ok') THEN x.remote ELSE 0 END) modelItems
        FROM runs r JOIN run_routes x ON x.id=r.id
        WHERE x.reason IN ('disabled','write','brief-preflight','write-preflight','write-or-unspecified','options','child-args','no-match','list-no-report','list-unresolved','local','consolidated','mixed','other-local')
        AND typeof(x.local)='integer' AND typeof(x.remote)='integer'
        AND x.local BETWEEN 0 AND 12 AND x.remote BETWEEN 0 AND 12 AND x.local+x.remote<=12
        AND (x.reason!='mixed' OR (x.local>0 AND x.remote>0))
        AND (x.reason NOT IN ('local','consolidated') OR (x.local>0 AND x.remote=0))
        AND (x.reason NOT IN ('write-preflight','brief-preflight') OR (x.local BETWEEN 1 AND 6 AND x.remote=1))
        AND (x.reason IN ('local','consolidated','mixed','write-preflight','brief-preflight') OR (x.local=0 AND x.remote=0))
        GROUP BY r.project,r.client,x.reason`).all()){
        if(inScope(id))(project(id).routing??=[]).push(row);
      }
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='run_arg_kind'").get()){
      for(const {project:id,reason,kind,client,runs} of db.prepare(`SELECT r.project,r.client,x.reason,k.kind,count(*) runs
        FROM runs r JOIN run_routes x ON x.id=r.id JOIN run_arg_kind k ON k.id=r.id
        WHERE x.reason IN ('child-args','no-match') GROUP BY r.project,r.client,x.reason,k.kind`).all()){
        if(reason==='child-args' && ARG_KINDS.includes(kind) && inScope(id))(project(id).childArgs??=[]).push({kind,client,runs});
        if(reason==='no-match' && DIRECT_REASONS.includes(kind) && inScope(id))(project(id).noMatch??=[]).push({kind,client,runs});
      }
    }
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='batch_claims'").get())
      for(const {project:id,...row} of db.prepare("SELECT r.project,count(*) reserved,count(b.run) summaries FROM batch_claims c JOIN runs r ON r.id=c.run LEFT JOIN batch_summaries b ON b.run=c.run GROUP BY r.project").all()){
        if(inScope(id) && origins.get(id)==="work" && !registryFailed && !nonWork.has(id))
          project(id).autoBatches=row;
      }
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='batch_requests'").get())
      for(const {project:id,retries} of db.prepare("SELECT r.project,count(*) retries FROM batch_requests q JOIN runs r ON r.id=q.run WHERE q.replacesRun IS NOT NULL GROUP BY r.project").all()){
        if(inScope(id) && origins.get(id)==="work" && !registryFailed && !nonWork.has(id))
          (project(id).autoBatches??={}).retries=retries;
      }
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mission_attempts'").get()){
      for(const {project:id,...row} of db.prepare("SELECT r.project,a.reason,count(*) calls,sum(a.ok=0) failed,sum(a.source='missing') missing,sum(a.source='archive') recovered,sum(CASE WHEN a.source!='missing' THEN a.tokens ELSE 0 END) knownTokens FROM mission_attempts a JOIN runs r ON a.run=r.id GROUP BY r.project,a.reason").all()){
        if(inScope(id) && origins.get(id)==="work" && !registryFailed && !nonWork.has(id) &&
           ["initial","local","silence","report","account"].includes(row.reason))
          (project(id).attemptReasons??=[]).push(row);
      }
    }
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='artifact_acceptance'").get())
      for(const {project:id,...row} of db.prepare("SELECT r.project,sum(a.status='accepted') accepted,sum(a.status='review') review FROM artifact_acceptance a JOIN runs r ON r.id=a.run GROUP BY r.project").all()){
        if(inScope(id) && origins.get(id)==="work" && !registryFailed && !nonWork.has(id))
          project(id).artifactAcceptance=row;
      }
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='review_deltas'").get())
      for(const {project:id,...row} of db.prepare("SELECT r.project,count(*) deliveries,sum(d.changed) changed,sum(d.same) same,sum(d.fresh) fresh FROM review_deltas d JOIN runs r ON r.id=d.run GROUP BY r.project").all()){
        if(inScope(id) && origins.get(id)==="work" && !registryFailed && !nonWork.has(id))
          project(id).reviewDelta=row;
      }
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='review_hints'").get())
      for(const {project:id,...row} of db.prepare("SELECT r.project,count(*) hints,sum(h.refs) refs FROM review_hints h JOIN runs r ON r.id=h.run GROUP BY r.project").all()){
        if(inScope(id) && origins.get(id)==="work" && !registryFailed && !nonWork.has(id))
          project(id).reviewHints=row;
      }
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='team_candidates'").get())
      for(const {project:id,mode,n} of db.prepare("SELECT r.project,t.mode,count(*) n FROM team_candidates t JOIN runs r ON r.id=t.run GROUP BY r.project,t.mode").all()){
        if(inScope(id) && origins.get(id)==="work" && !registryFailed && !nonWork.has(id) && ["solo","hint","discovered"].includes(mode))
          (project(id).teamDiscovery??={})[mode]=n;
      }
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='team_turns'").get())
      for(const {project:id,...row} of db.prepare(`SELECT project,client,count(*) turns,sum(runs) runs,
        sum(stream) streamTokens,sum(parentTokens) parentTokens FROM team_turns GROUP BY project,client`).all()){
        if(inScope(id) && origins.get(id)==="work" && !registryFailed && !nonWork.has(id))
          (project(id).teamTurns??=[]).push(row);
      }
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='windows'").get())
      for(const {project:id,...row} of db.prepare(`SELECT project,client,count(*) windows,sum(runs) runs,sum(attempts) attempts,
        sum(streamTokens) streamTokens,sum(missing) missing,sum(tokens) observedTokens FROM windows GROUP BY project,client`).all()){
        if(inScope(id))(project(id).delegationWindows??=[]).push(row);
      }
  });
  result.projects=[...projects.values()];
  if(skipped.size) result.excludedNonWork=skipped.size;
  if(registryFailed) result.originRegistryUnavailable=true;
  if(unmarked.size) result.unmarkedCatalogs=unmarked.size;
  return result;
}

// Auditable aggregate over valid WORK pairs only. Tokens already include coordination and failed retries
// inside each pair; USD exists only when every matched group carries a complete price. Never extrapolated.
export function netAggregate(report){
  const agg={schema:"pathos-n1nd-net-aggregate-v1",scope:"work",unit:"valid-pairs",pairs:0,groups:0,
    tokens:{base:0,n1nd:0,baseCoordination:0,n1ndCoordination:0,net:null},
    usd:{net:null,complete:false,pricedGroups:0,unpricedGroups:0},
    coverage:{projects:report.projects.length,attempts:0,pairedAttempts:0,unpairedAttempts:0,unpairedTokens:0,
      overlapExcludedPairs:0,pairsWithoutWindows:0,excludedNonWork:report.excludedNonWork||0,unavailable:report.unavailable||0,
      originRegistryUnavailable:report.originRegistryUnavailable===true,unmarkedCatalogs:report.unmarkedCatalogs||0},
    pool:{local:{calls:0,failed:0,ms:0},model:{calls:0,failed:0,streamTokens:0,missing:0,ms:0},
      // observedTokens is null with no recorded interval; coverage tells none/partial/complete (partial = lower bound).
      coordination:{calls:0,intervals:0,observedTokens:null,coverage:"none",overlapDiscardedTokens:0},results:{runs:0,withoutTurnWindow:0,byCoverage:{}},
      // Route reason per run (closed vocabulary). unclassified = runs without a valid route row (history).
      // Delivered items count only runs that ended in success, per client; no prompts, paths or free text.
      byOrigin:Object.fromEntries(["work","unmarked","lab","proof"].map(k=>[k,{runs:0,attempts:0,missing:0,streamTokens:0}])),
      coordinators:Object.fromEntries(["current","other","unknown"].map(k=>[k,{runs:0,attempts:0,missing:0,streamTokens:0,pendingWithoutStop:0}])),
      routing:{noMatch:{unclassified:0},childArgs:{unclassified:0},byReason:Object.fromEntries(["disabled","write","brief-preflight","write-preflight","write-or-unspecified","options","child-args","no-match","list-no-report",
        "list-unresolved","local","consolidated","mixed","other-local"].map(k=>[k,0])),unclassified:0,deliveredLocalItems:{},deliveredModelItems:{}},
      baseline:null,netTokens:null,savingsUsd:null,
      // Observed delegation windows between two manual usage marks: separate evidence, never summed with
      // net tokens, savings or explicit coordination, and never split per run.
      ...(report.intervalsRequested?{externalIntervals:{windows:0,runs:0,attempts:0,streamTokens:0,observedTokens:null},nativeIntervals:{windows:0,runs:0,attempts:0,streamTokens:0,observedTokens:null}}:{}),
      delegationWindows:{windows:0,runs:0,attempts:0,streamTokens:0,missing:0,observedTokens:null}},
    limits:["only valid verified direct/script vs plan/route/dispatch pairs with equal request, model and answer",
      "unpaired attempts and their tokens are reported, never netted","overlapping counter windows are not summed",
      "pool calls have no baseline: calls and coverage only, no savings",
      "delegation windows are observed between manual usage marks, not split per run and not added to net or coordination","laboratory, proof and excluded catalogs are out of scope",
      "pairs without counter windows (recorded before overlap checks) are excluded from the economy and counted",
      "catalogs without an origin mark are counted in unmarkedCatalogs; an unreadable origin registry excludes every catalog"]};
  let usd=0;
  const outcomes=new Map();
  for(const p of report.projects) for(const g of p.agents||[]){
    agg.coverage.attempts+=g.attempts;agg.coverage.pairedAttempts+=g.pairedAttempts||0;
    agg.coverage.unpairedAttempts+=g.unpaired;agg.coverage.unpairedTokens+=g.unpairedTokens||0;
    agg.coverage.overlapExcludedPairs+=g.overlapExcluded||0;
    agg.coverage.pairsWithoutWindows+=g.noWindows||0;
    if(!g.matched) continue;
    agg.groups++;agg.pairs+=g.matched;
    agg.tokens.base+=g.baseTokens;agg.tokens.n1nd+=g.n1ndTokens;
    agg.tokens.baseCoordination+=g.baseCoord;agg.tokens.n1ndCoordination+=g.n1ndCoord;
    if(g.netUsd===null) agg.usd.unpricedGroups++; else {agg.usd.pricedGroups++;usd+=g.netUsd;}
  }
  if(agg.pairs) agg.tokens.net=agg.tokens.base-agg.tokens.n1nd;
  if(agg.pairs&&!agg.usd.unpricedGroups){agg.usd.net=usd;agg.usd.complete=true;}
  for(const p of report.projects){
    for(const r of p.pool||[]){
      const t=r.mode==="local"?agg.pool.local:agg.pool.model;
      t.calls+=r.calls;t.failed+=r.failed;t.ms+=r.ms;
      if(t===agg.pool.model){t.streamTokens+=r.streamTokens;t.missing+=r.missing;}
      const c=agg.pool.coordination;
      c.calls+=r.calls;c.intervals+=r.intervals||0;
      if(valid(r.observedCoordTokens)) c.observedTokens=(c.observedTokens??0)+r.observedCoordTokens;
      c.overlapDiscardedTokens+=r.overlapTokens||0;
    }
    for(const r of p.results||[]){
      agg.pool.results.runs+=r.runs;
      const k=String(r.coverage??"unknown");
      agg.pool.results.byCoverage[k]=(agg.pool.results.byCoverage[k]||0)+r.runs;
      if(r.coverage!=="turn-window")agg.pool.results.withoutTurnWindow+=r.runs;
    }
    for(const r of p.outcomes||[]){
      if(r.origin!=="work"&&r.origin!=="unmarked")continue;
      const client=clients.includes(r.client)?r.client:"unknown";
      const state=OUTCOME_STATES.includes(r.state)?r.state:"unknown";
      const key=client+"|"+r.origin+"|"+state;
      if(!outcomes.has(key))outcomes.set(key,{client,origin:r.origin,state,runs:0,attempts:0,missing:0,streamTokens:0,withoutAttempt:0,retries:0});
      const row=outcomes.get(key);
      for(const k of ["runs","attempts","missing","streamTokens","withoutAttempt","retries"])if(valid(r[k]))row[k]+=r[k];
    }
    for(const r of p.coordinators||[]){
      if(Object.hasOwn(agg.pool.byOrigin,r.origin)){
        const sums=agg.pool.byOrigin[r.origin];
        for(const k of Object.keys(sums))if(valid(r[k]))sums[k]+=r[k];
      }
      const bucket=agg.pool.coordinators[r.relation];
      if(Object.hasOwn(agg.pool.coordinators,r.relation))
        for(const k of Object.keys(bucket))if(valid(r[k]))bucket[k]+=r[k];
    }
    const ro=agg.pool.routing;let classified=0,total=0;
    for(const r of p.noMatch||[]){
      if(DIRECT_REASONS.includes(r.kind) && valid(r.runs))
        ro.noMatch[r.kind]=(ro.noMatch[r.kind]||0)+r.runs;
    }
    for(const r of p.childArgs||[]){
      if(ARG_KINDS.includes(r.kind) && valid(r.runs))
        ro.childArgs[r.kind]=(ro.childArgs[r.kind]||0)+r.runs;
    }
    for(const r of p.results||[])total+=r.runs;
    for(const r of p.routing||[]){
      if(!Object.hasOwn(ro.byReason,r.reason)||!valid(r.runs))continue;
      ro.byReason[r.reason]+=r.runs;classified+=r.runs;
      const who=clients.includes(r.client)?r.client:"unknown";
      if(valid(r.localItems))ro.deliveredLocalItems[who]=(ro.deliveredLocalItems[who]||0)+r.localItems;
      if(valid(r.modelItems))ro.deliveredModelItems[who]=(ro.deliveredModelItems[who]||0)+r.modelItems;
    }
    ro.unclassified+=Math.max(0,total-classified);
  }
  agg.pool.attemptReasons=Object.fromEntries(["initial","local","silence","report","account"].map(k=>
    [k,{calls:0,failed:0,missing:0,recovered:0,knownTokens:0}]));
  for(const p of report.projects)for(const r of p.attemptReasons||[]){
    if(!Object.hasOwn(agg.pool.attemptReasons,r.reason))continue;
    const bucket=agg.pool.attemptReasons[r.reason];
    for(const key of Object.keys(bucket))if(valid(r[key]))bucket[key]+=r[key];
  }
  agg.pool.artifactAcceptance={accepted:0,review:0};
  for(const p of report.projects) for(const k of Object.keys(agg.pool.artifactAcceptance))
    if(valid(p.artifactAcceptance?.[k])) agg.pool.artifactAcceptance[k]+=p.artifactAcceptance[k];
  agg.pool.reviewDelta={deliveries:0,changed:0,same:0,fresh:0};
  for(const p of report.projects) for(const k of Object.keys(agg.pool.reviewDelta))
    if(valid(p.reviewDelta?.[k])) agg.pool.reviewDelta[k]+=p.reviewDelta[k];
  agg.pool.reviewHints={hints:0,refs:0};
  for(const p of report.projects) for(const k of ["hints","refs"])
    if(valid(p.reviewHints?.[k])) agg.pool.reviewHints[k]+=p.reviewHints[k];
  agg.pool.teamDiscovery={solo:0,hint:0,discovered:0};
  for(const p of report.projects) for(const k of Object.keys(agg.pool.teamDiscovery))
    if(valid(p.teamDiscovery?.[k])) agg.pool.teamDiscovery[k]+=p.teamDiscovery[k];
  agg.pool.autoBatches={reserved:0,summaries:0,retries:0};
  for(const p of report.projects) for(const k of ["reserved","summaries","retries"])
    if(valid(p.autoBatches?.[k])) agg.pool.autoBatches[k]+=p.autoBatches[k];
  const team=agg.pool.teamTurns={turns:0,runs:0,streamTokens:0,parentTokens:0,totalTokens:null};
  for(const p of report.projects) for(const w of p.teamTurns||[]){
    for(const k of ["turns","runs","streamTokens","parentTokens"]) if(valid(w[k])) team[k]+=w[k];
  }
  if(team.turns) team.totalTokens=team.streamTokens+team.parentTokens;
  for(const kind of ["nativeIntervals","externalIntervals"])
    for(const p of report.projects) for(const w of p[kind]||[]){
    const d=agg.pool[kind];
    if(!d)continue;
    for(const k of Object.keys(d))if(valid(w[k]))d[k]=(d[k]??0)+w[k];
  }
  for(const p of report.projects) for(const w of p.delegationWindows||[]){
    const d=agg.pool.delegationWindows;
    for(const k of Object.keys(d)) if(valid(w[k])) d[k]=(d[k]??0)+w[k];
  }
  agg.pool.results.byOutcome=[...outcomes.values()].sort((a,b)=>
    a.client.localeCompare(b.client)||a.origin.localeCompare(b.origin)||a.state.localeCompare(b.state));
  const {childArgs,noMatch,byReason}=agg.pool.routing;
  noMatch.unclassified=Math.max(0,byReason["no-match"]-Object.values(noMatch).reduce((a,b)=>a+b,0));
  childArgs.unclassified=Math.max(0,byReason["child-args"]-Object.values(childArgs).reduce((a,b)=>a+b,0));
  const c=agg.pool.coordination;
  c.coverage=!c.intervals?"none":c.intervals<c.calls?"partial":"complete";
  const {model,results,coordinators}=agg.pool;
  agg.pool.measurement={
    netTokensAvailable:agg.pairs>0,
    pairing:agg.pairs?"verified-pairs":agg.coverage.attempts?"no-valid-pairs":"no-paired-experiment",
    runsWithoutTurnWindow:results.withoutTurnWindow,
    pendingStop:Object.values(coordinators).reduce((n,r)=>n+r.pendingWithoutStop,0),
    missingModelUsage:model.missing,
    externalWindowsAdditive:false,
    manualWindowsAdditive:false
  };
  return agg;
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
