// Modo leve de lote: deduplica respostas JSON identicas (exceto queryId) com referencia curta.
const ID=/^[0-9a-f]{32}$/;

function parseObject(text){
  if(typeof text!=="string")return null;
  const t=text.trim();
  if(t[0]!=="{")return null;
  try{
    const v=JSON.parse(t);
    return v&&typeof v==="object"&&!Array.isArray(v)?v:null;
  }catch{return null}
}

function isRef(o){
  const k=Object.keys(o);
  return k.length===2&&k.includes("sameAs")&&k.includes("queryId");
}

const hasAnswer=row=>row&&typeof row==="object"&&!("error" in row)&&typeof row.answer==="string";
const validIndex=n=>Number.isInteger(n)&&n>=0;

export function lightBatchRow(row,seen){
  if(!(seen instanceof Map))throw new TypeError("seen deve ser um Map");
  if(!hasAnswer(row))return row;
  const obj=parseObject(row.answer);
  if(!obj||typeof obj.queryId!=="string"||!ID.test(obj.queryId))return row;
  if(Object.hasOwn(obj,"sameAs"))throw new Error("resposta original com formato de referencia");
  if(!validIndex(row.index))return row;
  const {queryId,...rest}=obj;
  // Preserve ordering as well as values, including the order used to hash answers.
  const key=JSON.stringify(rest);
  if(!seen.has(key)){seen.set(key,row.index);return row}
  const prev=seen.get(key);
  if(prev>=row.index)return row;
  const answer=JSON.stringify({sameAs:prev,queryId});
  if(answer.length>=row.answer.length)return row;
  return {...row,answer};
}

export function expandBatchRow(row,prior){
  if(!hasAnswer(row))return row;
  const obj=parseObject(row.answer);
  if(!obj||!Object.hasOwn(obj,"sameAs"))return row;
  if(!isRef(obj))throw new Error("referencia com campos extras");
  const fail=m=>{throw new Error("referencia de lote invalida: "+m)};
  const {sameAs,queryId}=obj;
  if(!validIndex(sameAs))fail("sameAs");
  if(typeof queryId!=="string"||!ID.test(queryId))fail("queryId");
  if(!validIndex(row.index)||sameAs>=row.index)fail("ordem");
  if(!Array.isArray(prior))fail("prior");
  const matches=prior.filter(r=>r&&r.index===sameAs);
  if(matches.length!==1)fail("fonte ausente ou ambigua");
  const src=matches[0];
  if(!hasAnswer(src))fail("linha anterior ausente");
  const base=parseObject(src.answer);
  if(!base||Object.hasOwn(base,"sameAs"))fail("cadeia ou nao objeto");
  if(typeof base.queryId!=="string"||!ID.test(base.queryId))fail("queryId anterior");
  return {...row,answer:JSON.stringify({...base,queryId})};
}
