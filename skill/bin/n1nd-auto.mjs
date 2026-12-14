import {spawnSync} from "node:child_process";
import {existsSync} from "node:fs";
import {resolve,isAbsolute,delimiter} from "node:path";
import {compareLocal, python, metric, trackAdvice, literalRequest, readSource} from "./n1nd.mjs";

// Never infer write permission from a hook's "default" permission_mode.
export function copyRequest(tool, args, cwd) {
  if (!["codex","claude"].includes(tool) || args[0] !== (tool === "codex" ? "exec" : "-p")) return;
  const prompt = args.at(-1);
  if (typeof prompt !== "string" || prompt.length > 600 || /[\r\n]/.test(prompt)) return;
  const match = /^copy function ([a-z_]\w{0,95}) from ((?:[\w-]+\/){0,5}[\w-]+\.py) to ([a-z_][\w-]{0,95}\.py)\.?$/i.exec(prompt)
    || /^copie a (?:função|funcao) ([a-z_]\w{0,95}) de ((?:[\w-]+\/){0,5}[\w-]+\.py) para ([a-z_][\w-]{0,95}\.py)\.?$/i.exec(prompt);
  const hash=hashRequest(prompt,cwd);
  const literal=literalRequest(prompt);
  const files=hash?.files||literal;
  if (!match && !hash && !literal) return;
  let model, writable, dir;
  for (let i=1; i<args.length-1; i++) {
    const key=args[i];
    if (key==="--ignore-user-config" && tool==="codex") continue;
    if (++i >= args.length-1) return;
    const value=args[i];
    if (!value || value.startsWith("-")) return;
    if ((key==="--model" || (tool==="codex" && key==="-m")) && !model) model=value;
    else if (tool==="codex" && ["-C","--cd"].includes(key) && !dir) dir=value;
    else if (tool==="codex" && ["-s","--sandbox"].includes(key) && (value==="workspace-write" || (files && value==="read-only")) && !writable) writable=true;
    else if (tool==="claude" && key==="--permission-mode" && (value==="acceptEdits" || (files && value==="plan")) && !writable) writable=true;
    else if (tool==="codex" && key==="-c" && /^(model_reasoning_effort="(low|medium|high)"|approval_policy="never")$/.test(value)) continue;
    else return;
  }
  if (!model || !writable) return;
  if (files) return dir ? undefined : hash||{root:resolve(cwd),literal};
  const [,name,source,out]=match;
  return {root:resolve(cwd,dir || "."),name,source,out};
}

export function executeCopy(tool, job, env) {
  const {root,name,source,out}=job;
  const tagged=tool ? {...env,PATHOS_N1ND_CLIENT:tool} : env;
  if(job.literal){
    const r=readSource(root,tagged,job.literal.file,job.literal.query);
    if(r.truncated)throw Error("N1ND incomplete result, narrow the query");
    return {operation:"locate",lines:r.matches.map(x=>x[0]),sha256:r.sha256,automatic:true};
  }
  if (job.files) {
    const result=compareLocal(root,job.files,job.expected ? 1 : 2);
    if (job.expected) result.equal=result.sha256[0]===job.expected;
    const operation=job.expected ? "verify" : "compare";
    metric(root,tagged,"autoHash",{operation});
    return {...result,operation,automatic:true};
  }
  const {command,args,options}=python(tagged,root,"n1nd.safe_copy",[]);
  const exe=isAbsolute(command) ? command : (env.PATH || env.Path || "").split(delimiter)
    .filter(p=>isAbsolute(p) && resolve(p).toLowerCase()!==root.toLowerCase())
    .map(p=>resolve(p,process.platform==="win32" ? "python.exe" : "python3")).find(p=>existsSync(p));
  if (!exe) throw new Error("Configure absolute PATHOS_PYTHON for N1ND.");
  const r=spawnSync(exe,args,{...options,windowsHide:true,timeout:10000,encoding:"utf8",
    input:JSON.stringify({name,source,out})});
  if (r.error || r.status!==0) throw new Error("N1ND copy not confirmed. Check destination and journal before retrying.");
  const result=JSON.parse(r.stdout);
  const ready=Boolean(result.receipt);
  trackAdvice(root,tagged,"inline",{family:"literal",proposal:ready},ready,result.plan);
  if (ready) metric(root,tagged,"apply",{...result,cwd:root});
  return result;
}

export function hashRequest(prompt,cwd) {
  if (prompt.length>600 || /[\r\n]/.test(prompt)) return;

  const pair = /^compar(?:e|ar) sha-?256 (?:de )?([\w./-]+) (?:and|e|with|com) ([\w./-]+)$/i.exec(prompt);
  const verify = /^(?:verify sha-?256 of|verifique sha-?256 de|confira sha-?256 de) ([\w./-]+) = ([0-9a-f]{64})$/i.exec(prompt);
  if (!pair && !verify) return;
  const files=pair ? pair.slice(1) : verify ? [verify[1]] : null;
  if (files && files.some(f=>! /^(?:[\w-]+\/){0,5}[\w-][\w.-]*\.[a-z0-9]+$/i.test(f))) return;
  return {root:resolve(cwd),files,expected:verify?.[2].toLowerCase()};
}
