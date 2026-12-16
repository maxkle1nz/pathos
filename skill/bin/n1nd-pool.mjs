import {DatabaseSync} from "node:sqlite";
import {join} from "node:path";
import {mkdirSync} from "node:fs";
import {missionDataHome} from "./mission.mjs";

export async function coordinator(env){
  if(!env.PATHOS_N1ND_COORD_SESSION||env.PATHOS_N1ND_METRICS==="0") return;
  try {
    const {meterSample}=await import("./n1nd.mjs");
    return (await meterSample(env.PATHOS_N1ND_COORD_CLIENT||"codex",env.PATHOS_N1ND_COORD_SESSION)).metric;
  }catch{return;}
}
export function attempt(tool,cwd,env,local=false,before){
  const start=performance.now();
  let tokens=0,records=0,invalid=false;
  return {
    line(line,extra=0){
      let event;
      try{event=JSON.parse(line);}catch{return;}
      if(event?.type!==(tool==="codex"?"turn.completed":"result")) return;
      const u=event.usage;
      const a=[u?.input_tokens,u?.output_tokens];
      if(tool==="claude") a.push(u?.cache_read_input_tokens??0,u?.cache_creation_input_tokens??0,extra);
      if(!a.every(n=>Number.isSafeInteger(n)&&n>=0)){invalid=true;return;}
      tokens+=a.reduce((x,y)=>x+y,0);
      records++;
    },
    async finish(success){
      if(env.PATHOS_N1ND_METRICS==="0"||!["codex","claude"].includes(tool))return;
      if(env.n1ndRun){
        const run=env.n1ndRun;
        (run.details??=[]).push({reason:local?"local":run.reason||"initial",tokens,
          source:local?"local":!records||invalid?"missing":"stream",ok:!!success});
        env.n1ndRun.attempts++;
        env.n1ndRun.tokens+=tokens;
        if(!local&&(!records||invalid)) env.n1ndRun.missing++;
      }
      let db;
      try{
        const {markScope}=await import("./n1nd.mjs");
        const after=before && await coordinator(env);
        const project=markScope(cwd,env); // origin verified and marked before the first write
        const home=missionDataHome(env);
        mkdirSync(home,{recursive:true,mode:0o700});
        db=new DatabaseSync(join(home,"n1nd-pool.sqlite"),{timeout:300});
        db.exec("PRAGMA trusted_schema=OFF;CREATE TABLE IF NOT EXISTS attempts(project TEXT,client TEXT,mode TEXT,calls INTEGER,failed INTEGER,streamTokens INTEGER,missing INTEGER,ms REAL,PRIMARY KEY(project,client,mode))");
        db.exec("BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS coordination(session TEXT,start INTEGER,end INTEGER,project TEXT,client TEXT,mode TEXT,PRIMARY KEY(session,start))");
        if(before && after && before.session===after.session && before.currentModel===after.currentModel &&
          after.totalTokens>before.totalTokens && !db.prepare("SELECT 1 FROM coordination WHERE session=? AND start<? AND end>?").get(before.session,after.totalTokens,before.totalTokens))
          db.prepare("INSERT INTO coordination VALUES(?,?,?,?,?,?)").run(before.session,before.totalTokens,after.totalTokens,project,tool,local?"local":"model");
        db.prepare(`INSERT INTO attempts VALUES(?,?,?,1,?,?,?,?) ON CONFLICT(project,client,mode)
          DO UPDATE SET calls=calls+1,failed=failed+excluded.failed,streamTokens=streamTokens+excluded.streamTokens,
          missing=missing+excluded.missing,ms=ms+excluded.ms`).run(project,tool,local?"local":"model",+!success,tokens,
          +(!local&&(!records||invalid)),performance.now()-start);
        db.exec("COMMIT");
      }catch{/* optional measurement */}finally{db?.close();}
    }
  };
}
