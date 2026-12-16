// The inspected tree supplies metadata only. All persistent data stays in the
// local Janitor home, including the previous generated index and its digest.
import { createHash, randomUUID } from "node:crypto";
import {
  lstatSync, mkdirSync, opendirSync, readFileSync, realpathSync, renameSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const stat = path => lstatSync(path, { throwIfNoEntry: false });
const maxBytes = 1024 * 1024;
const maxEntries = 4096;
const maxDocs = 500;
const sensitive = /secret|segredo|credential|credencial|credenciais|password|passwd|senha|token|private|privad|api[ ._-]?key|backup|bkp|copia[ ._-]?de[ ._-]?seguran/i;
const excluded = /(?:^|[ ._-])(?:bak|old|orig|tmp|save|copy|copia|env|key|pem|p12|pfx|rsa|dsa|ecdsa|ed25519|netrc|npmrc|htpasswd|kdbx|keystore|chaves?)(?:[ ._-]|$)/i;

function eligible(name) {
  if (name.length > 180 || !/^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._()-]*\.(md|txt|rst)$/iu.test(name)) return false;
  const normalized = name.normalize("NFKD").replace(/\p{M}/gu, "");
  return !sensitive.test(normalized) && !excluded.test(normalized) &&
    !/^(?:con|prn|aux|nul|com\d|lpt\d)[ .]/i.test(normalized);
}

function canonical(path) {
  return relative(path, realpathSync.native(path)) === "";
}

// Walk before creating any missing component. Never mkdir recursively through
// an existing link or a junction. Dry runs stop at the first absent directory.
function directory(path, create = false) {
  let cursor = parse(path).root;
  for (const part of path.slice(cursor.length).split(sep).filter(Boolean)) {
    cursor = join(cursor, part);
    if (!stat(cursor)) {
      if (!create) return false;
      mkdirSync(cursor, { mode: 0o700 });
    }
    if (!stat(cursor)?.isDirectory() || !canonical(cursor)) throw Error("Unsafe Janitor index directory");
  }
  return true;
}

function inventory(root) {
  const rows = [];
  let truncated = false;
  for (const subdir of ["", "docs"]) {
    // No trailing slash: lstat must inspect the directory entry itself.
    const folder = join(root, subdir);
    if (!stat(folder)?.isDirectory() || !canonical(folder)) continue;
    const dir = opendirSync(folder);
    try {
      let scanned = 0;
      for (let entry; (entry = dir.readSync());) {
        if (++scanned > maxEntries) {
          truncated = true;
          break;
        }
        if (!entry.isFile() || !eligible(entry.name)) continue;
        const path = join(folder, entry.name);
        const s = stat(path);
        if (!s?.isFile() || s.nlink !== 1 || s.size > maxBytes || !canonical(path)) continue;
        const name = subdir ? subdir + "/" + entry.name : entry.name;
        rows.push({ name, size: s.size, date: s.mtime.toISOString() });
      }
    } finally {
      dir.closeSync();
    }
  }
  rows.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const docs = rows.slice(0, maxDocs);
  const lines = ["# Índice de documentação", "", "Metadados da raiz e de `docs/`.", ""];
  if (truncated || rows.length > maxDocs) lines.push("Índice parcial. Limite de entradas atingido.", "");
  if (!docs.length) lines.push("Nenhum documento elegível encontrado na área examinada.");
  else {
    lines.push("| Caminho relativo | Bytes | Modificação (UTC) |", "| --- | ---: | --- |");
    for (const doc of docs) lines.push(`| \`${doc.name}\` | ${doc.size} | ${doc.date} |`);
  }
  return { count: docs.length, content: lines.join("\n") + "\n" };
}

function readPrivate(path) {
  const s = stat(path);
  if (!s) return null;
  if (!s.isFile() || s.nlink !== 1 || s.size > maxBytes || !canonical(path)) throw Error("Unsafe Janitor index file");
  return readFileSync(path);
}

function digest(bytes) {
  return bytes === null ? null : hash(bytes);
}

function publish(path, content, expected) {
  const temp = path + "." + randomUUID() + ".tmp";
  writeFileSync(temp, content, { mode: 0o600, flag: "wx", flush: true });
  if (!directory(dirname(path)) || digest(readPrivate(path)) !== expected) throw Error("Janitor index changed during update");
  renameSync(temp, path);
}

export function indexRoot(root, { apply = false } = {}) {
  if (typeof root !== "string" || !root.trim() || !directory(resolve(root))) throw Error("Missing Janitor index root");
  root = realpathSync(root);
  const base = process.env.PATHOS_JANITOR_HOME || join(homedir(), ".pathos", "janitor");
  if (!isAbsolute(base)) throw Error("PATHOS_JANITOR_HOME must be absolute");
  const id = hash(root);
  const dir = join(resolve(base), "indexes", id);
  const rel = relative(root, dir);
  if (!rel || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep))) {
    throw Error("Janitor index must stay outside the inspected root");
  }

  const path = join(dir, "INDEX.md");
  const statePath = join(dir, "state.json");
  const backup = join(dir, "INDEX.previous.md");
  const { count, content } = inventory(root);
  const exists = directory(dir);
  const current = exists ? readPrivate(path) : null;
  const saved = exists ? readPrivate(statePath) : null;
  const previous = exists ? readPrivate(backup) : null;
  const state = saved === null ? null : JSON.parse(saved.toString("utf8"));
  if (saved === null ? current !== null || previous !== null :
      state?.version !== 1 || state.id !== id || current === null ||
      state.sha256 !== digest(current) || state.previous !== digest(previous)) {
    throw Error("Janitor index conflict. Preserve manual changes and inspect the local state.");
  }

  const sha256 = hash(content);
  const changed = sha256 !== digest(current);
  if (apply === true && changed) {
    directory(dir, true);
    if (current !== null) publish(backup, current, digest(previous));
    publish(path, content, digest(current));
    publish(statePath, JSON.stringify({ version: 1, id, sha256, previous: digest(current) }), digest(saved));
  }
  return { root, changed, count, path };
}
