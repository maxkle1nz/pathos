import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {createHash,randomUUID} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {existsSync,mkdirSync,realpathSync} from "node:fs";
import {join} from "node:path";
import {request} from "node:http";
import {createInterface} from "node:readline";
import {setTimeout as wait} from "node:timers/promises";
import {openReader} from "./n1nd-loop.mjs";
const key=root=>createHash("sha256").update(realpathSync(root)).digest("hex");
function registry(home){
  mkdirSync(home,{recursive:true,mode:0o700});
  const db=new DatabaseSync(join(home,"n1nd-listeners.sqlite"),{timeout:1200});
  db.exec("PRAGMA trusted_schema=OFF;PRAGMA secure_delete=ON;CREATE TABLE IF NOT EXISTS readers(root TEXT PRIMARY KEY,port INTEGER,token TEXT,instance TEXT)");
  return db;
}
export async function serve(root,home,read,idle=90000){
  const db=registry(home),id=key(root),instance=randomUUID();
  let timer;
  const s=await openReader(root,(file,query,client)=>{
    if(!["codex","claude","hermes","unknown"].includes(client)) throw Error("client");
    timer.refresh();
    return {...read(file,query,client),instance};
  });
  const close=()=>{
    clearTimeout(timer);s.close();
    try{db.prepare("DELETE FROM readers WHERE root=? AND instance=?").run(id,instance);}finally{db.close();}
  };
  timer=setTimeout(close,idle);
  if(!db.prepare("INSERT OR IGNORE INTO readers VALUES(?,?,?,?)").run(id,s.port,s.token,instance).changes) close();
  return close;
}
function send(row,line){
  return new Promise((resolve,reject)=>{
    const r=request({hostname:"127.0.0.1",port:row.port,method:"POST",path:"/read",headers:{Authorization:"Bearer "+row.token}},res=>{
      let body="";
      res.setEncoding("utf8").on("data",x=>body+=x).on("error",reject).on("end",()=>{
        try{
          const result=JSON.parse(body);
          if(result.instance!==row.instance) throw Error();
          resolve(result);
        }catch{reject(Error("Rejected local read"));}
      });
    });
    r.on("error",reject).setTimeout(4000,()=>r.destroy()).end(line);
  });
}
export async function shared(root,home,client,input=process.stdin,output=process.stdout,scope){
  const db=registry(home),id=key(root);
  let row;
  try{
    for await(const line of createInterface({input,crlfDelay:Infinity})){
      try{
        if(Buffer.byteLength(line)>3800) throw Error();
        const {file,query}=JSON.parse(line);
        for(let i=0;i<2;i++){
          row??=db.prepare("SELECT * FROM readers WHERE root=?").get(id);
          if(!row){
            const child=spawn(process.execPath,[fileURLToPath(new URL("./n1nd-worker.mjs",import.meta.url)),home,scope?.home??home,scope?.origin??"work"],{
              cwd:root,windowsHide:true,stdio:"ignore",detached:true,
              env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE,LOCALAPPDATA:process.env.LOCALAPPDATA}});
            child.on("error",()=>{});child.unref();
            for(let j=0;j<80&&!row;j++){
              await wait(25);
              row=db.prepare("SELECT * FROM readers WHERE root=?").get(id);
            }
            if(!row) throw Error();
          }
          try{
            const result=await send(row,JSON.stringify({file,query,client}));
            if(!output.write(JSON.stringify(result)+"\n")) await new Promise(ok=>output.once("drain",ok));
            break;
          }catch(e){
            if(i||e.code!=="ECONNREFUSED") throw e;
            db.prepare("DELETE FROM readers WHERE root=? AND instance=?").run(id,row.instance);
            row=null;
          }
        }
      }catch{output.write('{"error":"invalid or unavailable"}\n');}
    }
  }finally{db.close();}
}

export async function warm(root,home,client,file,query){
  let db;
  try{
    const path=join(home,"n1nd-listeners.sqlite");
    if(!existsSync(path))return;
    db=new DatabaseSync(path,{readOnly:true,timeout:100});
    const row=db.prepare("SELECT * FROM readers WHERE root=?").get(key(root));
    if(row) return await send(row,JSON.stringify({client,file,query}));
  }catch{/* read locally when the listener expires */}finally{db?.close();}
}
