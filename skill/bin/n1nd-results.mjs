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
    CREATE TABLE IF NOT EXISTS stops(parent TEXT PRIMARY KEY,n INTEGER,project TEXT,model TEXT);`);
  return db;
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
      end.prepare("UPDATE runs SET ended=?,state=?,attempts=?,tokens=?,missing=?,receipt=? WHERE id=?")
        .run(Date.now(),code===0?(run.receipt?"receipt":"exit-ok"):"failed",run.attempts,run.tokens,run.missing,run.receipt,run.id);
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
