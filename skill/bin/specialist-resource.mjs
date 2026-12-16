import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, parse, resolve, sep } from "node:path";
import { snapshotProof } from "./specialist-proof.mjs";

// Missing paths and directories must obey the same name restrictions as proofs.
const SENSITIVE = /(?:secret|segredo|token|password|passwd|senha|credential|credencia|(?:api|private|access)[_-]?key|id_(?:rsa|dsa|ecdsa|ed25519)|(?:^|[._-])(?:env|auth|cookies?|keys?|pem|p12|pfx|jks|kdbx|keystore|vault|cofre|netrc|npmrc|pypirc|sqlite3?|db)(?:[._-]|$))/i;
const DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;

function requireSafe(ok) {
  if (!ok) throw new Error("unsafe");
}

function keyPart(part) {
  const folded = [...part.toLowerCase().toUpperCase()].map(c => c.toLowerCase()).join("").normalize("NFKC");
  requireSafe(part === part.normalize("NFKC") && /^[\p{L}\p{N}_-][\p{L}\p{N}._-]*$/u.test(part)
    && !part.endsWith(".") && !part.includes("..") && !DEVICE.test(folded) && !SENSITIVE.test(folded));
  return folded;
}

function inspect(root, path) {
  requireSafe(typeof root === "string" && isAbsolute(root) && !/^[\\/]{2}/.test(root)
    && !/[\x00-\x1f\x7f]/.test(root) && !root.split(/[\\/]/).includes("..")
    && (sep !== "\\" || /^[a-z]:[\\/]/i.test(root)));
  requireSafe(typeof path === "string" && path.length && path.length <= 240);
  const parts = path.split("/");
  const key = parts.map(keyPart).join("/");
  const workspace = resolve(root);
  let current = parse(workspace).root;
  for (const name of workspace.slice(current.length).split(sep).filter(Boolean)) {
    current = join(current, name);
    requireSafe(lstatSync(current).isDirectory());
  }
  requireSafe(realpathSync.native(workspace) === workspace);
  for (const [i, name] of parts.entries()) {
    current = join(current, name);
    let before;
    try { before = lstatSync(current, { bigint: true }); }
    catch (err) {
      if (err.code === "ENOENT") return { key, path, base: "missing" };
      throw err;
    }
    requireSafe(!before.isSymbolicLink() && realpathSync.native(current) === current);
    if (before.isDirectory()) continue;
    requireSafe(i === parts.length - 1 && before.isFile() && before.nlink === 1n);
    const { sha256 } = snapshotProof(workspace, path);
    const after = lstatSync(current, { bigint: true });
    const identity = ["dev", "ino", "birthtimeNs", "ctimeNs", "mtimeNs", "size"];
    requireSafe(after.isFile() && after.nlink === 1n && identity.every(k => before[k] === after[k]));
    const base = createHash("sha256").update([...identity.map(k => before[k]), sha256].join(":")).digest("hex");
    return { key, path, base };
  }
  return { key, path, base: "directory" };
}

// Advisory snapshot only. Recheck before integration. No lock or authority to write.
export function resource(root, relative) {
  try { return inspect(root, relative); }
  catch { throw new Error("Recurso local indisponível ou fora do escopo."); }
}
