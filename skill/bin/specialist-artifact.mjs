import {createHash,randomUUID} from "node:crypto";
import {lstatSync,realpathSync,mkdirSync,writeFileSync,readFileSync,openSync,closeSync,fsyncSync,fstatSync,constants} from "node:fs";
import {join,parse,resolve,sep,relative,isAbsolute} from "node:path";
import {reviewDraft} from "./specialist-draft.mjs";
import {readProofText} from "./specialist-proof.mjs";

function need(ok){if(!ok)throw Error("Artifact unavailable or changed. Inspect the private lab before continuing.");}
const sha=b=>createHash("sha256").update(b).digest("hex");
function directory(path){
  need(path===resolve(path) && !path.startsWith("\\\\"));
  let at=parse(path).root;
  for(const part of path.slice(at.length).split(sep).filter(Boolean)){
    at=join(at,part);
    need(lstatSync(at).isDirectory() && realpathSync.native(at)===at);
  }
  const st=lstatSync(path,{bigint:true});
  return [st.dev,st.ino,st.birthtimeNs].join("-");
}
function file(dir,id,label,text,digest,create){
  need(directory(dir)===id);
  const path=join(dir,label+".txt");
  if(create){
    need(sha(text)===digest);
    const fd=openSync(path,"wx",0o600);
    try{writeFileSync(fd,text);fsyncSync(fd);}finally{closeSync(fd);}
  }
  const st=lstatSync(path,{bigint:true});
  need(st.isFile() && st.nlink===1n && st.size<=8192n && realpathSync.native(path)===path);
  const fd=openSync(path,constants.O_RDONLY | (constants.O_NOFOLLOW??0) | (constants.O_NONBLOCK??0));
  try{
    const actual=fstatSync(fd,{bigint:true});
    need(actual.isFile() && actual.ino===st.ino && actual.dev===st.dev && actual.size===st.size && actual.nlink===1n);
    need(sha(readFileSync(fd))===digest && directory(dir)===id);
  }finally{closeSync(fd);}
  return path;
}

// Drafts remain the single authority for publication in the private lab.
// Directories are immutable evidence, never a signal of acceptance by themselves.
export function artifact(ctx){
  // Revocation must succeed even if an object cannot be read. Never return an unchecked path.
  const undo=ctx.cmd==="undo-draft"?reviewDraft(ctx):null;
  try{
    const result=verifiedArtifact(ctx);
    return {...result,labIntact:true,...(undo?{reused:!!undo.reused}:{})};
  }catch{
    if(undo)return {...undo,labOnly:true,labIntact:false,active:null,version:2,checkoutWritten:false};
    throw Error("Lab verification failed. Inspect private storage and the current reservation.");
  }
}
function verifiedArtifact(ctx){
  const {db,team,view,fence,digest,home,cmd}=ctx;
  const draft=db.prepare("SELECT * FROM drafts WHERE team=? AND fence=? AND digest=?").get(team,fence,digest);
  need(draft && ["accepted","reverted"].includes(draft.state));
  const path=relative(view.root,home);
  need(path===".." || path.startsWith(".."+sep) || isAbsolute(path));
  const origin=directory(view.root),catalog=directory(home);
  const entry=db.prepare("SELECT * FROM artifacts WHERE fence=?").get(fence);
  const create=!entry;
  if(create)need(cmd==="stage-draft" && draft.state==="accepted");
  const key=entry?.key??randomUUID();
  need(/^[0-9a-f-]{36}$/.test(key));
  const dir=join(home,"artifact-"+key);
  if(entry)need(entry.origin===origin && entry.catalog===catalog);
  const reverting=cmd==="undo-draft";
  const active=draft.state==="accepted" && !reverting;
  let preview,source;
  if(active){
    preview=reviewDraft({...ctx,cmd:"draft"}).preview;
    const [ref]=JSON.parse(db.prepare("SELECT resources FROM leases WHERE fence=?").get(fence).resources);
    source=readProofText(view.root,{path:ref.path,sha256:draft.base,bytes:lstatSync(join(view.root,ref.path)).size});
  }
  if(create)mkdirSync(dir,{mode:0o700});
  const id=entry?.identity??directory(dir);
  const base=file(dir,id,"base",source,draft.base,create);
  const after=file(dir,id,"candidate",preview,digest,create);
  need(directory(view.root)===origin && directory(home)===catalog);
  if(active)need(reviewDraft({...ctx,cmd:"draft"}).preview===preview);
  if(create){
    db.prepare("INSERT INTO artifacts VALUES(?,?,?,?,?,?)").run(fence,key,id,origin,catalog,Date.now());
    db.prepare("INSERT INTO audit(project,node,action,at) VALUES(?,?,?,?)").run(view.project,"claim-"+fence,"lab-stage",Date.now());
  }
  return {fence,state:active?"accepted":"reverted",active:active?after:base,sha256:active?digest:draft.base,
    version:active?1:2,reused:!create && (!reverting||draft.state==="reverted"),checkoutWritten:false,labOnly:true};
}
