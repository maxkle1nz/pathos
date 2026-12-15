import { DIRECT_REASONS } from "./n1nd-reasons.mjs";
import { READ_ARG_REASONS as ARG_KINDS } from "./n1nd-read-args.mjs";
import {createHash,randomUUID} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {join} from "node:path";
import {mkdirSync} from "node:fs";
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
    CREATE TABLE IF NOT EXISTS stops(parent TEXT PRIMARY KEY,n INTEGER,project TEXT,model TEXT);
    CREATE TABLE IF NOT EXISTS marks(parent TEXT PRIMARY KEY,n INTEGER,project TEXT,model TEXT,mark TEXT,at INTEGER);
    CREATE TABLE IF NOT EXISTS windows(id TEXT PRIMARY KEY,project TEXT,client TEXT,model TEXT,runs INTEGER,
      attempts INTEGER,streamTokens INTEGER,missing INTEGER,tokens INTEGER,at INTEGER);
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
export async function runResult(tool,cwd,env,execute){
  if(env.PATHOS_N1ND_METRICS==="0"||!["codex","claude"].includes(tool))return execute(env);
  const run={id:randomUUID(),attempts:0,tokens:0,missing:0,receipt:null};
  const home=missionDataHome(env);
  let db,code;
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
        // Same transaction; a failed route insert never costs the closing update.
        if(updated.changes===1 && route)try{
          end.prepare("INSERT OR IGNORE INTO run_routes VALUES(?,?,?,?)").run(run.id,route.reason,route.local,route.remote);
          if((route.reason==="child-args" && ARG_KINDS.includes(run.route.kind)) ||
             (route.reason==="no-match" && DIRECT_REASONS.includes(run.route.kind)))
            end.prepare("INSERT OR IGNORE INTO run_arg_kind VALUES(?,?)").run(run.id,run.route.kind);
        }catch{}
        end.exec("COMMIT");
      }catch(e){try{end.exec("ROLLBACK");}catch{}throw e;}
    }catch{}finally{end?.close();}
  }
}
export function linkStop(home,project,m,session){
  if(!session||!m||m.source!=="native-"+m.client||!Number.isSafeInteger(m.totalTokens)||m.totalTokens<0||!m.currentModel)return;

  const db=database(home),parent=hash(m.client+":"+session);
  try{
    db.exec("BEGIN IMMEDIATE");
    const last=db.prepare("SELECT * FROM stops WHERE parent=?").get(parent);

    const pending=db.prepare("SELECT id,project,ended FROM runs WHERE parent=? AND coverage='pending'").all(parent);
    const single=pending.length===1 && pending[0].ended && pending[0].project===project &&
      last?.project===project && last.n<m.totalTokens && last.model===m.currentModel;
    db.prepare("UPDATE runs SET coord=?,coverage=? WHERE parent=? AND coverage='pending'")
      .run(single?m.totalTokens-last.n:null,single?"turn-window":!last?"no-baseline":"ambiguous",parent);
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
