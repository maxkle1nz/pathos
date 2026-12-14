import {createServer,request} from "node:http";
import {randomBytes} from "node:crypto";
import {createInterface} from "node:readline";
import {realpathSync} from "node:fs";

export async function openReader(cwd,read){
  const root=realpathSync(cwd);
  const token=randomBytes(32).toString("hex");
  const server=createServer({maxHeaderSize:2048,requestTimeout:5000},(req,res)=>{
    function reject(){res.writeHead(400,{connection:"close"});res.end();}
    if(req.method!=="POST"||req.url!=="/read"||req.headers.origin||
      req.headers.authorization!=="Bearer "+token||req.headers.host!=="127.0.0.1:"+server.address().port)
      return reject();
    const chunks=[];let size=0;
    req.on("error",()=>res.destroy());
    req.on("data",buf=>{if((size+=buf.length)>4096) req.destroy();else chunks.push(buf);});
    req.on("end",()=>{
      try{
        const {file,query,client}=JSON.parse(Buffer.concat(chunks).toString());
        if(typeof file!=="string"||typeof query!=="string"||realpathSync(cwd)!==root||
          !/^(?:[\w-]+\/){0,12}[\w-][\w.-]*\.(?:[cm]?js|tsx?|py|cpp|c|h|hpp|rs|go|md|txt|json|css|html)$/i.test(file)) return reject();
        const body=JSON.stringify(read(file,query,client));
        res.writeHead(200,{"Content-Type":"application/json","Cache-Control":"no-store"});
        res.end(body);
      }catch{reject();}
    });
  });
  server.maxConnections=8;
  server.setTimeout(5000,s=>s.destroy());
  await new Promise((ok,fail)=>server.once("error",fail).listen(0,"127.0.0.1",ok));
  const port=server.address().port;
  return {port,token,close(){server.close();server.closeAllConnections();}};
}

// Capability lives only in the process. Each batch owns its listener and closes it on EOF.
export async function batch(cwd,read,input=process.stdin,output=process.stdout){
  const s=await openReader(cwd,read);
  try{
    for await (const line of createInterface({input,crlfDelay:Infinity})){
      if(Buffer.byteLength(line)>4096){output.write('{"error":"invalid"}\n');continue;}
      const answer=await new Promise(resolve=>{
        const bad=()=>resolve('{"error":"invalid"}');
        const r=request({hostname:"127.0.0.1",port:s.port,path:"/read",method:"POST",
          headers:{Authorization:"Bearer "+s.token}},res=>{
          let body="";
          res.on("data",x=>body+=x).setEncoding("utf8").on("end",()=>res.statusCode===200?resolve(body):bad()).on("error",bad);
        });
        r.on("error",bad).setTimeout(6000,()=>r.destroy()).end(line);
      });
      if(!output.write(answer+"\n")) await new Promise(ok=>output.once("drain",ok));
    }
  }finally{s.close();}
}
