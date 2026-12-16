// Reconhece um prompt que apenas manda ler um arquivo de briefing e extrai o texto útil.
// Funções puras: sem E/S. Quem chama cuida de ler o arquivo com segurança.

const VERBS = [
  "leia e execute",
  "execute as tarefas de",
  "siga o briefing em",
  "follow the instructions in",
  "siga as instruções de",
  "siga as instrucoes de",
  "execute o briefing em",
  "execute o brief em",
  "read and follow",
];
const SEGMENT = /^\.?[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const SECRET = /(^|[._-])(env|auth|credentials?|secrets?|tokens?|passwords?|passwd|cookies?|vault|cofre|keys?|pem|id_rsa|npmrc|netrc)([._-]|$)/i;
const MAX_PATH = 200;
const MAX_BODY = 65536;

export function briefFileRequest(prompt) {
  if (typeof prompt !== "string") return null;
  const text = prompt.trim();
  if (!text || /[\r\n\0]/.test(text)) return null;
  const low = text.toLowerCase();
  const verb = VERBS.find((v) => low.startsWith(v + " "));
  if (!verb) return null;
  let rest = text.slice(verb.length + 1);
  if (rest.endsWith(".")) rest = rest.slice(0, -1);
  if (!rest || rest.length > MAX_PATH || rest.includes("..")) return null;
  if (!/^[A-Za-z0-9._\/-]+$/.test(rest)) return null;
  if (!/\.(md|txt)$/i.test(rest)) return null;
  const parts = rest.split("/");
  for (const p of parts) {
    if ((p.startsWith(".") && !(p === ".agent" && parts.indexOf(p) === 0)) || !SEGMENT.test(p) || SECRET.test(p)) return null;
  }
  return rest;
}

const TITLE = /^#[ \t]+(Briefing|Miss(?:ão|ao))[ \t]*$/i;
const ITEM = /^(?:[-*][ \t]+|\d{1,3}[.)][ \t]+)\S/;

export function briefBody(text) {
  if (typeof text !== "string") return null;
  let t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (!t.trim() || t.length > MAX_BODY) return null;
  if (t.includes("\0") || t.includes("�")) return null;
  if (/^[ \t]*(```|~~~)/m.test(t)) return null;
  const lines = t.replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  if (i < lines.length && TITLE.test(lines[i])) i++;
  const out = [];
  let items = 0;
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) {
      if (out.length) out.push("");
      continue;
    }
    if (ITEM.test(line)) {
      items++;
      out.push(line.replace(/\s+$/, ""));
    } else if (items && /^[ \t]+\S/.test(line)) {
      out.push(line.replace(/\s+$/, ""));
    } else {
      return items ? null : proseBody(text);
    }
  }
  if (!items) return proseBody(text);
  const body = out.join("\n").trim();
  return body || null;
}

// Prosa PT/EN: leituras e escrita separadas por ponto, vírgula antes de verbo de escrita,
// ponto e vírgula ou linhas sem marcador. A validação é toda de writeReads; qualquer dúvida => null.
const WRITE_VERB = "conte|calcule|count|compute|atualize|grave|escreva|crie|salve|gere|registre|update|write|create|save|generate|record";
const PROSE_SPLIT = new RegExp(`;|\\.(?=\\s+\\p{L})|,\\s+(?:e\\s+|and\\s+)?(?=(?:${WRITE_VERB})\\b)`, "iu");

function normalizeClause(c) {
  return c
    .replace(/`([^`\s]+)`/g, "$1")
    .replace(/\b(de|do|in|of)\s+(?:o\s+|the\s+)?(?:arquivo|file)\s+(?=\S)/i, (_, p) => (/^do$/i.test(p) ? "de" : p) + " ")
    .replace(/(\s)\.\//g, "$1")
    .replace(/^\.\//, "")
    .replace(/^(conte|calcule)\s+(bytes)\b/i, "$1 os $2")
    .replace(/^(conte|calcule)\s+(?:os\s+)?(linhas)\b/i, "$1 as $2");
}

function proseBody(text, normalized = false) {
  const t = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replace(/\r\n?/g, "\n");
  const lines = t.split("\n").map((l) => l.trim());
  let i = 0;
  while (i < lines.length && !lines[i]) i++;
  if (i < lines.length && TITLE.test(lines[i])) i++;
  const rest = lines.slice(i).filter(Boolean);
  if (!rest.length || rest.some((l) => /^#/.test(l))) return null;
  const clauses = [];
  for (const line of rest) {
    for (const part of line.split(PROSE_SPLIT)) {
      const c = normalizeClause(part.trim().replace(/^(?:[-*•]|\d+[.)])\s+/, "").replace(/\.$/, "").trim());
      if (c) clauses.push(c);
    }
  }
  if (clauses.length < 2 || !writeReadsSync(clauses.join("; "))) return null;
  if (normalized) return clauses.join("; ");
  const body = rest.join("\n").trim();
  return body || null;
}

import { writeReads } from "./n1nd-write-split.mjs";
function writeReadsSync(s) { return writeReads(s).length > 0; }

export async function readBrief(cwd, prompt, consolidation = false) {
  const file = briefFileRequest(prompt);
  if (!file) return null;
  const { compareLocal } = await import("./n1nd.mjs");
  const chunks = [];
  try {
    compareLocal(cwd, [file], 1, chunks, 65536n, true);
    const raw = new TextDecoder("utf-8", {fatal:true}).decode(Buffer.concat(chunks));
    if (consolidation) {
      const task = raw.trim().replace(/^# (?:Briefing|Missão|Missao)\r?\n\s*/iu,"").replace(/^[-*] +/,"");
      return /^(?:consolide (?:as )?entregas|combine deliveries):/iu.test(task) ? task : null;
    }
    const body = briefBody(raw);
    return body && (proseBody(body,true) ?? body);
  } catch { return null; }
}

export const reportInstruction = "\n\nPATHOS grava sua resposta final como relatório. Use três linhas com conteúdo: Entrega: ... / Evidência: ... / Pendências: ... . Respeite o formato pedido na missão se houver conflito.";
export function finalReport(message) {
  if (typeof message !== "string" || message.length > 32768 || /[\0\x1b]/.test(message)) return null;
  const text = message.trim().replace(/\r\n/g,"\n");
  const fields = text.split("\n").filter(line => line.trim());
  if (fields.length !== 3) return null;
  const labels = [
    "Entrega|Delivery|Deliverables?|Delivered",
    "Evid[êe]ncias?|Evidence|Proof|Provas?",
    "Pend[êe]ncias?|Pending|Open\\s+items|Remaining|Todo",
  ];
  const ok = labels.every((label, i) => {
    const m = new RegExp(`^(?:[-*•]\\s+)?(?:\\*\\*|__)?(?:${label})\\s*(?::\\s*(?:\\*\\*|__)|(?:\\*\\*|__)\\s*:|:)(.*)$`, "iu").exec(fields[i].trim());
    if (!m) return false;
    const value = m[1].replace(/(?:\*\*|__)/g, "").trim();
    return /[\p{L}\d]{2}/u.test(value) && !PLACEHOLDER.test(value);
  });
  return ok ? text + "\n" : null;
}
const PLACEHOLDER = /^(?:ok|sim|yes|tbd|todo|xxx+|lorem.*|placeholder|preencher.*|fill.*|texto|text|<[^>]*>|\[[^\]]*\]|\.{2,}|-+)\.?$/i;

// The caller explicitly names every source. No directory scans, model fallback or inferred approvals.
export async function combineReports(cwd, request, expected) {
  const match = /^(?:consolide (?:as )?entregas|combine deliveries):\s*(.+)$/iu.exec(request.trim());
  if (!match) return null;
  const files = match[1].split(/\s*(?:,|;| e | and )\s*/i);
  if (files.length < 2 || files.length > 12 ||
      files.some(name => briefFileRequest("Read and follow " + name) !== name))
    throw Error("Indique de 2 a 12 relatórios locais distintos.");
  const { compareLocal } = await import("./n1nd.mjs");
  const { checkText } = await import("./n1nd-brief.mjs");
  const versions = compareLocal(cwd,files,2,undefined,32768n).sha256;
  if (expected && (versions.length!==expected.length || versions.some((v,i)=>v!==expected[i]))) throw Error("Relatório alterado desde a entrega.");
  const entries = files.map((file,i) => {
    const chunks = [];
    const hash = compareLocal(cwd,[file],1,chunks,32768n).sha256[0];
    const text = checkText(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)), "report",{maxBytes:32768});
    const report = finalReport(text);
    if (!report || hash !== versions[i]) throw Error("Relatório incompleto ou alterado. Revise as fontes.");
    return {file,sha256:hash,report:report.trim()};
  });
  if (compareLocal(cwd,files,2,undefined,32768n).sha256.some((v,i)=>v!==versions[i]))
    throw Error("Fontes alteradas durante a consolidação.");
  return entries.map(({file,sha256,report}) => "## " + file + "\nSHA256 " + sha256 + "\n\n" + report + "\n").join("\n");
}

// Extract only complete local code names. Never resolve a basename by searching other folders.
export function reviewPaths(body){
  if(typeof body!=="string" || body.length>65536 || body.includes("\0")) return [];
  const names=new Set();
  // Expand explicit sibling names only. No globbing or search outside the list.
  const expanded=body.replace(/(^|[\s(])([a-z0-9_][a-z0-9_.\/-]{0,160}\/)\{([^{}\r\n]{1,512})\}/gi,
    (_,sep,dir,list)=>{
      const parts=list.split(",").map(s=>s.trim());
      if(parts.length>12 || !parts.every(s=>/^[a-z0-9_][a-z0-9_.-]*$/i.test(s)))return sep;
      return sep+parts.map(s=>dir+s).join(" ");
    });
  if(/[{}]/.test(expanded))return [];
  const plain=expanded.replace(/`[^`\r\n]*`|"[^"\r\n]*"/g,s=>/\s/.test(s)?" ":s.slice(1,-1));
  for(const word of plain.split(/[\s,;()]+/)){
    const name=word.replace(/\.$/,"");
    if(name.length>200 || !/^[a-z0-9_][a-z0-9_.\/-]*\.(?:py|c|h|js|mjs|ts|rs|go)$/i.test(name) ||
       name.includes("..") || name.split("/").some(p=>!p || p.startsWith(".") || SECRET.test(p) ||
         /^(?:node_modules|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(p))) continue;
    names.add(name);
    if(names.size>12)return [];
  }
  return [...names];
}

async function localText(cwd,file){
  const {compareLocal}=await import("./n1nd.mjs");
  const {checkText}=await import("./n1nd-brief.mjs");
  const chunks=[];
  const sha256=compareLocal(cwd,[file],1,chunks,65536n,true).sha256[0];
  const raw=new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks));
  checkText(raw,"review",{maxBytes:65536});
  return {raw,sha256};
}

export async function reviewIndex(cwd,request){
  const match=/^(?:Confira o formato dos relatórios|Check report formats):[ \t]+([^\r\n]+)$/iu.exec(request.trim());
  if(!match)return null;
  const files=match[1].split(/\s*,\s*/);
  if(files.length>12 || files.some(f=>!f.endsWith(".json") ||
    briefFileRequest("Read and follow "+f.slice(0,-5)+".md")!==f.slice(0,-5)+".md"))
    throw Error("Indique de 1 a 12 arquivos .json locais.");
  const {compareLocal}=await import("./n1nd.mjs");
  const reports=[];
  for(const file of files){
    const {raw,sha256}=await localText(cwd,file);
    let validJson=true;
    try{JSON.parse(raw);}catch{validJson=false;}
    reports.push({file,sha256,validJson});
  }
  if(compareLocal(cwd,files,1,undefined,65536n,true).sha256.some((h,i)=>h!==reports[i].sha256))
    throw Error("Relatório alterado durante a verificação.");
  return JSON.stringify({operation:"report-format/v1",reports})+"\n";
}

export async function reviewHint(cwd,prompt){
  const brief=briefFileRequest(prompt);
  if(!brief)return null;
  const {raw,sha256:briefHash}=await localText(cwd,brief);
  if(!/\b(?:revisão|revisao|review)\b/iu.test(raw) || /[a-z]:[\/\\]|(?:^|\s)(?:\/|\.\.\/)/im.test(raw))return null;
  const names=reviewPaths(raw);
  if(!names.length)return null;
  const {lstatSync,realpathSync}=await import("node:fs");
  const {resolve,join}=await import("node:path");
  const root=resolve(cwd);
  if(!/^[a-zA-Z0-9_:/ .\\-]+$/.test(root) || realpathSync(root)!==root)return null;
  for(const name of names){
    let path=root;
    for(const part of name.split("/")){
      path=join(path,part);
      if(lstatSync(path).isSymbolicLink())return null;
    }
    const st=lstatSync(path);
    if(!st.isFile() || st.nlink!==1 || realpathSync(path)!==path)return null;
  }
  return {names,brief,briefHash,count:names.length,note:"\n[N1ND] Base local para referências relativas já autorizadas no briefing: "+root.replaceAll("\\","/")+"/ . Use a base com o caminho indicado. Preserve os limites do pedido. Nenhum código foi revisado pelo N1ND."};
}

export function reviewDelta(previous,current){
  const index=rows=>{
    if(!Array.isArray(rows) || rows.length>12)throw Error("Lista de revisão inválida.");
    const map=new Map();
    for(const {file,digest} of rows){
      if(typeof file!=="string" || !file.trim() || map.has(file) ||
         typeof digest!=="string" || !/^[a-f0-9]{64}$/.test(digest))throw Error("Referência de revisão inválida.");
      map.set(file,digest);
    }
    return map;
  };
  const before=index(previous),after=index(current);
  const delta={added:[],changed:[],same:[],removed:[]};
  for(const [file,digest] of after)
    delta[!before.has(file)?"added":before.get(file)===digest?"same":"changed"].push(file);
  for(const file of before.keys())if(!after.has(file))delta.removed.push(file);
  return delta;
}

// Only fingerprints persist. Recheck the explicit inputs after the model finishes.
export async function reviewSnapshot(cwd,hint){
  const {compareLocal}=await import("./n1nd.mjs");
  const hashes=compareLocal(cwd,hint.names,1,undefined,1048576n).sha256;
  const brief=await localText(cwd,hint.brief);
  if(brief.sha256!==hint.briefHash)throw Error("Briefing alterado.");
  return hint.names.map((file,i)=>({file,digest:hashes[i]}));
}

// Only evaluate pre-existing evidence. No commands or file discovery from a report.
// Flat ASCII keys and literal integers keep duplicates and lossy numbers detectable.
function qualityEvidence(op,text,pin){
  const data=JSON.parse(text);
  if(!data || Array.isArray(data) || typeof data!=="object" ||
     /[\\[\]]/.test(text) || (text.match(/{/g)||[]).length!==1 ||
     text.split(":").length!==Object.keys(data).length+1)return;
  for(const [k,v] of Object.entries(data)){
    if(!/^[\w.-]+$/.test(k))return;
    if(typeof v==="string" && /^[\w.-]{1,128}$/.test(v))continue;
    if(!Number.isSafeInteger(v) || v<0 || !new RegExp('"'+k.replaceAll(".","\\.")+'"\\s*:\\s*'+v+'\\s*[,}]').test(text))return;
  }
  const keys=names=>Object.keys(data).sort().join(" ")===names.split(" ").sort().join(" ");
  const artifact=(name,digest)=>{
    if(!/^[\w-][\w.-]{0,127}$/.test(name) || name.includes("..") || SECRET.test(name) ||
       !/^[a-f0-9]{64}$/.test(digest))return;
    const f=pin(name);
    if(f.digest===digest && f.size>0)return f.size;
  };
  if(op==="manifesto"){
    const list=Object.entries(data);
    if(list.length>=1 && list.length<=12 && list.every(([name,digest])=>artifact(name,digest)))return list.length;
    return;
  }
  if(typeof data.revision!=="string" || !/^[a-f0-9]{7,64}$/.test(data.revision) ||
     typeof data.env!=="string" || !/^\w[\w.-]*$/.test(data.env))return;
  if(op==="build" && keys("revision env exitCode file sha256") && data.exitCode===0 && typeof data.file==="string")
    return artifact(data.file,data.sha256);
  if(op==="testes" && keys("revision env exitCode expected passed failed skipped cancelled todo") &&
     data.exitCode===0 && Number.isSafeInteger(data.expected) && data.expected>0 && data.expected===data.passed &&
     [data.failed,data.skipped,data.cancelled,data.todo].every(n=>n===0))return data.passed;
  if(op==="regressão" && keys("revision env baselineRevision baselineEnv metric unit direction before after tolerance") &&
     typeof data.baselineRevision==="string" && /^[a-f0-9]{7,64}$/.test(data.baselineRevision) &&
     data.baselineEnv===data.env && typeof data.metric==="string" && typeof data.unit==="string" &&
     [data.before,data.after,data.tolerance].every(Number.isSafeInteger) &&
     ["lower","higher"].includes(data.direction)){
    const delta=data.after-data.before;
    if((data.direction==="lower"?delta:-delta)<=data.tolerance)return delta;
  }
}

// Snapshot the exact artifact contract before handing control to the writer.
// A receipt covers these files at delivery, never the rest of the mission.
export async function prepareAcceptance(root,prompt,report){
  const brief=briefFileRequest(prompt);
  if(!brief || !/^[\w-][\w.-]*\.json$/i.test(report) || SECRET.test(report))return;
  try{
    const {compareLocal}=await import("./n1nd.mjs");
    const {createHash}=await import("node:crypto");
    const {lstatSync}=await import("node:fs");
    const {join}=await import("node:path");
    const read=name=>{
      const chunks=[];
      const digest=compareLocal(root,[name],1,chunks,65536n,true).sha256[0];
      const raw=Buffer.concat(chunks);
      return {digest,raw,text:new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(raw)};
    };
    const spec=read(brief);
    const lines=spec.text.trim().split(/\r?\n/);
    const declared=lines.filter(s=>/^Aceite local:/i.test(s.trim()));
    let op,source,field,target;
    const requests=lines.filter(s=>/^Confira (?:a |o |os )?(?:build|manifesto|testes|regressão)\b/i.test(s.trim()));
    if(requests.length){
      if(requests.length!==1 || declared.length || requests[0]!==lines.at(-1))return;
      const match=/^Confira (?:a |o |os )?(build|manifesto|testes|regressão) em ([\w-][\w.-]*\.json) e grave (os bytes|a quantidade de arquivos|o total aprovado|a diferença) em ([\w-][\w.-]*\.txt)\.$/.exec(requests[0]);
      if(!match || match[3]!==({build:"os bytes",manifesto:"a quantidade de arquivos",testes:"o total aprovado","regressão":"a diferença"})[match[1]])return;
      [,op,source,,target]=match;
    }else if(declared.length){
      if(declared.length!==1 || declared[0]!==lines.at(-1))return;
      const parts=/^Aceite local: (soma|amplitude|min|max|contagem|sha256|bytes) ([\w-][\w.-]*\.(?:json|txt|md|csv))(?: (\w+))? -> ([\w-][\w.-]*\.txt)$/.exec(declared[0]);
      if(!parts)return;
      [,op,source,field,target]=parts;
    }else{
      const parts=/^Leia ([\w-][\w.-]*\.json) e (some os valores de|calcule a diferença entre maior e menor em) (\w+)\. Grave apenas o inteiro decimal\.$/.exec(lines.at(-1));
      const outputs=[...spec.text.matchAll(/\bCrie ([\w-][\w.-]*\.txt) com o resultado pedido\./g)];
      if(!parts || outputs.length!==1 || lines.filter(s=>/^Leia /.test(s)).length!==1)return;
      op=parts[2].startsWith("some")?"soma":"amplitude";
      source=parts[1];field=parts[3];target=outputs[0][1];
    }
    const files=[brief,source,target,report];
    if(new Set(files.map(f=>f.toLowerCase())).size!==4 || files.slice(1).some(f=>SECRET.test(f)||f.includes("..")) ||
       [target,report].some(f=>lstatSync(join(root,f),{throwIfNoEntry:false})))return;
    const input=read(source);
    let value;
    const pinned=[];
    if(requests.length){
      value=qualityEvidence(op,input.text,name=>{
        if(files.some(f=>f.toLowerCase()===name.toLowerCase()))throw Error();
        const chunks=[];
        const digest=compareLocal(root,[name],1,chunks,4194304n).sha256[0];
        files.push(name);
        pinned.push({digest});
        return {digest,size:chunks.reduce((n,b)=>n+b.length,0)};
      });
    }else if(op==="sha256" || op==="bytes"){
      if(field)return;
      value=op==="sha256"?input.digest:input.raw.length;
    }else{
      if(!source.endsWith(".json") || !field || !/^\s*\{\s*"\w+"\s*:\s*\[\s*-?\d+(?:\s*,\s*-?\d+)*\s*\]\s*\}\s*$/.test(input.text))return;
      const data=JSON.parse(input.text);
      if(!Object.hasOwn(data,field))return;
      const nums=data[field];
      if(!nums.every(Number.isSafeInteger))return;
      const min=Math.min(...nums),max=Math.max(...nums);
      value={min,max,amplitude:max-min,contagem:nums.length,soma:Number(nums.reduce((n,x)=>n+BigInt(x),0n))}[op];
      if(!Number.isSafeInteger(value))return;
    }
    const review=reason=>({status:"review",operation:op,reason,proof:null});
    const verify=()=>{
      if(value===undefined)return review("evidence");
      try{
        const output=read(target),receipt=read(report);
        const hashes=compareLocal(root,files,4,undefined,4194304n,true).sha256;
        if([spec,input,output,receipt,...pinned].some((x,i)=>x.digest!==hashes[i]))return review("changed");
        if(output.text.replace(/\r?\n$/,"")!==String(value))return review("value");
        const obj=JSON.parse(receipt.text);
        if(receipt.text.split(":").length!==4 || /\\/.test(receipt.text) ||
           obj?.valor!==value || obj.arquivo!==target || obj.pendencias!=="nenhuma" ||
           !receipt.text.includes('"valor"') ||
           !new RegExp('"valor"\\s*:\\s*'+JSON.stringify(value)+'\\s*[,}]').test(receipt.text))return review("report");
        const proof=createHash("sha256").update(JSON.stringify(["artifact-v1",op,files,hashes])).digest("hex");
        return {status:"accepted",operation:op,reason:"exact",proof};
      }catch{return review("unreadable");}
    };
    return Object.assign(verify,{operation:op,ready:value!==undefined});
  }catch{return;}
}
