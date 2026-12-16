import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, join, parse, resolve, sep } from "node:path";
import { checkText } from "./n1nd-brief.mjs";

const LIMIT = 4 * 1024 * 1024;
const SENSITIVE = /(?:secret|segredo|token|password|passwd|senha|credential|credencia|(?:api|private|access)[_-]?key|id_(?:rsa|dsa|ecdsa|ed25519)|(?:^|[._-])(?:env|auth|cookies?|keys?|pem|p12|pfx|jks|kdbx|keystore|vault|cofre|netrc|npmrc|pypirc|sqlite3?|db)(?:[._-]|$))/i;
const DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;

function requireSafe(ok) {
  if (!ok) throw new Error("unsafe");
}

// Every component including the supplied workspace must be a real directory.
function locate(root, parts) {
  const base = resolve(root);
  let current = parse(base).root;
  for (const name of [...base.slice(current.length).split(sep).filter(Boolean), ...parts.slice(0, -1)]) {
    current = join(current, name);
    requireSafe(lstatSync(current).isDirectory());
  }
  const file = join(current, parts.at(-1));
  const stat = lstatSync(file, { bigint: true });
  requireSafe(stat.isFile() && stat.nlink === 1n && stat.size <= LIMIT);
  requireSafe(realpathSync.native(file) === file);
  return { file, stat };
}

function same(a, b) {
  return b.isFile() && b.nlink === 1n && a.ino === b.ino && a.dev === b.dev
    && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

// Hash the original bytes. Validation never turns the evidence into instructions.
function capture(root, path, expected, readable=false) {
  requireSafe(typeof root === "string" && isAbsolute(root) && !/^[\\/]{2}/.test(root));
  requireSafe(typeof path === "string" && path.length > 0 && path.length <= 240);
  const parts = path.split("/");
  for (const part of parts) {
    requireSafe(/^[\p{L}\p{N}_-][\p{L}\p{N}._-]*$/u.test(part) && !part.endsWith(".")
      && !part.includes("..") && !DEVICE.test(part.normalize("NFKC")) && !SENSITIVE.test(part));
  }
  const { file, stat } = locate(root, parts);
  if(readable)requireSafe(stat.size>0n && stat.size<=8192n);
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    requireSafe(same(stat, fstatSync(fd, { bigint: true })));
    const data = Buffer.alloc(Number(stat.size));
    for (let n = 0; n < data.length;) {
      const count = readSync(fd, data, n, data.length - n, n);
      requireSafe(count > 0);
      n += count;
    }
    requireSafe(same(stat, fstatSync(fd, { bigint: true })) && same(stat, locate(root, parts).stat));
    const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
    if(readable)requireSafe(text.trim());
    if (text.trim()) checkText(text, "proof", { maxBytes: LIMIT });
    const sha256=createHash("sha256").update(data).digest("hex");
    if(expected){
      requireSafe(expected.sha256===sha256 && expected.bytes===data.length && data.length<=8192 && text.trim());
      return text;
    }
    return {path,sha256,bytes:data.length};
  } finally {
    closeSync(fd);
  }
}

export function readProofText(root,proof) {
  try{return capture(root,proof.path,proof);}
  catch{throw new Error("Specialist requires current nonempty UTF-8 evidence up to 8192 bytes.");}
}

export function snapshotReadableProof(root,relative) {
  try {return capture(root,relative,undefined,true);}
  catch {throw new Error("Assignment requires safe nonempty UTF-8 evidence up to 8192 bytes.");}
}

export function snapshotProof(root, relative) {
  try { return capture(root, relative); }
  catch { throw new Error("Prova local indisponível ou fora do escopo."); }
}

export function verifyProof(root, proof) {
  try {
    if (!proof || typeof proof !== "object" || Array.isArray(proof)
      || Object.keys(proof).sort().join(",") !== "bytes,path,sha256") return false;
    const { path, bytes, sha256 } = proof;
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > LIMIT
      || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) return false;
    const actual = capture(root, path);
    return actual.bytes === bytes && actual.sha256 === sha256;
  } catch { return false; }
}
