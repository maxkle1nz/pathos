import {createHash,randomUUID} from "node:crypto";
import {specialistCatalog} from "./memory.mjs";
import {checkText} from "./n1nd-brief.mjs";
import {snapshotProof,snapshotReadableProof,verifyProof} from "./specialist-proof.mjs";
import {planRoute} from "./specialist-route.mjs";

import {missionDataHome} from "./mission.mjs";
import {transaction,configure,reserve,cancel,finishLocal,ledger,reconcile,outstanding,recoverAbsent,quarantine} from "./specialist-ledger.mjs";

import {teamUsage,teamCommands,runTeam,teamSummary} from "./specialist-team.mjs";
const usage = [
  teamUsage,
  "pathos specialist dashboard --mission ID [--json]",
  "pathos specialist propose AREA --mission ID --node NAME --attempt UUID --question TEXT --share-proof --fence N --expected SHA256",
  "pathos specialist read AREA --mission ID --node NAME --attempt UUID --question TEXT [--prefer-local] [--share-proof] [--resume-from NODE]",
  "pathos specialist budget project|root|account --tokens N --calls N --if-version N [--mission ID | --client CLIENT --account NAME]",
  "pathos specialist reserve AREA --mission ID --node NAME --kind coordinator|worker|review|compact|retry|index [--parent NAME] --tokens N --client CLIENT --account NAME --model MODEL --if-version N",
  "pathos specialist finish-local AREA --mission ID --node NAME --attempt UUID",
  "pathos specialist cancel AREA --mission ID --node NAME --attempt UUID",
  "pathos specialist recover AREA --mission ID --node NAME --attempt UUID --registration UUID --confirm verified-no-effect",
  "pathos specialist quarantine AREA --mission ID --node NAME --attempt UUID --registration UUID --confirm hold-full-debit",
  "pathos specialist reconcile AREA --mission ID --node NAME --attempt UUID [--session UUID --registration UUID]",
  "pathos specialist ledger --mission ID",
  "pathos specialist assign AREA --mission ID --proof FILE [--role TEXT] [--scope mission|project] [--next TEXT] [--accept TEXT] [--decision ID]",
  "pathos specialist create AREA [--role TEXT] [--scope project|mission --mission ID]",
  "pathos specialist status [AREA] [--project SLUG] [--json]",
  "pathos specialist edit AREA --role TEXT --if-version N",
  "pathos specialist activate|sleep|disable|retire AREA --if-version N",
  "pathos specialist checkpoint AREA --if-version N --mission ID --next TEXT --accept TEXT --proof FILE [--decision ID] [--parent REVISION]",
  "pathos specialist close AREA --mission ID --if-version N --parent REVISION",
  "pathos specialist plan AREA --mission ID --dry-run",
  "pathos mission plan BRIEF --area AREA --mission ID --dry-run",
].join("\n");
function requireThat(ok,reason=usage) { if(!ok) throw new Error(reason); }
const states = {activate:["inactive","sleeping"],sleep:["active"],disable:["active","sleeping"],retire:["inactive"]};
const target = {activate:"active",sleep:"sleeping",disable:"inactive",retire:"retired"};
const opts = {
  assign:["mission","proof","role","scope","next","accept","decision"],
  dashboard:["mission"],propose:["mission","node","attempt","question","share-proof","fence","expected"],
  read:["mission","node","attempt","question","share-proof","prefer-local","resume-from"],
  budget:["mission","client","account","tokens","calls","if-version"],ledger:["mission"],
  reserve:["mission","node","kind","parent","tokens","client","account","model","if-version"],
  "finish-local":["mission","node","attempt"],quarantine:["mission","node","attempt","registration","confirm"],recover:["mission","node","attempt","registration","confirm"],cancel:["mission","node","attempt"],reconcile:["mission","node","attempt","session","registration"],
  close:["mission","parent"],create:["role","mission","scope"],edit:["role"],status:[],plan:["mission","dry-run"],
  checkpoint:["mission","next","accept","proof","decision","parent"],
};
const slug = s => typeof s==="string" && /^[a-z][a-z0-9_-]{0,39}$/.test(s);
const missionId = s => typeof s==="string" && s.length<=80 && s.split("/").every(x=>/^[a-z0-9][a-z0-9._-]*$/.test(x));
const workId = s => "work-"+hash(s);
const hash = s=>createHash("sha256").update(s).digest("hex");
function clean(s,max=120) {
  requireThat(typeof s==="string" && s.length<=max && !/[\r\n]|(?:^|\s)(?:[a-z]:[\\/]|\/|~\/|\\\\)/i.test(s),"Expected short text without private paths, max "+max+" characters.");
  return checkText(s,"specialist");
}
function parse(argv) {
  const [group,cmd,...rest]=argv;
  const args=rest.flatMap(a=>/^--[^=]+=/.test(a)?[a.slice(0,a.indexOf("=")),a.slice(a.indexOf("=")+1)]:[a]);
  requireThat(Object.hasOwn(opts,cmd)||Object.hasOwn(states,cmd));
  const catalogWrite=!["dashboard","finish-local","propose","read","plan","status","budget","ledger","reserve","cancel","reconcile","recover","quarantine"].includes(cmd);
  const allow=new Set(["project","json",...(opts[cmd]??[])]);
  if(catalogWrite && cmd!=="create" && cmd!=="assign")allow.add("if-version");
  if(group==="mission")allow.add("area");
  const flags=Object.create(null), pos=[];
  for(let i=0;i<args.length;i++){
    const k=args[i];
    if(!k.startsWith("--")) {pos.push(k);continue;}
    const name=k.slice(2);
    requireThat(allow.has(name)&&!(name in flags));
    if(["json","dry-run","share-proof","prefer-local"].includes(name)) flags[name]=true;
    else {i++;requireThat(args[i] && !args[i].startsWith("--"));flags[name]=args[i];}
  }
  const area=group==="mission"?flags.area:pos[0];
  requireThat(["dashboard","ledger"].includes(cmd)?!pos.length:(cmd==="status" && !pos.length) || (pos.length===1 && slug(area)));
  if(group==="mission")requireThat(cmd==="plan" && pos[0].trim());
  if(cmd==="plan")requireThat(flags["dry-run"]);
  if(cmd==="assign"||cmd==="dashboard"||cmd==="plan"||cmd==="checkpoint"||cmd==="close")requireThat(missionId(flags.mission));
  if(catalogWrite && cmd!=="create" && cmd!=="assign")requireThat(/^[1-9]\d*$/.test(flags["if-version"]));
  return {cmd,area,catalogWrite,flags};
}

function single(groups,id,scope) {
  const found=groups.filter(([e])=>e.id===id && e.scope===scope);
  if(!found.length)return null;
  requireThat(found.length===1 && found[0].length===1,"Conflicting revisions. Review pathos memory status.");
  return found[0][0];
}
function decision(view,id) {
  const d=single(view.groups,id,"project");
  requireThat(d?.kind==="decision" && d.state==="approved","Missing or superseded decision.");
  return d;
}
function decode(e) {
  let data;
  try { data=JSON.parse(e.detail); } catch { throw new Error("Invalid specialist record."); }
  requireThat(data?.v===1 && e.origin==="specialist","Unknown specialist format.");
  return data;
}
const scopeFor = area=>"specialist/area/"+area;
function identity(view,area) {
  const e=single(view.groups,"sp-"+area,scopeFor(area));
  if(!e)return null;
  const {id,state,version,mission,role}=decode(e);
  requireThat(e.kind==="reference" && typeof id==="string" && /^[0-9a-f-]{36}$/.test(id) &&
    Object.values(target).includes(state) && Number.isSafeInteger(version) && version>0 &&
    (mission===null||missionId(mission)),"Invalid specialist identity.");
  return {id,area,role:clean(role),state,version,teamVersion:decode(e).teamVersion??version,mission,revision:e.revision};
}
function inspect(view,area,mission) {
  const owner=identity(view,area);
  requireThat(owner,"Unknown specialist.");
  requireThat(!owner.mission || !mission || owner.mission===mission,"Outside mission scope.");
  const north=decision(view,"norte");
  const checkpoints=[];
  for(const [head] of view.groups) {
    if(head.scope!==scopeFor(area)||!head.checkpoint|| (mission && head.id!==workId(mission)))continue;
    const e=single(view.groups,head.id,head.scope);
    const {ownerId,decisionId,decisionRev,northRev,proof,accept,roleHash,mission:task,closed}=decode(e);
    requireThat(missionId(task)&&e.id===workId(task)&&(!owner.mission||task===owner.mission));
    if(closed===true)continue;
    const why=[];
    if(ownerId!==owner.id||roleHash!==hash(owner.role))why.push("identity-changed");
    if(northRev!==north.revision)why.push("north-changed");
    let decisionText;
    if(decisionId) {
      let valid=false;
      try {const d=decision(view,decisionId);valid=d.revision===decisionRev;decisionText=d.title;} catch { /* now a pending review */ }
      if(!valid)why.push("decision-changed");
    }
    if(!verifyProof(view.root,proof))why.push("proof-changed");
    checkpoints.push({revision:e.revision,mission:task,valid:!why.length,stale:!!why.length,reasons:why,accept:clean(accept,80),next:clean(e.checkpoint.next),
      ...(why.length ? {recovery:"Review source and checkpoint again."} :
        {proof,decisionId,decisionRev,decision:decisionText})});
  }
  return {...owner,north:north.quote||north.title,northRevision:north.revision,checkpoints};
}

function coordination(cmd,area,f,view) {
  const home=missionDataHome(), project=view.project, root=f.mission;
  const positive=s=>{requireThat(/^[1-9][0-9]{0,9}$/.test(s),"Expected a positive integer.");return Number(s);};
  const base={project,root,area,workspace:view.root,id:f.node,attemptId:f.attempt};
  if(cmd==="budget"){
    requireThat(["project","account","root"].includes(area));
    requireThat(area==="root"?missionId(root):root===undefined);
    requireThat(area==="account"?f.client && f.account:!f.client && !f.account);
    return transaction(home,db=>configure(db,{project,root,scope:area,client:f.client,account:f.account,
      tokens:positive(f.tokens),calls:positive(f.calls),version:f["if-version"]==="0"?0:positive(f["if-version"])}));
  }
  requireThat(missionId(root));
  if(cmd==="ledger")return transaction(home,db=>ledger(db,project,root),true)??{project,mission:root,nodes:[],summary:null};
  requireThat(f.node);
  if(cmd==="quarantine")return transaction(home,db=>quarantine(db,{...base,confirm:f.confirm,registrationId:f.registration}));
  if(cmd==="recover")return transaction(home,db=>recoverAbsent(db,home,{...base,confirm:f.confirm,registrationId:f.registration}));
  if(cmd==="read"||cmd==="propose"){
    requireThat((f["share-proof"]===true||f["prefer-local"]===true) && f.attempt && (!f["resume-from"]||slug(f["resume-from"])));
    const question=clean(f.question,600);
    const proposal=cmd==="propose"?{fence:positive(f.fence),expected:f.expected}:undefined;
    if(proposal)requireThat(/^[a-f0-9]{64}$/.test(proposal.expected));
    const refresh=()=>inspect(specialistCatalog(view.root,project),area,root);
    const run=async()=>{
      if(f["prefer-local"]){
        const {localRead}=await import("./specialist-local.mjs");
        const result=localRead({home,base,question,refresh});
        if(result)return result;
        requireThat(f["share-proof"]===true,"No verified local answer. No model called. Reservation unchanged.");
      }
      return (await import("./specialist-read.mjs")).readSpecialist({home,base,question,proposal,resume:f["resume-from"],refresh});
    };
    return run();
  }
  if(cmd==="finish-local")return transaction(home,db=>finishLocal(db,base));
  if(cmd==="cancel")return transaction(home,db=>cancel(db,base));
  if(cmd==="reconcile")return reconcile(home,{...base,registrationId:f.registration,sessionId:f.session});
  const owner=inspect(view,area,root);
  requireThat(owner.state==="active" && owner.version===positive(f["if-version"]) &&
    owner.checkpoints.length===1 && owner.checkpoints[0].valid,"Active identity and valid checkpoint required.");
  const origin=["lab","proof","work"].includes(process.env.PATHOS_N1ND_ORIGIN)?process.env.PATHOS_N1ND_ORIGIN:"unclassified";
  const intent={...base,parent:f.parent??null,kind:f.kind,client:f.client,account:f.account,
    model:f.model,owner:owner.id,generation:owner.version,checkpoint:owner.checkpoints[0].revision,reserved:positive(f.tokens)};
  return transaction(home,db=>{
    const current=inspect(specialistCatalog(view.root,project),area,root);
    requireThat(current.revision===owner.revision && current.checkpoints[0]?.revision===intent.checkpoint &&
      current.checkpoints[0].valid,"Stale identity or proof.");
    const result=reserve(db,intent);
    if(!result.reused)db.prepare("INSERT INTO audit(project,node,action,at) VALUES(?,?,?,?)")
      .run(project,"source:"+result.attemptId,origin,Date.now());
    return result;
  });
}

// A new assignment is one Memory transaction. It never consumes a dispatch permit.
function assign(cwd,area,f){
  const scope=scopeFor(area),mission=f.mission,type=f.scope??"mission";
  requireThat(area!=="delegator" && ["mission","project"].includes(type) && f.proof);
  const role=clean(f.role??area),next=clean(f.next??"Review the current proof before continuing.");
  const accept=clean(f.accept??"Verify the result against the current evidence.",80);
  const decisionId=f.decision;
  if(decisionId)requireThat(slug(decisionId));
  const binding=type==="mission"?mission:null;
  let result;
  const records=specialistCatalog(cwd,f.project,view=>{
    const northRev=decision(view,"norte").revision;
    const decisionRev=decisionId?decision(view,decisionId).revision:undefined;
    const proof=snapshotReadableProof(view.root,f.proof);
    const old=identity(view,area);
    result={project:view.project,area,mission,scope:type,version:1,proof,ready:true,dispatch:false,reused:!!old};
    if(old){
      const previous=inspect(view,area,mission).checkpoints[0];
      requireThat(old.version===1 && old.state==="active" && old.role===role && old.mission===binding &&
        previous?.valid && decode(single(view.groups,workId(mission),scope)).initialAssignment===true &&
        previous.proof.path===proof.path && previous.proof.sha256===proof.sha256 &&
        previous.next===next && previous.accept===accept && previous.decisionId===decisionId,
        "Assignment differs or is stale. Inspect status and update explicitly.");
      Object.assign(result,{revision:old.revision,checkpoint:previous.revision});
      return [];
    }
    const id=randomUUID(),task=workId(mission);
    const detail=JSON.stringify({v:1,initialAssignment:true,ownerId:id,mission,roleHash:hash(role),northRev,proof,accept,decisionId,decisionRev});
    requireThat(detail.length<=600,"Checkpoint metadata exceeds 600 characters.");
    return [
      {scope,id:"sp-"+area,kind:"reference",state:"unverified",origin:"specialist",title:"Specialist "+area,
        detail:JSON.stringify({v:1,id,role,state:"active",version:1,mission:binding})},
      {scope,id:task,kind:"next",state:"open",origin:"specialist",title:"Specialist "+area,
        checkpoint:{version:1,run:task,next},detail}
    ];
  });
  if(records.length)Object.assign(result,{revision:records[0].revision,checkpoint:records[1].revision});
  return result;
}

export function runSpecialist(argv,cwd) {
  if(argv.length===1||argv.includes("--help")||argv.includes("-h"))return usage;
  if(argv[0]==="specialist" && teamCommands.has(argv[1])){
    return runTeam(argv.slice(1),{cwd,identity,inspect,slug,missionId,clean,hash,home:missionDataHome()});
  }
  const {cmd,area,flags:f,catalogWrite}=parse(argv);
  if(cmd==="assign")return assign(cwd,area,f);
  const key="sp-"+area, scope=scopeFor(area);
  if(!catalogWrite) {
    const view=specialistCatalog(cwd,f.project);
    if(cmd!=="plan" && cmd!=="status" && cmd!=="dashboard")return coordination(cmd,area,f,view);
    const areas=area?[area]:[...new Set(view.groups.filter(([e])=>e.scope.startsWith("specialist/area/")&&e.kind==="reference").map(([e])=>e.scope.split("/")[2]))];
    const specialists=areas.map(a=>{
      try {
        if(cmd==="dashboard"){
          const assigned=identity(view,a)?.mission;
          if(assigned && assigned!==f.mission)return null;
        }
        return inspect(view,a,f.mission);
      }
      catch(error) {
        if(area)throw error;
        return {area:a,blocked:true,reasons:["catalog-review"],checkpoints:[]};
      }
    }).filter(Boolean);
    if(cmd==="dashboard")return import("./specialist-overview.mjs").then(async({overview})=>{
      const data=overview(missionDataHome(),view,f.mission,specialists);
      return f.json?data:(await import("./specialist-dashboard.mjs")).renderDashboard(data);
    });
    if(cmd==="status") {
      const pending=specialists.flatMap(s=>s.blocked?[{area:s.area,reasons:s.reasons}]:
        s.checkpoints.map(c=>({area:s.area,mission:c.mission,next:c.next,stale:c.stale})));
      let coordination;
      try{coordination=transaction(missionDataHome(),db=>teamSummary(db,view.project),true);}
      catch{coordination={blocked:true,reason:"ledger-review"};}
      return {project:view.project,specialists,pending,coordination,reservations:"advisory",dispatch:false};
    }
    const [s]=specialists;
    const ready=s.state==="active" && s.checkpoints.length===1 && s.checkpoints[0].valid;
    return {project:view.project,mission:f.mission,specialist:s,ready,dispatch:false,
      ...planRoute({ready:s.state==="active",checkpointValid:ready})};
  }
  const initial=specialistCatalog(cwd,f.project);
  const proof=cmd==="checkpoint"?snapshotProof(initial.root,f.proof):null;
  if(proof)requireThat(proof.bytes>0,"Empty proof.");
  const save=db=>specialistCatalog(cwd,initial.project,view=>{
    const north=decision(view,"norte");
    const old=identity(view,area);
    let data;
    if(cmd==="create"){
      requireThat(!old && area!=="delegator","Area reserved or already exists.");
      const type=f.scope??"project";
      requireThat(type==="project"?f.mission===undefined:type==="mission"&&missionId(f.mission));
      data={v:1,id:randomUUID(),role:clean(f.role??area),state:"inactive",version:1,mission:f.mission??null};
    } else {
      requireThat(old && String(old.version)===f["if-version"],"Stale version. Refresh status.");
      requireThat(old.state!=="retired","Retired specialist.");
      if(["edit","sleep","close","disable","retire","checkpoint"].includes(cmd))
        requireThat(!outstanding(db,view.project,old.id),"Resolve outstanding reservations first.");
      data={v:1,id:old.id,role:old.role,state:old.state,version:old.version+1,mission:old.mission};
      if(cmd==="edit")data.role=clean(f.role);
      else if(cmd==="close"){
        const previous=single(view.groups,workId(f.mission),scope);
        requireThat(previous && previous.revision===f.parent && decode(previous).ownerId===old.id &&
          decode(previous).mission===f.mission && !decode(previous).closed,"Missing or stale open checkpoint.");
        return {id:previous.id,scope,kind:"next",state:"open",origin:"specialist",title:"Specialist closed "+area,
          parents:[previous.revision],checkpoint:{version:1,run:previous.id,next:"Closed by operator. No dispatch."},
          detail:JSON.stringify({v:1,ownerId:old.id,mission:f.mission,closed:true})};
      } else if(cmd==="checkpoint"){
        requireThat(old.state==="active" && (!old.mission||old.mission===f.mission),"Inactive or out of scope.");
        const id=workId(f.mission);
        const previous=single(view.groups,id,scope);
        requireThat(previous?.revision===f.parent,"Checkpoint changed. Supply --parent with the latest revision.");
        const decisionId=f.decision;
        if(decisionId)requireThat(slug(decisionId));
        const decisionRev=decisionId?decision(view,decisionId).revision:undefined;
        const detail=JSON.stringify({v:1,ownerId:old.id,mission:f.mission,roleHash:hash(old.role),northRev:north.revision,proof,
          accept:clean(f.accept,80),decisionId,decisionRev});
        requireThat(detail.length<=600,"Checkpoint metadata exceeds 600 characters. Use a shorter proof path or acceptance criterion.");
        return {id,scope,kind:"next",state:"open",origin:"specialist",title:"Specialist "+area,
          parents:previous?[previous.revision]:[],checkpoint:{version:1,run:id,next:clean(f.next)},
          detail};
      } else {
        requireThat(states[cmd].includes(old.state),"Invalid transition.");
        if(cmd==="retire")requireThat(!view.groups.some(g=>g[0].scope===scope && g[0].checkpoint &&
          (g.length!==1 || decode(g[0]).closed!==true)),"Close outstanding checkpoints first.");
        if(cmd==="sleep" || (cmd==="activate" && old.state==="sleeping"))data.teamVersion=old.teamVersion;
        data.state=target[cmd];
      }
    }
    return {id:key,scope,kind:"reference",state:"unverified",origin:"specialist",
      title:"Specialist "+area,detail:JSON.stringify(data),parents:old?[old.revision]:[]};
  });
  // Keep the same lock order as reserve for any change that can revoke a permit.
  const saved=cmd==="create"?save(null):transaction(missionDataHome(),save);
  return {project:initial.project,area,revision:saved.revision,...(proof?{proof,mission:f.mission,stage:saved.id}:decode(saved))};
}
