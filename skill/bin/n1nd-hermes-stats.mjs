// Opt-in audit only. It never runs in a hook. Read tool metadata and bounded
// advise results without selecting user/assistant text or storing session data.
import { DatabaseSync } from "node:sqlite";
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, isAbsolute } from "node:path";

function readonly(file) {
  const stat=lstatSync(file);
  if(!stat.isFile() || stat.isSymbolicLink())throw Error("Expected a regular database");
  const db=new DatabaseSync(file,{readOnly:true,timeout:250});
  db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON");
  return db;
}

function catalogs(home,excluded,start,end) {
  const root=join(home,"n1nd-metrics");
  const ids=new Map(), groups=new Map();
  let unavailable=0;
  for(const entry of existsSync(root)?readdirSync(root,{withFileTypes:true}):[]){
    if(!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name) || excluded.has(entry.name))continue;
    if(!existsSync(join(root,entry.name,"metrics.sqlite")))continue;
    let db;
    try{
      db=readonly(join(root,entry.name,"metrics.sqlite"));
      const tables=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(t=>t.name));
      if(!tables.has("consultations") || (tables.has("metric_origin") && db.prepare("SELECT 1 FROM metric_origin LIMIT 1").get()))continue;
      const batch=tables.has("advice_batches");
      const query="SELECT q.id,q.at,q.state,"+(batch?"b.group_id,b.size":"NULL AS group_id,1 AS size")+
        " FROM consultations q "+(batch?"LEFT JOIN advice_batches b ON b.id=q.id ":"")+
        "WHERE client='hermes' AND channel IN ('manual','brief') AND at>=? AND at<?";
      for(const q of db.prepare(query).iterate(start,end)){
        const group=q.group_id || q.id;
        const item=groups.get(group) || {id:group,first:q.at,last:q.at,count:0,size:q.size||1,direct:true};
        item.count++;
        item.first=Math.min(item.first,q.at);
        item.last=Math.max(item.last,q.at);
        if(q.state!=="direct")item.direct=false;
        ids.set(q.id,item);
        groups.set(group,item);
      }
    }catch{unavailable++;}finally{db?.close();}
  }
  return {groups,ids,unavailable};
}

function parse(value){
  try{return typeof value==="string"?JSON.parse(value):value;}catch{return null;}
}
function classify(row) {
  const list=parse(row.tool_calls);
  if(!Array.isArray(list))return [];
  return list.map(call=>{
    const f=call?.function || call;
    const tool=f?.name;
    const shell=["terminal","execute_code"].includes(tool);
    const args=shell?parse(f.arguments):null;
    const command=String(args?.command||args?.code||"");
    const advise=shell && /\bn1nd\s+(?:--client\s+hermes\s+)?advise\b/i.test(command);
    return {id:call?.call_id||call?.id,advise,
      read:tool==="read_file",search:tool==="search_files",
      shellRead:shell && !advise && /\b(?:get-content|cat)\s/i.test(command),
      shellSearch:shell && !advise && /\b(?:select-string|rg)\s/i.test(command)};
  });
}

function link(output,from,to,catalog) {
  const parsed=parse(output);
  const s=String(parsed?.output??output).replaceAll("\\",""); // quoted JSON in brief batches
  if((s.trim()!=="direct" && !/"(?:choice|answer)"\s*:\s*"direct"/.test(s)) ||
     /"(?:answer|localChecks|localHash|proof|receipt)"\s*:\s*[[{]|\bhybrid\b/.test(s))return;
  const keys=[...s.matchAll(/"(queryId|batchId)"\s*:\s*"([0-9a-f]{32})"/g)];
  const inWindow=g=>g && g.first>=from-1 && g.last<=to+1;
  // Never downgrade an invalid, mixed, incomplete or conflicting ID to a time match.
  const candidates=keys.length ? new Set(keys.map(([,k,id])=>(k==="batchId"?catalog.groups:catalog.ids).get(id))) :
    new Set([...catalog.groups.values()].filter(inWindow));
  if(candidates.size!==1 || (!keys.length && (catalog.unavailable || /"(queryId|batchId)"\s*:/.test(s))))return;
  const [g]=candidates;
  if(!inWindow(g) || !g.direct || g.count!==g.size)return;
  return {key:g.id,mode:keys.length?"byId":"byTime"};
}

function totals(){
  return {linked:0,next:0,nativeReadOrSearch:0,readOrSearch:0,readAndSearch:0,read:0,search:0};
}

export function hermesAfterDirect(home,env,excluded=new Set(),hours=24,now=Date.now()){
  if(!Number.isInteger(hours)||hours<1||hours>48||env.PATHOS_N1ND_METRICS==="0")throw Error("Invalid Hermes audit options");
  const end=now/1000,start=Math.floor(end-hours*3600);
  const root=env.HERMES_HOME||(env.LOCALAPPDATA?join(env.LOCALAPPDATA,"hermes"):join(homedir(),".hermes"));
  if(!isAbsolute(root)||/^[\\/]{2}/.test(root))throw Error("Expected local Hermes data");
  const catalog=catalogs(home,excluded,start,end);
  const result={schema:"hermes-after-direct/v1",hours,windowSeconds:120,unavailableCatalogs:catalog.unavailable,
    directGroups:[...catalog.groups.values()].filter(g=>g.direct&&g.size===g.count).length,
    byId:totals(),byTime:totals(),sessions:0,unmatched:0,overlaps:0,savings:null};
  let db;
  try{
    db=readonly(join(root,"state.db"));
    const rows=db.prepare("SELECT id,session_id,timestamp,role,CASE WHEN role='assistant' AND length(tool_calls)<=262144 THEN tool_calls END tool_calls "+
      "FROM messages WHERE timestamp>=? AND timestamp<? AND (role='user' OR (role='assistant' AND tool_calls IS NOT NULL)) "+
      "ORDER BY session_id,timestamp,id LIMIT 20001").all(start,end);
    if(rows.length>20000)throw Error("Window too large");
    const output=db.prepare("SELECT timestamp,content FROM messages WHERE session_id=? AND role='tool' AND tool_call_id=? "+
      "AND tool_name IN ('terminal','execute_code') AND timestamp BETWEEN ? AND ? AND length(content)<=65536 AND instr(content,'direct')>0 LIMIT 2");
    const pairs=[];
    for(let i=0;i<rows.length;i++){
      const row=rows[i];
      if(row.role!=="assistant")continue;
      for(const call of classify(row)){
        if(!call.id||!call.advise)continue;
        const out=output.all(row.session_id,call.id,row.timestamp,Math.min(end,row.timestamp+60));
        if(!out.length)continue;
        const match=out.length===1 && link(out[0].content,row.timestamp,out[0].timestamp,catalog);
        if(!match){result.unmatched++;continue;}
        const next=rows[i+1];
        const follows=next?.session_id===row.session_id && next.role==="assistant" &&
          next.timestamp>out[0].timestamp && next.timestamp-out[0].timestamp<=120;
        pairs.push({...match,session:row.session_id,next:follows?next:null});
      }
    }
    // An exact link takes precedence. Count each consultation group and next round once.
    const used=new Set(),rounds=new Set(),sessions=new Set();
    for(const p of pairs.sort((a,b)=>Number(a.mode==="byTime")-Number(b.mode==="byTime"))){
      if(used.has(p.key)){result.overlaps++;continue;}
      used.add(p.key);
      const t=result[p.mode]; t.linked++;
      if(!p.next)continue;
      if(rounds.has(p.next.id)){result.overlaps++;continue;}
      const calls=classify(p.next);
      if(!calls.length)continue;
      rounds.add(p.next.id);sessions.add(p.session);t.next++;
      const read=calls.some(c=>c.read||c.shellRead),search=calls.some(c=>c.search||c.shellSearch);
      if(calls.some(c=>c.read||c.search))t.nativeReadOrSearch++;
      if(read||search)t.readOrSearch++;
      if(read&&search)t.readAndSearch++;
      if(read)t.read++;
      if(search)t.search++;
    }
    result.sessions=sessions.size;
    return result;
  }catch{throw Error("Hermes tool audit unavailable. Check local state.db and the selected time window.");}
  finally{db?.close();}
}
