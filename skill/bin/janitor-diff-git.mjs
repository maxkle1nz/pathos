// Extract one bounded setting from reviewed Git blobs. No checkout, status,
// diff driver, textconv, clean filter, JS evaluation or interpreter is used.
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { directory, git, indexPath } from "./janitor-map-git.mjs";

const maxBytes = 256 * 1024;
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const number = "(0|[1-9][0-9]{0,5})";
const jsonField = new RegExp('^\\s*"([A-Za-z_][A-Za-z_0-9]*)"\\s*:\\s*' + number + '\\s*$');
const sensitive = /secret|segredo|credential|credencial|token|password|passwd|senha|cookie|private|api[._-]?key|access[._-]?key|auth|(?:^|[._-])(?:key|keys|env|ssh|aws|vault|pem|pfx|kdbx|netrc|npmrc|id_rsa)(?:[._-]|$)/i;

function validate(source, symbol) {
  if (typeof symbol !== "string" || !/^[A-Za-z_][A-Za-z_0-9]{0,79}$/.test(symbol) || sensitive.test(symbol)) {
    throw Error("Unsafe setting name");
  }
  if (typeof source !== "string" || source.length > 240 || !/\.(?:[mc]?[jt]s|py|json)$/.test(source) ||
      source.split("/").some(name => !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(name) ||
        name.endsWith(".") || sensitive.test(name) || /^(?:con|prn|aux|nul|lpt\d|com\d)(?:\.|$)/i.test(name))) {
    throw Error("Unsafe setting source");
  }
}

function localText(root, source, mode) {
  const file = join(root, source);
  if (!directory(dirname(file))) throw Error("Unsafe setting directory");
  const s = lstatSync(file);
  if (!s.isFile() || s.size > maxBytes || s.nlink !== 1 || relative(file, realpathSync.native(file)) ||
      (process.platform !== "win32" && Boolean(s.mode & 0o100) !== (mode === "100755"))) {
    throw Error("Unsafe, oversized or modified setting file");
  }
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(file)).replace(/\r\n/g, "\n");
}

function blob(root, commit, source) {
  const row = git(root, ["ls-tree", "-lz", "--full-tree", commit, "--", source]);
  const match = /^(100644|100755) blob ([0-9a-f]+) +(\d+)\t([^\0]+)\0$/.exec(row);
  if (!match || !oid.test(match[2]) || Number(match[3]) > maxBytes || match[4] !== source) {
    throw Error("Missing, unsafe or oversized setting blob");
  }
  const [, mode, id] = match;
  const text = git(root, ["cat-file", "blob", id]);
  if (Buffer.byteLength(text) !== Number(match[3])) throw Error("Incomplete setting blob");
  return { id, mode, text: text.replace(/\r\n/g, "\n") };
}

function checkCurrent(root, source, head, current) {
  const record = git(root, ["ls-files", "--stage", "-z", "--", source]);
  if (record !== current.mode + " " + current.id + " 0\t" + source + "\0" ||
      git(root, ["rev-parse", "--verify", "HEAD"]).trim() !== head ||
      localText(root, source, current.mode) !== current.text) {
    throw Error("Setting source is dirty, conflicted or changed during inspection");
  }
}

function extract(text, source, symbol) {
  if (/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(text) ||
      /-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:sk-|ghp_|github_pat_|AKIA)[a-z0-9_-]{12,}|(?:password|senha|secret|token|api[_-]?key)["']?\s*[:=]\s*["'][^"']{4,}/i.test(text)) {
    throw Error("Sensitive or invalid setting source");
  }
  const type = extname(source);
  if (type === ".json") {
    // Flat dictionaries of integer settings only. Detect duplicate keys before
    // any JSON parser can discard the first occurrence.
    const fields = text.trim().match(/^\{([^{}]*)\}$/)?.[1]?.split(",") ?? [];
    const values = new Map();
    for (const field of fields) {
      const part = jsonField.exec(field);
      if (!part || values.has(part[1]) || sensitive.test(part[1])) throw Error("Unsupported setting dictionary");
      values.set(part[1], Number(part[2]));
    }
    if (!values.has(symbol)) throw Error("Missing setting");
    return values.get(symbol);
  }

  const python = type === ".py";
  const annotation = python ? "(?:[ \\t]*:[ \\t]*int)?" : type.endsWith("ts") ? "(?:[ \\t]*:[ \\t]*number)?" : "";
  const start = python ? "" : "(?:export[ \\t]+)?const[ \\t]+";
  const end = python ? "" : ";";
  const declaration = new RegExp("^" + start + symbol + annotation + "[ \\t]*=[ \\t]*" + number + end + "[ \\t]*$", "m");
  const hit = declaration.exec(text);
  const possible = new RegExp("\\b" + symbol + "\\s*(?::\\s*\\w+\\s*)?=(?!=|>)", "g");
  if (!hit || [...text.matchAll(possible)].length !== 1) throw Error("Missing or ambiguous numeric setting");
  // A line-shaped declaration may actually be inside a comment, string,
  // template or function. Accept only a narrow, closed module preamble.
  const prefix = text.slice(0, hit.index);
  if (python) {
    // Limit Python to a settings module. A later augmented assignment,
    // deletion or function call could otherwise change the reported value.
    for (const line of text.split("\n")) {
      if (!line.trim() || /^\s*#/.test(line)) continue;
      if (!/^[A-Za-z_]\w* *(?:: *int *)?= *\d+ *$/.test(line)) {
        throw Error("Unsupported Python settings module");
      }
    }
  } else {
    const preamble = prefix.replace(/^[ \t]*\/\/[^\n]*/gm, "")
      .replace(/^import (?:[\w{}, *\n]+ from )?(?:"[\w./@:-]+"|'[\w./@:-]+');[ \t]*$/gm, "");
    for (const line of preamble.split("\n")) {
      if (!line.trim()) continue;
      if (line.length > 1024 || !/^(?:export \{[ \w,]+\}|(?:export )?const [A-Za-z_]\w* *(?:: *number *)?=[\w.,:{}[\] '"-]+); *$/.test(line)) {
        throw Error("Unsupported JavaScript preamble");
      }
    }
  }
  return Number(hit[1]);
}

export function readSetting(root, source, symbol, base) {
  validate(source, symbol);
  if (typeof root !== "string" || !isAbsolute(root) || /^[\\/]{2}/.test(root) || !directory(resolve(root))) {
    throw Error("Unsafe setting root");
  }
  root = resolve(root);
  const index = indexPath(root);
  const head = git(root, ["rev-parse", "--verify", "HEAD"]).trim();
  if (!oid.test(head)) throw Error("Invalid Git HEAD");
  if (base != null && (typeof base !== "string" || !oid.test(base) || base.length !== head.length)) {
    throw Error("Expected full Git base SHA");
  }
  const current = blob(root, head, source);
  checkCurrent(root, source, head, current);
  const after = extract(current.text, source, symbol);
  let before = after;
  if (base != null && base !== head) {
    if (git(root, ["rev-parse", "--verify", base + "^{commit}"]).trim() !== base) throw Error("Invalid Git base");
    git(root, ["merge-base", "--is-ancestor", base, head]);
    before = extract(blob(root, base, source).text, source, symbol);
    checkCurrent(root, source, head, current);
  }
  if (lstatSync(index + ".lock", { throwIfNoEntry: false })) throw Error("Locked Git index");
  return { head, before, after };
}
