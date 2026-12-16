import { DIRECT_REASONS } from "./n1nd-reasons.mjs";
import { READ_ARG_REASONS as ARG_KINDS } from "./n1nd-read-args.mjs";
import {createHash,randomUUID} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {join} from "node:path";
import {mkdirSync,lstatSync} from "node:fs";
import {missionDataHome} from "./mission.mjs";
import {metricClient} from "./n1nd-metrics.mjs";
const hash=s=>createHash("sha256").update(s).digest("hex");
function database(home){
  mkdirSync(home,{recursive:true,mode:0o700});
  const db=new DatabaseSync(join(home,"n1nd-results.sqlite"),{timeout:350});
  db.exec(`PRAGMA trusted_schema=OFF; CREATE TABLE IF NOT EXISTS runs(
    id TEXT PRIMARY KEY,project TEXT,client TEXT,parent TEXT,started INTEGER,ended INTEGER,
    state TEXT,attempts INTEGER,tokens INTEGER,missing INTEGER,receipt TEXT,coord INTEGER,coverage TEXT);
    CREATE INDEX IF NOT EXISTS pending ON runs(parent,coverage);
    CREATE TABLE IF NOT EXISTS artifact_acceptance(run TEXT PRIMARY KEY,status TEXT,operation TEXT,reason TEXT,proof TEXT);
    CREATE TABLE IF NOT EXISTS mission_links(run TEXT PRIMARY KEY,mission TEXT,registration TEXT);
    CREATE INDEX IF NOT EXISTS mission_runs ON mission_links(mission);
    CREATE TABLE IF NOT EXISTS mission_attempts(run TEXT,idx INTEGER,mission TEXT,reason TEXT,source TEXT,tokens INTEGER,ok INTEGER,PRIMARY KEY(run,idx));
    CREATE INDEX IF NOT EXISTS mission_lookup ON mission_attempts(mission);
    CREATE TABLE IF NOT EXISTS stops(parent TEXT PRIMARY KEY,n INTEGER,project TEXT,model TEXT);
    CREATE TABLE IF NOT EXISTS marks(parent TEXT PRIMARY KEY,n INTEGER,project TEXT,model TEXT,mark TEXT,at INTEGER);
    CREATE TABLE IF NOT EXISTS windows(id TEXT PRIMARY KEY,project TEXT,client TEXT,model TEXT,runs INTEGER,
      attempts INTEGER,streamTokens INTEGER,missing INTEGER,tokens INTEGER,at INTEGER);
    CREATE TABLE IF NOT EXISTS batch_claims(groupKey TEXT,slot INTEGER,total INTEGER,run TEXT UNIQUE,PRIMARY KEY(groupKey,slot));
    CREATE TABLE IF NOT EXISTS review_sources(run TEXT,ref TEXT,digest TEXT,report TEXT,PRIMARY KEY(run,ref));
    CREATE INDEX IF NOT EXISTS review_ref ON review_sources(ref);
    CREATE TABLE IF NOT EXISTS review_deltas(run TEXT PRIMARY KEY,changed INTEGER,same INTEGER,fresh INTEGER);
    CREATE TABLE IF NOT EXISTS review_hints(run TEXT PRIMARY KEY,refs INTEGER);
    CREATE TABLE IF NOT EXISTS team_candidates(run TEXT PRIMARY KEY,mode TEXT);
    CREATE TABLE IF NOT EXISTS batch_requests(run TEXT PRIMARY KEY,fingerprint TEXT,replacesRun TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS batch_summaries(run TEXT PRIMARY KEY,digest TEXT);
    CREATE TABLE IF NOT EXISTS team_slots(run TEXT PRIMARY KEY,groupKey TEXT,total INTEGER,slot INTEGER,digest TEXT);
    CREATE INDEX IF NOT EXISTS team_lookup ON team_slots(groupKey);
    CREATE TABLE IF NOT EXISTS team_turns(id TEXT PRIMARY KEY,project TEXT,client TEXT,runs INTEGER,stream INTEGER,parentTokens INTEGER);
    CREATE TABLE IF NOT EXISTS run_arg_kind(id TEXT PRIMARY KEY,kind TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS run_routes(id TEXT PRIMARY KEY,reason TEXT NOT NULL,local INTEGER NOT NULL,remote INTEGER NOT NULL);`);
  return db;
}
// Route reason per RUN (not per attempt). Closed vocabulary; only counts are numeric, never text.
export const ROUTE_REASONS=["disabled","write","brief-preflight","write-preflight","write-or-unspecified","options","child-args","no-match","list-no-report",
  "list-unresolved","local","consolidated","mixed","other-local"];
const count=x=>Number.isSafeInteger(x)&&x>=0&&x<=12;
// Returns {reason,local,remote} or null (no row = unclassified). Items matter only for local and mixed.
export function routeOf(route){
  try{
    const reason=route?.reason;
    if(typeof reason!=="string"||!ROUTE_REASONS.includes(reason))return null;
    if(reason!=="local"&&reason!=="consolidated"&&reason!=="mixed"&&reason!=="write-preflight"&&reason!=="brief-preflight")return {reason,local:0,remote:0};
    const {local,remote}=route;
    return count(local)&&count(remote)&&local>0&&local+remote<=12&&(["write-preflight","brief-preflight"].includes(reason)?remote===1&&local<=6:reason==="mixed"?remote>0:remote===0)?{reason,local,remote}:null;
  }catch{return null;}
}
export function identity(env){
  const client=env.PATHOS_N1ND_COORD_SESSION?(env.PATHOS_N1ND_COORD_CLIENT||"codex"):metricClient(env);
  const id=env.PATHOS_N1ND_COORD_SESSION||({codex:env.CODEX_THREAD_ID||env.CODEX_SESSION_ID,
    claude:env.CLAUDE_SESSION_ID||env.CLAUDE_CODE_SESSION_ID,hermes:env.HERMES_SESSION_ID})[client];
  return id?hash(client+":"+id):null;
}
const missionKey=id=>typeof id==="string" && /^[a-z0-9][a-z0-9._-]{0,95}$/.test(id)?hash("mission:"+id):null;
const integer=n=>Number.isSafeInteger(n)&&n>=0;
export function measuredAttempt(run,entry){
  const a=run.archive,u=a?.usage;
  // A retry can share a session. Never split a session total or add it to a partial stream.
  if(entry.source!=="missing" || run.attempts!==1 || run.details.length!==1 || !entry.ok ||
     !a?.automaticPool || a.id!==run.mission || a.finalState!=="DONE" || a.usageStatus!=="measured" ||
     u?.source!=="telemetry" || !run.announced || a.sessionId!==run.announced || u.sessionId!==run.announced ||
     a.poolRun?.sessionId!==run.announced || !a.account?.home || !integer(u.totalTokens) || u.totalTokens<=0 ||
     u.totalTokens<entry.tokens)return entry;
  const parts=[u.inputTokens,u.outputTokens,u.cacheReadTokens,u.cacheCreationTokens];
  return parts.every(integer)&&parts.reduce((x,y)=>x+y,0)===u.totalTokens ?
    {...entry,source:"archive",tokens:u.totalTokens}:entry;
}
export function missionAttempts(home,project,id){
  const key=missionKey(id);
  if(!key)throw Error("Expected a mission ID");
  const file=join(home,"n1nd-results.sqlite");
  if(!lstatSync(file,{throwIfNoEntry:false})?.isFile())return null;
  const db=new DatabaseSync(file,{readOnly:true,timeout:300});
  try{
    db.exec("PRAGMA trusted_schema=OFF");
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mission_attempts'").get())return null;
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mission_links'").get())return null;
    const rows=db.prepare("SELECT l.run,l.registration,a.idx,a.reason,a.source,a.tokens,a.ok,r.client,r.state,r.attempts,r.coverage FROM mission_links l JOIN runs r ON l.run=r.id LEFT JOIN mission_attempts a ON a.run=l.run AND a.mission=l.mission WHERE r.project=? AND l.mission=? ORDER BY r.started,r.id,a.idx").all(project,key);
    if(!rows.length)return null;
    const registrations=new Set(rows.map(r=>r.registration));
    if(registrations.size!==1 || registrations.has(null))return null;
    const artifacts=db.prepare("SELECT 1 FROM sqlite_master WHERE name='artifact_acceptance'").get()
      ?db.prepare("SELECT status,operation,reason,proof FROM artifact_acceptance WHERE run=?"):null;
    const runs=[];
    let previous;
    for(const r of rows){
      if(previous!==r.run){
        previous=r.run;
        const artifactAcceptance=artifacts?.get(r.run);
        runs.push({artifactAcceptance,client:r.client,state:r.state,expected:r.attempts,coverage:r.coverage,
          attempts:[]});
      }
      if(r.idx===null)continue;
      const list=runs.at(-1).attempts;
      if(r.idx!==list.length || !integer(r.tokens) || !["initial","local","silence","report","account"].includes(r.reason) ||
        !["stream","archive","local","missing"].includes(r.source))throw Error("Invalid attempt record");
      list.push({reason:r.reason,source:r.source,success:!!r.ok,tokens:r.source==="missing"?null:r.tokens});
    }
    const sources=[...new Set(runs.flatMap(r=>r.attempts.map(a=>a.source)))];
    const full=sources.filter(s=>s!=="local").length<=1 && runs.every(r=>r.state!=="running" &&
      r.expected>0 && r.expected===r.attempts.length && r.attempts.every(a=>a.tokens!==null));
    const total=full?runs.flatMap(r=>r.attempts).reduce((n,a)=>n+a.tokens,0):null;
    return {runs,sources,executorTokens:integer(total)?total:null,coordinationTokens:null,netTokens:null};
  }finally{db.close();}
}
export async function runResult(tool,cwd,env,execute){
  if(env.PATHOS_N1ND_METRICS==="0"||!["codex","claude"].includes(tool))return execute(env);
  const run={id:randomUUID(),attempts:0,tokens:0,missing:0,receipt:null};
  const home=missionDataHome(env);
  run.bindMission=(id,registration)=>{
    const key=missionKey(id);
    if(!key || !registration || run.mission)return;
    let link;
    try{
      link=database(home);
      link.prepare("INSERT INTO mission_links SELECT id,?,? FROM runs WHERE id=?").run(key,hash(registration),run.id);
      run.mission=id;
    }catch{/* optional telemetry */}finally{link?.close();}
  };
  let db,code,last=false,recorded=false;
  try{
    const {markScope}=await import("./n1nd.mjs");
    const project=markScope(cwd,env); // origin verified and marked before the first write
    db=database(home);
    db.prepare("INSERT INTO runs VALUES(?,?,?,?,?,NULL,'running',0,0,0,NULL,NULL,?)")
      .run(run.id,project,tool,identity(env),Date.now(),identity(env)?"pending":"unknown");
  }catch{}finally{db?.close();}
  try{
    const tagged={...env};
    Object.defineProperty(tagged,"n1ndRun",{value:run});
    code=await execute(tagged);
    return code;
  }finally{
    let end;
    try{
      end=database(home);
      const route=routeOf(run.route);
      end.exec("BEGIN IMMEDIATE");
      try{
        const updated=end.prepare("UPDATE runs SET ended=?,state=?,attempts=?,tokens=?,missing=?,receipt=? WHERE id=?")
          .run(Date.now(),code===0?(run.receipt?"receipt":"exit-ok"):"failed",run.attempts,run.tokens,run.missing,run.receipt,run.id);
        if(updated.changes===1 && run.details?.length===run.attempts){
          end.exec("SAVEPOINT metering");
          try{
            const add=end.prepare("INSERT INTO mission_attempts VALUES(?,?,?,?,?,?,?)");
            for(const [i,raw] of run.details.entries()){
              const a=measuredAttempt(run,raw);
              add.run(run.id,i,missionKey(run.mission),a.reason,a.source,a.tokens,+a.ok);
            }
            end.exec("RELEASE metering");
          }catch{end.exec("ROLLBACK TO metering; RELEASE metering");}
        }
        if(updated.changes===1 && code===0 && run.artifact){
          const {status,operation,reason,proof}=run.artifact;
          end.prepare("INSERT INTO artifact_acceptance SELECT run,?,?,?,? FROM mission_links WHERE run=?")
            .run(status,operation,reason,proof,run.id);
        }
        if(updated.changes===1 && code===0 && run.group){
          const {key,total,index,digest}=run.group;
          end.prepare("INSERT INTO team_slots VALUES(?,?,?,?,?)").run(run.id,key,total,index,digest);
          if(run.batch){
            const n=end.prepare("SELECT count(*) n FROM batch_claims c JOIN team_slots s ON c.run=s.run WHERE c.groupKey=? AND c.total=?").get(key,total).n;
            last=n===total;
          }
        }
        // Same transaction; a failed route insert never costs the closing update.
        if(updated.changes===1 && route)try{
          end.prepare("INSERT OR IGNORE INTO run_routes VALUES(?,?,?,?)").run(run.id,route.reason,route.local,route.remote);
          if((route.reason==="child-args" && ARG_KINDS.includes(run.route.kind)) ||
             (route.reason==="no-match" && DIRECT_REASONS.includes(run.route.kind)))
            end.prepare("INSERT OR IGNORE INTO run_arg_kind VALUES(?,?)").run(run.id,run.route.kind);
        }catch{}
        if(updated.changes===1 && count(run.reviewRefs) && run.reviewRefs>0 && run.attempts>0)
          end.prepare("INSERT INTO review_hints VALUES(?,?)").run(run.id,run.reviewRefs);
        if(updated.changes===1 && code===0 && run.reviewProof && run.attempts>0){
          const {rows,report,counts}=run.reviewProof;
          const save=end.prepare("INSERT INTO review_sources VALUES(?,?,?,?)");
          for(const row of rows)save.run(run.id,row.ref,row.digest,report);
          end.prepare("INSERT INTO review_deltas VALUES(?,?,?,?)").run(run.id,...counts);
        }
        end.exec("COMMIT");
        recorded=true;
      }catch(e){try{end.exec("ROLLBACK");}catch{}throw e;}
    }catch{}finally{end?.close();}
    if(run.batch && code===0){
      if(!recorded || !run.group) throw Error("Relatório automático sem recibo válido. Revise o lote.");
      if(last){
        const digest=await run.batch();
        const db=database(home);
        try { db.prepare("INSERT INTO batch_summaries VALUES(?,?)").run(run.id,digest); }
        finally { db.close(); }
      }
    }
  }
}
export function linkStop(home,project,m,session){
  if(!session||!m||m.source!=="native-"+m.client||!Number.isSafeInteger(m.totalTokens)||m.totalTokens<0||!m.currentModel||
     (m.session && hash(m.client+":"+session)!==m.session))return;

  const db=database(home),parent=hash(m.client+":"+session);
  try{
    db.exec("BEGIN IMMEDIATE");
    const last=db.prepare("SELECT * FROM stops WHERE parent=?").get(parent);

    const pending=db.prepare("SELECT id,project,ended,state,missing,tokens FROM runs WHERE parent=? AND coverage='pending'").all(parent);
    // An entire native turn is one observation, never prorated or added to manual windows.
    const team = pending.length>1 && last?.project===project && last.model===m.currentModel &&
        last.n<m.totalTokens &&
        pending.every(r=>r.ended && r.project===project && !r.missing &&
          Number.isSafeInteger(r.tokens) && r.tokens>=0 && ["receipt","exit-ok","failed"].includes(r.state));
    if(team) {
      db.prepare("INSERT OR IGNORE INTO team_turns VALUES(?,?,?,?,?,?)").run(
        hash(parent+":"+last.n+":"+m.totalTokens),project,m.client,pending.length,
        pending.reduce((n,r)=>n+r.tokens,0),m.totalTokens-last.n);
    }
    const single=pending.length===1 && pending[0].ended && pending[0].project===project &&
      last?.project===project && last.n<m.totalTokens && last.model===m.currentModel;
    db.prepare("UPDATE runs SET coord=?,coverage=? WHERE parent=? AND coverage='pending'")
      .run(single?m.totalTokens-last.n:null,single?"turn-window":team?"team-window":!last?"no-baseline":"ambiguous",parent);
    db.prepare("INSERT OR REPLACE INTO stops VALUES(?,?,?,?)").run(parent,m.totalTokens,project,m.currentModel);
    db.exec("COMMIT");
  }finally{db.close();}
}
// Optional second boundary: an explicit manual `usage sample` mark. Aggregates several complete runs of the
// same session, model and project between two marks into ONE window row. Tokens are never split per run and
// never touch runs.coord, so Stop attribution and this window cannot count the same tokens twice.
// First mark, identical mark, counter reset, other project/model, straddling, running or failed runs: no window.
export function linkMark(home,project,m,session,mark){
  if(!session||!m||m.source!=="native-"+m.client||!Number.isSafeInteger(m.totalTokens)||m.totalTokens<0||!m.currentModel||
    (m.session && hash(m.client+":"+session)!==m.session)||
    typeof mark!=="string"||!mark||!/^[a-f0-9]{64}$/.test(project))return "invalid";
  const db=database(home),parent=hash(m.client+":"+session),markKey=hash(mark),model=hash(m.currentModel);
  let status="no-baseline";
  try{
    db.exec("BEGIN IMMEDIATE");
    const now=Date.now(),last=db.prepare("SELECT * FROM marks WHERE parent=?").get(parent);
    if(last){
      if(last.n===m.totalTokens && last.project===project && last.model===model)status="identical";
      else if(m.totalTokens<last.n)status="counter-reset";
      else if(last.mark===markKey)status="repeated-label";
      else if(last.project!==project||last.model!==model)status="diverged";
      else{
        const runs=db.prepare("SELECT project,state,ended,started,attempts,tokens,missing FROM runs WHERE parent=? AND (ended IS NULL OR ended>?)")
          .all(parent,last.at);
        const inside=runs.filter(r=>r.started>last.at);
        if(runs.length!==inside.length)status="straddling";
        else if(inside.some(r=>r.ended===null||r.ended>now||!["receipt","exit-ok"].includes(r.state)||r.project!==project))status="incomplete";
        else if(inside.length<2)status="single-run";
        else{
          const sum=k=>inside.reduce((n,r)=>n+(r[k]||0),0);
          const r=db.prepare("INSERT OR IGNORE INTO windows VALUES(?,?,?,?,?,?,?,?,?,?)")
            .run(hash(parent+":"+last.n+":"+m.totalTokens),project,m.client,model,inside.length,sum("attempts"),
              sum("tokens"),sum("missing"),m.totalTokens-last.n,now);
          status=r.changes?"window":"duplicate";
        }
      }
    }
    if(status!=="identical")db.prepare("INSERT OR REPLACE INTO marks VALUES(?,?,?,?,?,?)").run(parent,m.totalTokens,project,model,markKey,now);
    db.exec("COMMIT");
    return status;
  }catch(e){try{db.exec("ROLLBACK");}catch{}return "failed";}finally{db.close();}
}

export function teamKey(cwd,group,origin){
  return hash(JSON.stringify([cwd,group,origin||"unmarked"]));
}
export function teamMembers(home,key){
  const db=database(home);
  try {
    const members=db.prepare("SELECT total,slot,digest FROM team_slots WHERE groupKey=? ORDER BY slot LIMIT 13").all(key);
    if(members.length<2 || members.length>12 ||
       members.some((r,i)=>r.slot!==i+1 || r.total!==members.length || !/^[a-f0-9]{64}$/.test(r.digest)))
      throw Error("Missão incompleta ou ambígua. Confira os relatórios e use um identificador único por lote.");
    return members.map(r=>r.digest);
  } finally { db.close(); }
}

// A concurrent sibling is a hint only. No prompts, paths or session IDs are stored here.
export function noteCandidate(home,run){
  let db;
  try{
    db=database(home);
    db.exec("BEGIN IMMEDIATE");
    const peer=db.prepare(`SELECT 1 FROM runs me JOIN runs other
      ON me.parent=other.parent AND me.project=other.project AND other.id<>me.id
      JOIN team_candidates t ON t.run=other.id
      WHERE me.id=? AND other.state='running' AND other.started>=? AND t.mode IN ('solo','hint') LIMIT 1`)
      .get(run.id,Date.now()-1800000);
    db.prepare("INSERT INTO team_candidates VALUES(?,?)").run(run.id,peer?"hint":"solo");
    db.exec("COMMIT");
    return !!peer;
  }catch{return false;}finally{db?.close();}
}

export function reserveBatch(home,key,batch,run,nextSlot,check,fingerprint,verify){
  const db=database(home);
  try{
    db.exec("BEGIN IMMEDIATE");
    if(!db.prepare("SELECT 1 FROM runs WHERE id=? AND state='running'").get(run.id))
      throw Error("Lote sem registro de execução.");
    const rows=db.prepare("SELECT slot,total FROM batch_claims WHERE groupKey=?").all(key);
    if(rows.some(r=>r.total!==batch.total) ||
       db.prepare("SELECT 1 FROM team_slots s LEFT JOIN batch_claims c ON c.run=s.run WHERE s.groupKey=? AND c.run IS NULL").get(key))
      throw Error("Nome de lote já reservado com outra configuração.");
    const occupied=rows.map(r=>r.slot);
    const index=batch.retry ?? batch.position ?? nextSlot(batch,occupied);
    if(batch.position && occupied.includes(index)) throw Error("Posição de equipe já reservada.");
    const scope=db.prepare("SELECT parent FROM runs WHERE id=?").get(run.id).parent;
    const members=db.prepare(`SELECT t.mode,r.parent FROM batch_claims c JOIN runs r ON r.id=c.run
      LEFT JOIN team_candidates t ON t.run=c.run WHERE c.groupKey=?`).all(key);
    const discovered=batch.position || members.some(m=>m.mode==="discovered");
    if(discovered){
      if(!scope || (!batch.position && !batch.retry) ||
         members.some(m=>m.mode!=="discovered" || m.parent!==scope))
        throw Error("Equipe de outro delegador ou lote incompatível.");
      db.prepare("INSERT INTO team_candidates VALUES(?,'discovered')").run(run.id);
    }
    let previous=null;
    if(batch.retry!==undefined){
      const old=db.prepare(`SELECT c.run,r.state,q.fingerprint,s.run delivered FROM batch_claims c
        JOIN runs r ON r.id=c.run JOIN batch_requests q ON q.run=c.run
        LEFT JOIN team_slots s ON s.run=c.run WHERE c.groupKey=? AND c.slot=?`).get(key,index);
      if(!old || old.state!=="failed" || old.delivered || !fingerprint || fingerprint!==old.fingerprint)
        throw Error("Retomada exige posição com falha confirmada e o mesmo pedido verificável.");
      check(batch.files[index-1]);
      for(const s of db.prepare("SELECT slot,digest FROM team_slots WHERE groupKey=?").all(key))
        verify(batch.files[s.slot-1],s.digest);
      previous=old.run;
    }
    check(batch.summary);
    batch.files.forEach((file,i)=>{if(!occupied.includes(i+1))check(file);});
    // Move only the failed claim. Keep every attempt in runs for accounting.
    db.prepare("INSERT INTO batch_requests VALUES(?,?,?)").run(run.id,fingerprint ?? null,previous);
    if(previous) db.prepare("UPDATE batch_claims SET run=? WHERE run=?").run(run.id,previous);
    else db.prepare("INSERT INTO batch_claims VALUES(?,?,?,?)").run(key,index,batch.total,run.id);
    db.exec("COMMIT");
    return batch.files[index-1];
  }finally{db.close();}
}


// Compare against the most recent stable delivery of each file, never a prior verdict.
export async function prepareReview(home,cwd,origin,run,hint){
  const {reviewSnapshot,reviewDelta}=await import("./n1nd-brief-file.mjs");
  const current=await reviewSnapshot(cwd,hint);
  const db=database(home);
  const prior=[],rows=[];
  try{
    const find=db.prepare(`SELECT s.digest FROM review_sources s JOIN runs r ON r.id=s.run
      JOIN runs me ON me.id=? AND me.project=r.project
      WHERE s.ref=? AND r.ended<=me.started AND r.state IN ('receipt','exit-ok')
      ORDER BY r.ended DESC,r.rowid DESC LIMIT 1`);
    for(const {file,digest} of current){
      const ref=hash(JSON.stringify([cwd,origin||"unmarked",file]));
      rows.push({ref,digest});
      const old=find.get(run.id,ref);
      if(old)prior.push({file,digest:old.digest});
    }
  }finally{db.close();}
  const {changed,same,added}=reviewDelta(prior,current);
  const counts=[changed.length,same.length,added.length];
  const note=prior.length ? "\n[N1ND] Desde a última entrega registrada de cada arquivo: "+
    (changed.length?"mudaram "+changed.join(", ")+". ":"")+same.length+" idênticos, "+added.length+
    " sem histórico. A comparação é de bytes. Revise todo o escopo e as dependências autorizadas." : "";
  return {note,async finish(message){
    const after=await reviewSnapshot(cwd,hint);
    if(reviewDelta(current,after).same.length===current.length)
      run.reviewProof={rows,counts,report:hash(message)};
  }};
}
