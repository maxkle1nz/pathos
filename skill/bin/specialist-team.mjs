import {exactCommand} from "./specialist-exact.mjs";
import {artifact} from "./specialist-artifact.mjs";
import {reviewDraft} from "./specialist-draft.mjs";
import {randomBytes} from "node:crypto";
import {readFileSync} from "node:fs";
import {specialistCatalog} from "./memory.mjs";
import {transaction} from "./specialist-ledger.mjs";
import {resource} from "./specialist-resource.mjs";
import {checkWait} from "./specialist-dependencies.mjs";

export const teamUsage = [
  "pathos specialist seats --mission ID --local-operator",
  "pathos specialist bind AREA|delegator --mission ID --if-version EPOCH --local-operator [--revoke]",
  "All other team commands require a private credential via stdin and --mission ID.",
  "pathos specialist expect NODE --attempt UUID --question-sha256 HEX --answer-sha256 HEX [--route local|remote|either] [--fresh-session]",
  "pathos specialist verify-read NODE --attempt UUID",
  "pathos specialist send TARGET --kind question|answer|info|blocked|delivery|dependency|invalidation|file.released --op KEY --text TEXT [--reply SEQ]",
  "pathos specialist inbox|team",
  "pathos specialist draft|accept-draft|stage-draft|show-draft|undo-draft FENCE --digest SHA256",
  "pathos specialist ack SEQ --state read|claimed|resolved",
  "pathos specialist dismiss|prioritize SEQ",
  "pathos specialist claim --files path1,path2",
  "pathos specialist renew|release FENCE",
  "pathos specialist resolve-claim FENCE --confirm reviewed",
].join("\n");
const options={
  expect:["attempt","question-sha256","answer-sha256","route","fresh-session"],"verify-read":["attempt"],
  "show-draft":["digest"],"stage-draft":["digest"],draft:["digest"],"accept-draft":["digest"],"undo-draft":["digest"],seats:["local-operator"],bind:["if-version","local-operator","revoke"],send:["kind","op","text","reply"],inbox:[],team:[],
  ack:["state"],dismiss:[],prioritize:[],claim:["files"],renew:[],release:[],"resolve-claim":["confirm"],
};
export const teamCommands=new Set(Object.keys(options));
const lead="delegator", pending="state IN ('received','read','claimed')", open="state!='released'";
const active=["received","read","claimed","resolved"];
const waiting=k=>k==="dependency"||k==="question";
function need(ok,msg="Invalid request. See pathos specialist --help."){if(!ok)throw new Error(msg);}
const list=(db,sql,...args)=>db.prepare(sql).all(...args);
const one=(db,sql,...args)=>db.prepare(sql).get(...args);
const write=(db,sql,...args)=>db.prepare(sql).run(...args);
function integer(v){
  need(/^(0|[1-9]\d*)$/.test(v)&&Number.isSafeInteger(Number(v)));
  return Number(v);
}
export function teamSummary(db,project){
  if(one(db,"PRAGMA user_version").user_version<3)return null;
  const mail=one(db,"SELECT count(*) AS n FROM events WHERE json_extract(team,'$[0]')=? AND "+pending,project);
  return {pending:mail.n,reservations:one(db,"SELECT count(*) AS n FROM leases WHERE project=? AND "+open,project).n,advisory:true};
}
function parse([cmd,...args],{missionId,slug}){
  const f=Object.create(null);
  const name=["seats","team","inbox","claim"].includes(cmd)?null:args.shift();
  if(["bind","send"].includes(cmd))need(slug(name));
  else if(["expect","verify-read"].includes(cmd))need(/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name??""));
  else if(name!==null)need(integer(name)>0);
  while(args.length){
    const flag=args.shift();
    const k=flag.slice(2);
    need(flag.startsWith("--") && (k==="mission"||options[cmd].includes(k)) && !(k in f));
    f[k]=["local-operator","revoke","fresh-session"].includes(k)?true:args.shift();
    need(f[k] && !String(f[k]).startsWith("--"));
  }
  need(missionId(f.mission));
  return {cmd,name,f};
}
function inspectLeases(db,project,team,valid,now){
  const rows=list(db,"SELECT * FROM leases WHERE project=? AND "+open,project);
  for(const r of rows){
    r.resources=JSON.parse(r.resources);
    if(r.state==="frozen")continue;
    const bad=now<r.stamp||now>=r.expires||(r.team===team && !valid(r.area,r.epoch,false));
    if(bad && r.state==="held"){
      write(db,"UPDATE leases SET state='frozen' WHERE fence=?",r.fence);
      r.state="frozen";
    }
  }
  return rows;
}
const overlap=(a,b)=>a===b||a.startsWith(b+"/")||b.startsWith(a+"/");
function leases(ctx){
  const {cmd,name,f,db,project,team,actor,now,root,claims}=ctx;
  const expires=now+900000;
  if(cmd==="claim"){
    const names=f.files?.split(",");
    need(names?.length>0 && names.length<=12);
    const paths=names.map(n=>resource(root,n)).sort((a,b)=>a.key.localeCompare(b.key));
    const own=claims.filter(c=>c.team===team && c.area===actor.area && c.epoch===actor.epoch);
    const prior=own.find(c=>c.state==="held" && JSON.stringify(c.resources)===JSON.stringify(paths));
    if(prior)return {advisory:true,granted:true,reused:true,fence:prior.fence,expires:prior.expires,resources:paths};
    for(const [i,x] of paths.entries()){
      need(!paths.slice(0,i).some(y=>overlap(x.key,y.key)),"Overlapping resources.");
      const conflict=claims.find(c=>c.resources.some(y=>overlap(x.key,y.key)));
      if(conflict)return {advisory:true,granted:false,conflict:conflict.fence,state:conflict.state};
    }
    need(own.length<4 && claims.length<32,"Reservation limit reached.");
    const fence=write(db,"INSERT INTO leases(project,team,area,epoch,resources,stamp,expires,state) VALUES(?,?,?,?,?,?,?,'held')",
      project,team,actor.area,actor.epoch,JSON.stringify(paths),now,expires).lastInsertRowid;
    return {advisory:true,granted:true,fence,expires,resources:paths};
  }
  const row=claims.find(c=>c.team===team && c.fence===integer(name));
  need(row,"No open reservation in this mission.");
  if(cmd==="resolve-claim")need(actor.area===lead && f.confirm==="reviewed");
  else {
    need(actor.area===row.area && actor.epoch===row.epoch,"Not the holder.");
    if(row.state==="frozen")return {advisory:true,fence:row.fence,state:"frozen",granted:false};
  }
  let drift=false;
  if(cmd!=="resolve-claim"){
    try{drift=row.resources.some(x=>resource(root,x.path).base!==x.base);}
    catch{drift=true;}
    if(drift && cmd==="renew"){
      write(db,"UPDATE leases SET state='frozen' WHERE fence=?",row.fence);
      return {advisory:true,fence:row.fence,state:"frozen",granted:false,drift};
    }
  }
  if(drift)write(db,"INSERT INTO audit(project,node,action,at) VALUES(?,?,?,?)",project,"claim-"+row.fence,"drift",now);
  if(cmd==="renew")write(db,"UPDATE leases SET stamp=?,expires=? WHERE fence=?",now,expires,row.fence);
  else write(db,"UPDATE leases SET state='released' WHERE fence=?",row.fence);
  write(db,"INSERT INTO audit(project,node,action,at) VALUES(?,?,?,?)",project,"claim-"+row.fence,cmd,now);
  return {advisory:true,drift,fence:row.fence,...(cmd==="renew"?{expires,state:"held"}:{state:"released"})};
}
function mail(ctx){
  const {db,cmd,team,actor,now,f,name,clean,valid,seats,claims}=ctx;
  const me=actor.area;
  const queue=list(db,"SELECT * FROM events WHERE team=? AND "+pending+" ORDER BY seq",team);
  for(const e of queue){
    if(now<e.stamp||now>=e.expires||!valid(e.sender,e.origin)||!valid(e.recipient,e.destination)){
      e.state="stale";
      write(db,"UPDATE events SET state='stale' WHERE seq=?",e.seq);
    }
  }
  const live=queue.filter(e=>e.state!=="stale");
  const mine=live.filter(e=>e.recipient===me);
  const event=id=>one(db,"SELECT * FROM events WHERE team=? AND seq=?",team,id);
  const show=({team:_,...e})=>e;
  if(cmd==="inbox")return {area:me,pending:mine.length,events:mine.slice(0,32).map(show)};
  if(cmd==="team"){
    need(me===lead);
    return {advisory:true,seats:ctx.roster,drift:list(db,"SELECT l.fence,l.area,a.at FROM leases l JOIN audit a ON a.node='claim-'||l.fence AND l.project=a.project WHERE l.team=? AND a.action='drift' ORDER BY a.seq DESC LIMIT 32",team),events:live.map(show),alerts:list(db,"SELECT seq,sender,recipient,state,thread FROM events WHERE team=? AND state IN ('stale','cycle','escalated') ORDER BY seq LIMIT 64",team),
      claims:claims.filter(c=>c.team===team).map(show)};
  }
  if(cmd==="send"){
    const {kind,op}=f,body=clean(f.text,320);
    need(name!==me && /^[a-z][a-z0-9_-]{0,47}$/.test(op??""));
    need(["question","answer","info","blocked","delivery","dependency","invalidation","file.released"].includes(kind));
    const reply=f.reply?integer(f.reply):null;
    need(reply!==0 && (kind!=="answer"||reply));
    const prior=one(db,"SELECT * FROM events WHERE team=? AND sender=? AND op=?",team,me,op);
    if(prior){
      need(prior.origin===actor.epoch && prior.recipient===name && prior.kind===kind && prior.body===body && prior.reply===reply,"Operation already used.");
      return {seq:prior.seq,state:prior.state,reused:true};
    }
    const target=seats.get(name);
    need(target && valid(name,target.epoch),"Missing or stale recipient.");
    need(one(db,"SELECT count(*) AS n FROM events WHERE team=? AND sender=? AND stamp>?",team,me,now-60000).n<32 &&
      one(db,"SELECT count(*) AS n FROM events WHERE team=? AND state NOT IN ('resolved','dismissed')",team).n<256,"Team limit reached.");
    const parent=reply?event(reply):null;
    if(reply)need(parent && parent.sender===name && parent.recipient===me && parent.origin===target.epoch && parent.destination===actor.epoch &&
      active.includes(parent.state) && now>=parent.stamp && now<parent.expires,"Stale or unrelated reply.");
    const thread=parent?.thread??reply;
    const edges=live.filter(e=>waiting(e.kind)).map(e=>({sender:seats.get(e.sender).uid,recipient:seats.get(e.recipient).uid}));
    const graph=waiting(kind)?checkWait(edges,actor.uid,target.uid):null;
    let state="received";
    if(graph?.cycle)state="cycle";
    else if(thread && waiting(kind) && one(db,"SELECT count(*) AS n FROM events WHERE team=? AND (seq=? OR thread=?) AND kind IN ('question','dependency')",team,thread,thread).n>=2)state="escalated";
    const seq=write(db,"INSERT INTO events(team,sender,recipient,origin,destination,op,kind,body,reply,thread,stamp,expires,state,priority) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,0)",
      team,me,name,actor.epoch,target.epoch,op,kind,body,reply,thread,now,now+86400000,state).lastInsertRowid;
    return {seq,state,...(graph?.cycle?{graph}:{})};
  }
  const row=event(integer(name));
  need(row,"Unknown message.");
  if(cmd==="ack"){
    need(row.recipient===me && row.destination===actor.epoch && active.includes(row.state));
    if(f.state===row.state)return {seq:row.seq,state:row.state,reused:true};
    need((f.state!=="read" || mine.find(e=>e.state==="received")?.seq===row.seq) && f.state && f.state===active[active.indexOf(row.state)+1],"Acknowledge in sequence.");
    write(db,"UPDATE events SET state=? WHERE seq=?",f.state,row.seq);
  }else{
    need(me===lead && !["resolved","dismissed"].includes(row.state));
    if(cmd==="dismiss")write(db,"UPDATE events SET state='dismissed' WHERE seq=?",row.seq);
    else {
      need(live.some(e=>e.seq===row.seq));
      write(db,"UPDATE events SET priority=1 WHERE seq=?",row.seq);
    }
  }
  const {seq,state,priority}=event(row.seq);
  return {seq,state,priority};
}

export function runTeam(argv,ctx){
  const {cwd,home,identity,hash}=ctx;
  const {cmd,name,f}=parse(argv,ctx);
  let credential;
  if(cmd==="bind"||cmd==="seats")need(f["local-operator"] && (cmd==="seats"||f["if-version"]),"Local operator required.");
  else {
    need(!process.stdin.isTTY,"Pipe a private credential on stdin.");
    const key=readFileSync(0,"utf8").trim();
    need(/^[0-9a-f]{64}$/.test(key),"Invalid team credential.");
    credential=hash(key);
  }
  return transaction(home,db=>{
    const view=specialistCatalog(cwd);
    const {project,root}=view;
    const team=JSON.stringify([project,f.mission,root]);
    const seats=new Map(list(db,"SELECT * FROM seats WHERE team=?",team).map(s=>[s.area,s]));
    const roster=[...seats.values()].map(({area,epoch,credential})=>({area,epoch,bound:!!credential}));
    if(cmd==="seats")return {seats:roster};
    function current(area,allowSleep=false){
      if(area===lead)return {id:lead,version:1};
      const person=identity(view,area);
      need(person && (person.state==="active"||allowSleep&&person.state==="sleeping") && (!person.mission||person.mission===f.mission),"Inactive or out of scope.");
      return {id:person.id,version:person.teamVersion};
    }
    function valid(area,epoch,allowSleep=true){
      const seat=seats.get(area);
      if(!seat?.credential||seat.epoch!==epoch)return false;
      try{
        const person=current(area,allowSleep);
        return seat.uid===person.id && seat.version===person.version;
      }catch{return false;}
    }
    const now=Date.now();
    if(cmd==="bind"){
      const before=seats.get(name);
      need((before?.epoch??0)===integer(f["if-version"]) && (!f.revoke||before),"Seat changed.");
      const epoch=(before?.epoch??0)+1;
      const person=f.revoke?{id:before.uid,version:before.version}:current(name);
      const key=f.revoke?undefined:randomBytes(32).toString("hex");
      write(db,"INSERT OR REPLACE INTO seats VALUES(?,?,?,?,?,?)",team,name,person.id,person.version,epoch,key?hash(key):null);
      write(db,"INSERT INTO audit(project,node,action,at) VALUES(?,?,?,?)",project,hash(team)+":"+name+":"+epoch,f.revoke?"revoke":"bind",now);
      return {area:name,epoch,credential:key};
    }
    const actor=[...seats.values()].find(s=>s.credential===credential);
    need(actor && valid(actor.area,actor.epoch,false),"Invalid or stale team credential.");
    if(["expect","verify-read"].includes(cmd))return exactCommand({db,home,view,inspect:ctx.inspect,actor,cmd,name,f});
    if(cmd.endsWith("draft")){
      need(actor.area===lead && /^[a-f0-9]{64}$/.test(f.digest));
      const request={cmd,home,db,view,team,fence:integer(name),mission:f.mission,digest:f.digest,inspect:ctx.inspect};
      if(["stage-draft","show-draft"].includes(cmd) || (cmd==="undo-draft" &&
          one(db,"SELECT 1 FROM artifacts WHERE fence=?",request.fence)))return artifact(request);
      return reviewDraft(request);
    }
    const claims=["team","claim","renew","release","resolve-claim"].includes(cmd)?inspectLeases(db,project,team,valid,now):[];
    const context={...ctx,roster,cmd,name,f,db,actor,team,project,root,valid,seats,claims,now};
    return ["claim","renew","release","resolve-claim"].includes(cmd)?leases(context):mail(context);
  });
}
