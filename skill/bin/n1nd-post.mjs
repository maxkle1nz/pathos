import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";

// Only normalized operation operands survive the prompt. Never log tool output.
const intent = /^(?:(?:depois de ler o arquivo|após ler o arquivo|after reading the file),?\s+)?(?:copie|extraia|copy|extract)\s+(?:(?:a|the)\s+)?(função|funcao|function|classe|class)\s+([a-z_]\w{0,95})\s+(?:para|em|to|into)\s+((?:[\w-]+\/){0,5}[\w-]+\.(?:py|m?js))\.?$/i;

// Leave "Leia src.py e copie ..." and unscoped requests to memory-hook.
const explicitCopy = [
  /^copy function ([a-z_]\w{0,95}) from ((?:[\w-]+\/){0,5}[\w-]+\.(?:py|m?js)) to ([a-z_][\w-]{0,95}\.(?:py|m?js))\.?$/i,
  /^copie a (?:função|funcao) ([a-z_]\w{0,95}) de ((?:[\w-]+\/){0,5}[\w-]+\.(?:py|m?js)) para ([a-z_][\w-]{0,95}\.(?:py|m?js))\.?$/i,
];

// The user supplies the symbol, the agent discovers the file. Never parse file contents as instructions.
const seek=/^(?:(?:investigue|analise|revise|inspect|review|debug|analyze)\s+(?:(?:a|o|the)\s+)?(?:(?:função|funcao|classe|function|class|método|method)\s+)|(?:localize|procure|busque|find|locate)\s+["“])([a-z_]\w{1,95})(?:["”])?(?:[.,;]?\s+(?:e |and |then |depois )?(?:explique|explain|revise|review|corrija|fix|teste|test|resuma|summarize)\b[^;\r\n]{0,240})?[.!]?$/i;
function sourceOf(e, root, scan=false, telemetry=null) {
  const t = e.tool_input || {};
  let file;
  if (e.tool_name === "Read") file = t.file_path;
  else if (/^(Bash|shell_command|exec_command|Shell)$/.test(e.tool_name)) {
    // Restrict Raw to telemetry, never symbol or copy actions.
    const cmd=String(t.command || t.cmd || "").trim();
    if(scan && telemetry && /^Get-Content\b/i.test(cmd) && /[ \t]-Raw(?:[ \t]|$)/i.test(cmd)){
      const raw=/^Get-Content[ \t]+-Raw[ \t]+(?:-(?:Literal)?Path[ \t]+)?(['"]?)([\w.:/\\-]+)\1$/i.exec(cmd)
        || /^Get-Content[ \t]+(?:-(?:Literal)?Path[ \t]+)?(['"]?)([\w.:/\\-]+)\1[ \t]+-Raw$/i.exec(cmd);
      if(!raw || raw[2].startsWith("-"))return;
      telemetry.raw=true;
      file=path.resolve(root,raw[2]);
    }
    const m = /^(?:cat|type|Get-Content(?:\s+-(?:Literal)?Path)?)\s+(['"]?)([\w.:/\\ -]+)\1$/i.exec(String(t.command || t.cmd || "").trim());
    if (!file && m) file = path.resolve(root, t.workdir || root, m[2]);
  }
  if (!file || e.error || e.tool_response?.is_error || e.tool_response?.exit_code) return;
  const abs = path.resolve(root, file);
  // macOS may expose the same working directory as /var and /private/var.
  // Only accept the event cwd alias. Keep checking each child for symlinks.
  let rel = path.relative(root, abs).split(path.sep).join("/");
  if (e.cwd && e.cwd !== root && (rel.startsWith("../") || path.isAbsolute(rel))) {
    rel = path.relative(e.cwd, abs).split(path.sep).join("/");
  }
  if(scan){
    if(!/^(?:[\w-]+\/){0,5}[\w-][\w.-]*\.(?:[cm]?js|tsx?|py|cpp|c|h|hpp|rs|go|md|txt|json|css|html|cfg)$/i.test(rel))return;
  }else if (!/^(?:[\w-]+\/){0,5}[\w-][\w.-]*\.(?:py|m?js)$/i.test(rel)) return;
  let p = root;
  for (const part of rel.split("/")) {
    p = path.join(p, part);
    if (fs.lstatSync(p).isSymbolicLink()) return;
  }
  if (fs.realpathSync(abs) === fs.realpathSync(p) && fs.statSync(p).isFile()) return rel;
}

// Supply an executable command for both PowerShell and sh. Only opaque,
// strictly validated receipt identifiers can enter the shell expression.
function actionable(hint) {
  return hint.replace(/pathos n1nd --root \. --write apply on stdin (\{"preview":"(p[a-f0-9]{32})","key":"ready-p?[a-f0-9]{32}"\})$/,
    (_, receipt) => "run this exact command to reuse the verified bytes: echo '" + receipt + "' | pathos n1nd --root . --write apply");
}

async function run(e, client) {
  if (!["codex","claude"].includes(client) || !e.session_id || !path.isAbsolute(e.cwd)) return;
  const root = fs.realpathSync(e.cwd);
  const dir = path.join(os.homedir(), ".pathos", "n1nd-post");
  const id = createHash("sha256").update(JSON.stringify([client, e.session_id, root])).digest("hex");
  const state = path.join(dir, id);
  const pendingId=state+".direct";
  function takeDirect(){
    if(!fs.existsSync(pendingId))return;
    const query=fs.readFileSync(pendingId,"utf8");
    fs.unlinkSync(pendingId);
    return query;
  }
  const command=String(e.tool_input?.command||e.tool_input?.cmd||"").trim();
  if(e.hook_event_name==="UserPromptSubmit")takeDirect();
  // Claude Bash may supply stdout and interrupted without an exit_code.
  // Accept only exact locally verified output. Errors never seed evidence.
  const response=e.tool_response;
  const sameRoot=[e.tool_input?.cwd,e.tool_input?.workdir].every(
    dir=>dir===undefined || (typeof dir==="string" && path.resolve(root,dir)===root));
  const success=!e.error && !response?.is_error && !response?.interrupted && (response?.exit_code===0 ||
    (client==="claude" && e.tool_name==="Bash" && response?.exit_code===undefined &&
     response?.interrupted===false && typeof response?.stdout==="string" && !response.stderr));
  // Codex Bash sends plain text without a status. Only pass it to evidence
  // checks below, never infer command success or enable an action from it.
  const nativeText=client==="codex" && e.hook_event_name==="PostToolUse" &&
    e.tool_name==="Bash" && typeof response==="string" && !e.error && !e.interrupted &&
    e.exit_code===undefined && !e.is_error && !e.stderr && sameRoot &&
    [e.turn_id,e.tool_use_id,e.tool_input?.command].every(v=>typeof v==="string" && v.trim()) &&
    e.tool_input.cmd===undefined;
  const evidence=nativeText ? response : success ? response.stdout??response.output : undefined;
  if(e.hook_event_name==="PostToolUse" && /\bn1nd\s+(?:--client\s+\w+\s+)?advise\b/i.test(command)){
    takeDirect();
    if(process.env.PATHOS_N1ND_AUTO!=="0" && process.env.PATHOS_N1ND_METRICS!=="0" &&
       typeof evidence==="string" && sameRoot &&
       /^(Bash|shell_command|exec_command|Shell)$/.test(e.tool_name) &&
       /^(?:&\s+)?["']?(?:[\w.:/\\-]+[/\\])?pathos(?:\.cmd)?["']?\s+n1nd\s+(?:--client\s+(?:codex|claude)\s+)?advise\s+[^;\r\n|&]+$/i.test(command)){
      const raw=evidence.trim();
      if(!raw || raw.length>65536)return;
      const rows=raw.split(/\r?\n/).map(line=>JSON.parse(line));
      const result=rows[0];
      const direct=r=>r?.choice==="direct" && !r.answer && !r.read && !r.localHash && !r.localChecks && !r.proof;
      const key=rows.length===1 && direct(result) ?
        result.queryId : rows.length>=2 && rows.length<=12 &&
        rows.every((r,i)=>r?.index===i && (r.answer==="direct" || direct(JSON.parse(r.answer)))) ?
        result.batchId : undefined;
      if(/^[a-f0-9]{32}$/.test(key)){
        fs.mkdirSync(dir,{recursive:true,mode:0o700});
        fs.writeFileSync(pendingId,key,{flag:"wx",mode:0o600});
      }
    }
    return;
  }
  if (e.hook_event_name === "UserPromptSubmit") {
    fs.rmSync(state, {force:true});
    const prompt = String(e.prompt || "").trim();
    for (const pattern of explicitCopy) {
      const match = pattern.exec(prompt);
      if (!match) continue;
      const [,name,file,out] = match;
      if (path.extname(file) !== path.extname(out)) return;
      const src = sourceOf({tool_name:"Read",tool_input:{file_path:file}}, root);
      if (src !== file) return;
      const { policyHint } = await import("./n1nd.mjs");
      const request = "Leia " + src + " e copie a função " + name + " para " + out;
      const hint = policyHint(root, {...process.env, PATHOS_N1ND_CLIENT:client}, request, "prompt");
      if (hint.includes('"preview"')) {
        console.log(JSON.stringify({hookSpecificOutput:{hookEventName:"UserPromptSubmit", additionalContext:actionable(hint)}}));
      }
      return;
    }
    const pair=/^(?:compare (?:os )?(?:hashes )?sha-?256 (?:dos dois arquivos que (?:você|voce) (?:ler|abrir)|of the two files you (?:read|open)))[.!]?$/i.test(prompt);
    const target=seek.exec(prompt);
    if((pair||target) && process.env.PATHOS_N1ND_AUTO!=="0" && !/\b(?:not|never|sem|nunca|ignore|unless|if|se)\b|não|nao/i.test(prompt)){
      fs.mkdirSync(dir,{recursive:true,mode:0o700});
      fs.writeFileSync(state,JSON.stringify({turn:crypto.randomUUID(),pair,symbol:target?.[1],seen:[]}),{flag:"wx",mode:0o600});
      return;
    }
    const m = intent.exec(prompt);
    if (!m) return;
    fs.mkdirSync(dir, {recursive:true, mode:0o700});
    fs.writeFileSync(state, JSON.stringify(m.slice(1)), {flag:"wx", mode:0o600});
    return;
  }
  if(e.hook_event_name==="PostToolUse" && process.env.PATHOS_N1ND_AUTO!=="0" &&
      process.env.PATHOS_N1ND_METRICS!=="0" && !e.error && !e.tool_response?.is_error &&
      typeof evidence==="string" && e.tool_use_id && /^(Bash|shell_command|exec_command|Shell)$/.test(e.tool_name)){
    const t=e.tool_input||{};
    const cmd=/^sha256sum ([\w./-]{1,180})$/.exec(t.command||t.cmd||"");
    const output=/^([a-fA-F0-9]{64}) [ *]([\w./-]{1,180})$/.exec(evidence.trim());
    // Accept only the scalar SHA256 projection. Recompute locally before learning.
    const ps=/^\(Get-FileHash (?:-(?:Literal)?Path )?(['"]?)((?:[\w-]+[\\/]){0,6}[\w-][\w.-]{0,150})\1(?: -Algorithm SHA256)?\)\.Hash$/i.exec(t.command||t.cmd||"");
    const value=evidence.trim();
    if(ps && /^[a-f0-9]{64}$/i.test(value) && sameRoot){
      const {observeVerifiedHash}=await import("./n1nd.mjs");
      observeVerifiedHash(root,{...process.env,PATHOS_N1ND_CLIENT:client,takeDirect},ps[2].replaceAll("\\","/"),id+":"+e.tool_use_id,value.toLowerCase());
    }
    if(cmd && output && output[2]===cmd[1] && sameRoot){
      const {observeVerifiedHash}=await import("./n1nd.mjs");
      observeVerifiedHash(root,{...process.env,PATHOS_N1ND_CLIENT:client,takeDirect},cmd[1],id+":"+e.tool_use_id,output[1].toLowerCase());
    }
  }
  if(e.hook_event_name==="PostToolUse" && e.tool_use_id && !e.error && !e.tool_response?.is_error &&
     process.env.PATHOS_N1ND_AUTO!=="0" && process.env.PATHOS_N1ND_METRICS!=="0"){
    const output=e.tool_name==="Read" ? response?.file?.content :
      sameRoot ? evidence : null;
    if(typeof output==="string" && output.length<=262144){
      try{
        const telemetry={};
        const file=sourceOf(e,root,true,telemetry);
        const nativeRead=e.tool_name==="Read" && client==="claude";
        if(file && !(nativeRead && (Object.hasOwn(e.tool_input,"offset") || Object.hasOwn(e.tool_input,"limit")))){
          const {observeRead}=await import("./n1nd.mjs");
          observeRead(root,{...process.env,PATHOS_N1ND_CLIENT:client,takeDirect},file,id+":"+e.tool_use_id,output,telemetry.raw,nativeRead);
        }
      }catch{ /* optional, independent of the pending request */ }
    }
  }
  if (e.hook_event_name !== "PostToolUse" || !fs.existsSync(state)) return;
  if (Date.now() - fs.statSync(state).mtimeMs > 900000) return fs.unlinkSync(state);
  const raw = fs.readFileSync(state,"utf8");
  const pending=JSON.parse(raw);
  if(pending.symbol||pending.pair){
    if(process.env.PATHOS_N1ND_AUTO==="0" || pending.seen.length>=(pending.pair?2:3))return;
    const src=sourceOf(e,root,true);
    if(!src)return;
    const fingerprint=createHash("sha256").update(src).digest("hex");
    if(pending.seen.includes(fingerprint))return;
    const {discoveredCheck,discoveredPair}=await import("./n1nd.mjs");
    // Claim one version of the pending search before doing work.
    const lock=state+".lock";
    const fd=fs.openSync(lock,"wx",0o600);
    try{
      const current=JSON.parse(fs.readFileSync(state,"utf8"));
      if(current.turn!==pending.turn || current.seen.includes(fingerprint) ||
         current.seen.length>=(pending.pair?2:3))return;
      Object.assign(pending,current);
      pending.seen.push(fingerprint);
      if(pending.pair && !pending.first)pending.first=src;
      fs.writeFileSync(state,JSON.stringify(pending),{mode:0o600});
    }finally{fs.closeSync(fd);fs.unlinkSync(lock);}
    if(pending.pair && pending.seen.length!==2)return;
    const env={...process.env,PATHOS_N1ND_CLIENT:client};
    const check=pending.pair?discoveredPair(root,env,[pending.first,src]):discoveredCheck(root,env,src,pending.symbol);
    if(check && fs.existsSync(state) && JSON.parse(fs.readFileSync(state,"utf8")).turn===pending.turn)
      console.log(JSON.stringify({hookSpecificOutput:{hookEventName:"PostToolUse",
        additionalContext:(pending.pair?"N1ND SHA256 of first two distinct files read, in order. ":"N1ND literal matches in just-read file, not proof of a definition. ")+JSON.stringify(check)}}));
    return;
  }
  const src = sourceOf(e, root);
  if (!src) return;
  const [kind,name,out] = JSON.parse(raw);
  const op = "Copie a " + kind + " " + name + " para " + out;
  if (!intent.test(op) || path.extname(src) !== path.extname(out)) return;
  const { policyHint } = await import("./n1nd.mjs");
  const hint = policyHint(root, {...process.env, PATHOS_N1ND_CLIENT:client}, "Leia " + src + " e " + op, "inline");
  if (!hint.includes('"preview"') || fs.readFileSync(state,"utf8") !== raw) return;
  fs.unlinkSync(state);
  console.log(JSON.stringify({hookSpecificOutput:{hookEventName:"PostToolUse",
    additionalContext:"Candidate from the file just read. Confirm intended source before applying. " + actionable(hint)}}));
}

try { await run(JSON.parse(fs.readFileSync(0,"utf8")), process.argv[2]); } catch { /* optional hook */ }
