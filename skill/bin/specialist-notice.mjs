import {isAbsolute,join} from "node:path";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";
import {writeFileSync,lstatSync,realpathSync} from "node:fs";
import {missionDataHome} from "./mission.mjs";
import {specialistCatalog} from "./memory.mjs";

// Never include free text, proof paths, credentials or instructions from the catalog.
// Select a single scoped candidate before inspecting the current file.
async function discover(cwd,env){
  try{
    if(!cwd || !isAbsolute(cwd) || /^[\\\\/]{2}/.test(cwd) || env.PATHOS_SPECIALIST_NOTICE==="0")return "";
    const view=specialistCatalog(cwd);
    const selected=env.PATHOS_SPECIALIST_MISSION;
    if(!selected && env.PATHOS_MISSION)return "";
    const candidates=[];
    const generic="PATHOS Specialist · pathos specialist status · confira a missão e a prova antes de delegar.";
    for(const group of view.groups){
      const item=group[0];
      if(!item.scope.startsWith("specialist/area/") || !item.checkpoint || item.origin!=="specialist")continue;
      const area=item.scope.slice("specialist/area/".length);
      if(!/^[a-z][a-z0-9_-]{0,39}$/.test(area))continue;
      const work=JSON.parse(item.detail);
      if(work.closed===true || (selected && selected!==work.mission))continue;
      const mission=work.mission;
      if(typeof mission!=="string" || mission.length>80 || !/^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/.test(mission))continue;
      const owner=view.groups.find(([e])=>e.scope===item.scope && e.id==="sp-"+area);
      if(!owner || JSON.parse(owner[0].detail).state!=="active")continue;
      if(group.length!==1 || owner.length!==1 || candidates.length)return generic;
      candidates.push({area,mission});
    }
    if(!candidates.length)return "";
    const [{area,mission}]=candidates;
    const {runSpecialist}=await import("./specialist.mjs");
    const plan=runSpecialist(["specialist","plan",area,"--mission",mission,"--dry-run"],cwd);
    if(plan.project!==view.project || !plan.ready || !plan.specialist.checkpoints[0]?.valid)
      return "PATHOS Specialist · prova pendente. Confira pathos specialist status "+area+" antes de retomar.";
    return "PATHOS Specialist · Se esta for a sua missão, confira pathos specialist plan "+area+" --mission "+mission+
      " --dry-run e pathos specialist dashboard --mission "+mission+" --json. Prefira N1ND para leituras exatas. Prévia sem autorização de envio ou escrita.";
  }catch{return "";}
}

const script=fileURLToPath(import.meta.url);
if(process.argv[1]===script && process.argv[2]==="--startup"){
  process.stdout.write(await discover(process.cwd(),process.env));
}

const parentTTL=15*60*1000;
function safeHome(home){
  return realpathSync.native(home)===home && lstatSync(home).isDirectory();
}

// Keep slow catalog locks and verification off the critical path after the deadline.
export function specialistNotice(cwd,env=process.env,session){
  try{
    if(!cwd || !isAbsolute(cwd) || /^[\\/]{2}/.test(cwd) || env.PATHOS_SPECIALIST_NOTICE==="0")return "";
    if(!env.PATHOS_SPECIALIST_MISSION && env.PATHOS_MISSION)return "";
    let home,marker;
    if(session){
      home=missionDataHome(env);
      if(!safeHome(home))return "";
      const key=[cwd,session,env.PATHOS_SPECIALIST_MISSION || ""];
      const at=slot=>join(home,"hint-"+createHash("sha256").update(JSON.stringify([...key,slot])).digest("hex")+".seen");
      // A reused parent PID must not suppress hints indefinitely. Check both sides of a slot boundary.
      const now=Date.now(),slot=/^parent-\d+$/.test(session) ? Math.floor(now/parentTTL) : null;
      marker=at(slot);
      if(lstatSync(marker,{throwIfNoEntry:false}))return "";
      if(slot!==null && lstatSync(at(slot-1),{throwIfNoEntry:false})?.mtimeMs>now-parentTTL)return "";
    }
    const msg=execFileSync(process.execPath,["--disable-warning=ExperimentalWarning",script,"--startup"],
      {cwd,env,timeout:process.platform==="win32" ? 2000 : 650,windowsHide:true,encoding:"utf8",maxBuffer:2048,stdio:["ignore","pipe","ignore"]});
    if(!msg || !session)return msg;
    if(!safeHome(home))return "";
    // Exclusive creation suppresses parallel duplicate deliveries. Never persist prompt or raw session.
    writeFileSync(marker,"",{flag:"wx",mode:0o600});
    return msg;
  }catch{return "";}
}
