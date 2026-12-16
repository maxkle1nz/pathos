import {createHash} from "node:crypto";
import {readdirSync,closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync} from "node:fs";
import {isAbsolute, join, parse, resolve, sep} from "node:path";

const slug = /^[a-z0-9][a-z0-9._-]{0,95}$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const device = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;
const count = n => Number.isSafeInteger(n) && n >= 0;
const only = (a,v) => Array.isArray(a) && a.length === 1 && a[0] === v;

function canonical(path) {
  if (typeof path !== "string" || !isAbsolute(path) || /^[\\/]{2}/.test(path)
    || path.split(/[\\/]/).some(x=>x===".." || x===".")) return null;
  const absolute=resolve(path);
  let p=parse(absolute).root;
  for(const part of absolute.slice(p.length).split(sep).filter(Boolean)) {
    if (device.test(part) || /[:\x00-\x1f]|[. ]$/.test(part)) return null;
    p=join(p,part);
    if(!lstatSync(p).isDirectory()) return null;
  }
  return realpathSync.native(absolute)===absolute ? absolute : null;
}

function same(a,b) {
  return b.isFile() && b.nlink===1n && a.dev===b.dev && a.ino===b.ino &&
    a.size===b.size && a.mtimeNs===b.mtimeNs && a.ctimeNs===b.ctimeNs;
}

function readArchive(home,id) {
  const archive=join(home,"missions","archive");
  const active=join(home,"missions",id+".json");
  const file=join(archive,id+".json");
  const check=()=>canonical(archive) && !readdirSync(archive).some(n=>n.toLowerCase().startsWith(id+"--") && n.toLowerCase().endsWith(".json")) && !lstatSync(active,{throwIfNoEntry:false}) && realpathSync.native(file)===file;
  if(!check()) return null;
  const st=lstatSync(file,{bigint:true});
  if(!st.isFile() || st.nlink!==1n || st.size<2n || st.size>4194304n) return null;
  const fd=openSync(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
  try {
    if (!same(st,fstatSync(fd,{bigint:true}))) return null;
    const bytes=Buffer.alloc(Number(st.size));
    for(let i=0;i<bytes.length;) {
      const n=readSync(fd,bytes,i,bytes.length-i,i);
      if(!n)return null;
      i+=n;
    }
    return same(st,fstatSync(fd,{bigint:true})) && check() && same(st,lstatSync(file,{bigint:true})) ? bytes : null;
  } finally {closeSync(fd);}
}

// Evidence of expenditure, never a verdict on deliverable quality. Caller owns the session lease.
export function readReceipt(home, expected) {
  try {
    const {id,workspace,registrationId,sessionId,client,account,model}=expected;
    if (![id,registrationId,sessionId,account,model].every(x=>typeof x==="string" && x.length>0)
      || !slug.test(id) || device.test(id) || id.endsWith(".") || !uuid.test(registrationId)
      || !/^[a-z0-9][a-z0-9._-]{0,119}$/i.test(sessionId) || !["claude","codex"].includes(client)
      || !canonical(home) || !canonical(workspace)) return null;
    const bytes=readArchive(home,id);
    if (!bytes) return null;
    const m=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
    const {poolRun:p,usage:u,finalState}=m;
    if (m.schema!=="pathos-mission-v1" || m.id!==id || m.registrationId!==registrationId ||
        m.sessionId!==sessionId || m.model!==model || m.agent?.client!==client ||
        m.workspace!==workspace || m.account?.name!==account || m.account.paid!==false ||
        m.localDelivery || m.forcedWhileAlive || m.agent.log || m.automaticPool!==true ||
        !count(m.startedAtMs) || Date.parse(m.startedAt)!==m.startedAtMs || !(Date.parse(m.archivedAt)>=m.startedAtMs) ||
        !count(m.exitCode) || finalState!==(m.exitCode===0?"DONE":"DEAD") ||
        p?.client!==client || p.sessionId!==sessionId || p.account?.name!==account ||
        p.account.paid!==false || p.account.home!==m.account.home || !only(p.accounts,account) ||
        m.usageStatus!=="measured" || u?.sessionId!==sessionId || u.model!==model ||
        !only(u.models,model) || !["stream-json","telemetry"].includes(u.source)) return null;
    const {inputTokens:i,outputTokens:o,cacheReadTokens:r,cacheCreationTokens:w,totalTokens:tokens}=u;
    if(![i,o,r,w,tokens,u.reasoningOutputTokens].every(count) || !tokens || u.reasoningOutputTokens>o) return null;
    // Claude separates both caches. Codex stream includes cache hits in input;
    // native Codex telemetry subtracts cache reads from input.
    if(client==="codex" && (w!==0 || (u.source==="stream-json" && r>i))) return null;
    const total=i+o+(client==="claude"?r+w:u.source==="telemetry"?r:0);
    if(total!==tokens) return null;
    const priced=u.costStatus===(client==="claude" && u.source==="stream-json"?"reported":"complete");
    if(priced && (!Number.isFinite(u.costUsd) || u.costUsd<0 || u.costUsd!==u.coveredUsd)) return null;
    if(!priced && (!["partial","unpriced"].includes(u.costStatus) || u.costUsd!==null)) return null;
    return {tokens,costUsd:priced?u.costUsd:null,sessionId,registrationId,
      sha256:createHash("sha256").update(bytes).digest("hex"),finalState};
  } catch {return null;}
}
