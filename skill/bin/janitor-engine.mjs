// Janitor engine: regenerates marked blocks inside text docs from local sources.
// Pure data transformation: never executes, interpolates or evaluates anything.
// Persistent state, backups and enablement belong to the CLI, not to this module.
import {
  closeSync,
  fsyncSync,
  lstatSync,
  opendirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
  chmodSync,
} from "node:fs";
import { dirname, join, basename, isAbsolute, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { reviewDocument } from "./janitor-review.mjs";
import { applyProse, checkProseNew, checkProseOverlap, isProseKind, proseValue as proseValueImpl, semanticText, validateProsePrefix, validateProseTarget } from "./janitor-prose.mjs";

// Value governed by a prose rule inside a decoded .md text (no prefix, no suffix).
export function proseValue(text, b) {
  return proseValueImpl(text, b);
}

export const JANITOR_LIMITS = Object.freeze({
  maxBlocks: 64,
  maxPathLength: 200,
  maxFileBytes: 1024 * 1024,
  maxBlockBytes: 256 * 1024,
  maxListEntries: 500,
});

export { isProseKind };
const KINDS = new Set(["copy", "scripts", "version", "commands", "files"]);
const DOC_EXT = [".md", ".txt", ".rst"];
const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MARKER_ANY = /<!--\s*\/?\s*janitor\s*:/i;
const OPEN_RE = /^<!-- janitor:([a-z0-9][a-z0-9-]{0,63}) -->$/;
const CLOSE_RE = /^<!-- \/janitor:([a-z0-9][a-z0-9-]{0,63}) -->$/;
const WIN_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
const SECRET_SEG = [
  /^\.env/i,
  /\.(pem|key|p12|pfx|jks|kdbx|keystore)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)/i,
  /^\.?(npmrc|netrc|pypirc|htpasswd)$/i,
  /^\.(ssh|aws|gnupg|kube)$/i,
  /(^|[._-])(secrets?|credentials?|passwords?|tokens?)([._-]|$)/i,
];

function fail(message) {
  throw new Error(`janitor: ${message}`);
}

// ---------- path validation ----------

function checkRelPath(value, label) {
  if (typeof value !== "string" || value.length === 0) fail(`${label}: caminho vazio ou nao textual`);
  if (value.length > JANITOR_LIMITS.maxPathLength) fail(`${label}: caminho longo demais`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value)) fail(`${label}: caracteres de controle no caminho`);
  if (value.includes("\\")) fail(`${label}: use "/" como separador (${value})`);
  if (value.startsWith("/") || /^[a-zA-Z]:/.test(value)) fail(`${label}: caminho absoluto recusado (${value})`);
  if (value.includes(":")) fail(`${label}: ":" recusado (unidade ou fluxo alternativo NTFS) (${value})`);
  if (/[<>"|?*]/.test(value)) fail(`${label}: caracteres invalidos no Windows (${value})`);
  const segs = value.split("/");
  for (const seg of segs) {
    if (seg === "" || seg === "." || seg === "..") fail(`${label}: segmento invalido em ${value}`);
    if (/[. ]$/.test(seg)) fail(`${label}: segmento termina em ponto ou espaco (${value})`);
    if (WIN_RESERVED.test(seg)) fail(`${label}: nome reservado do Windows (${value})`);
    if (/^\.git$/i.test(seg) || /^git~\d+$/i.test(seg)) fail(`${label}: .git recusado (${value})`);
    if (SECRET_SEG.some((re) => re.test(seg))) fail(`${label}: nome de segredo recusado (${value})`);
  }
  return segs;
}

function sameFs(a, b) {
  return process.platform === "win32" || process.platform === "darwin" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

// Walks every component with lstat: no symlink/junction, correct type; returns the lstat of the last one.
function walkSafe(realRoot, segs, label, want) {
  let cur = realRoot;
  let st = null;
  for (let i = 0; i < segs.length; i++) {
    cur = join(cur, segs[i]);
    try {
      st = lstatSync(cur);
    } catch {
      fail(`${label}: nao existe (${segs.slice(0, i + 1).join("/")})`);
    }
    if (st.isSymbolicLink()) fail(`${label}: link simbolico ou juncao recusado (${segs.slice(0, i + 1).join("/")})`);
    const last = i === segs.length - 1;
    if (!last && !st.isDirectory()) fail(`${label}: componente nao e pasta (${segs.slice(0, i + 1).join("/")})`);
    if (last && want === "file" && !st.isFile()) fail(`${label}: nao e arquivo regular`);
    if (last && want === "dir" && !st.isDirectory()) fail(`${label}: nao e pasta`);
  }
  let real;
  try {
    real = realpathSync.native(cur);
  } catch {
    fail(`${label}: realpath falhou`);
  }
  if (!sameFs(real, cur)) fail(`${label}: caminho real difere do pedido (juncao ou alias)`);
  return { st, abs: cur };
}

// ---------- text helpers ----------

function decodeStrict(buf, label) {
  let bom = false;
  let body = buf;
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    bom = true;
    body = buf.subarray(3);
  }
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(body);
  } catch {
    fail(`${label}: nao e UTF-8 valido`);
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) fail(`${label}: caracteres de controle no texto`);
  return { text, bom };
}

function readTextFile(realRoot, rel, label) {
  const segs = checkRelPath(rel, label);
  const { st } = walkSafe(realRoot, segs, label, "file");
  if (st.size > JANITOR_LIMITS.maxFileBytes) fail(`${label}: arquivo maior que o limite`);
  if (st.nlink > 1) fail(`${label}: hardlink recusado`);
  const buf = readFileSync(join(realRoot, ...segs));
  if (buf.length > JANITOR_LIMITS.maxFileBytes) fail(`${label}: arquivo maior que o limite`);
  return { buf, ...decodeStrict(buf, label) };
}

function splitLines(text) {
  return text.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) ?? [];
}

function eolOf(line) {
  const m = /(\r\n|\n|\r)$/.exec(line);
  return m ? m[1] : "";
}

// Tracks fenced code blocks. Returns a stepper: (content) => inFenceBeforeThisLine.
export function makeFenceTracker() {
  let open = null;
  return {
    step(content) {
      const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(content);
      const was = open !== null;
      if (m) {
        if (!open) open = { ch: m[1][0], len: m[1].length };
        else if (m[1][0] === open.ch && m[1].length >= open.len && m[2].trim() === "") open = null;
      }
      return was;
    },
    get isOpen() {
      return open !== null;
    },
  };
}

function validateBodyLines(lines, label) {
  const joined = lines.join("\n");
  if (MARKER_ANY.test(joined)) fail(`${label}: conteudo gerado contem marcador janitor (injecao)`);
  const stripped = joined.replace(/<!--[\s\S]*?-->/g, "");
  if (stripped.includes("<!--")) fail(`${label}: comentario HTML sem fechamento no conteudo`);
  const fence = makeFenceTracker();
  for (const l of lines) fence.step(l);
  if (fence.isOpen) fail(`${label}: cerca de codigo sem fechamento no conteudo`);
  if (Buffer.byteLength(joined, "utf8") > JANITOR_LIMITS.maxBlockBytes) fail(`${label}: bloco maior que o limite`);
}

// ---------- config ----------

function plainKeys(obj, allowed, label) {
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) fail(`${label}: objeto esperado`);
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) fail(`${label}: campo desconhecido "${k}"`);
}

function validateConfig(config) {
  plainKeys(config, ["version", "blocks", "documents", "systemMap", "diffReview"], "config");
  if (config.version !== 1) fail("config: version deve ser 1");
  const { blocks = [], documents = [] } = config;
  if (!Array.isArray(documents) || documents.length > 8) fail("config: documents aceita ate 8 documentos");
  if (config.systemMap !== undefined) {
    const rule = config.systemMap;
    plainKeys(rule, ["target", "project", "include"], "systemMap");
    checkRelPath(rule.target, "systemMap.target");
    if (!/^(?:docs\/system-map|\.pathos\/map)\.ya?ml$/.test(rule.target) ||
        typeof rule.project !== "string" || !/^[a-z0-9][a-z0-9._-]{0,95}$/.test(rule.project)) fail("invalid systemMap target or project");
    if (rule.include !== undefined) {
      if (!Array.isArray(rule.include) || rule.include.length > 32) fail("invalid systemMap.include");
      for (const path of rule.include) checkRelPath(path, "systemMap.include");
    }
  }
  if (!Array.isArray(blocks) || (!blocks.length && !documents.length && !config.systemMap && !config.diffReview)) fail("config: blocks vazio");
  if (config.diffReview !== undefined) {
    const rule = config.diffReview;
    plainKeys(rule, ["target", "source", "symbol", "anchor", "aliases", "topic"], "diffReview");
    checkRelPath(rule.target, "diffReview.target");
    checkRelPath(rule.source, "diffReview.source");
    if (!/\.(md|txt)$/i.test(rule.target) || !/\.(?:[cm]?[jt]s|py|json)$/i.test(rule.source) ||
        typeof rule.symbol !== "string" || !/^[A-Za-z_][A-Za-z_0-9]{1,47}$/.test(rule.symbol) ||
        [...blocks, ...documents].some(b => b?.target?.toLowerCase?.() === rule.target.toLowerCase())) {
      fail("invalid or overlapping diffReview");
    }
    validateProseTarget(rule.target.replace(/\.txt$/i, ".md"), "diffReview");
    semanticText(rule.topic, "diffReview.topic", 120);
    const aliases = rule.aliases ?? [];
    if (!Array.isArray(aliases) || aliases.length > 4) fail("diffReview accepts up to four aliases");
    for (const term of [rule.anchor, ...aliases]) {
      if (typeof term === "string" && /^--[a-z][a-z-]{0,55}$/.test(term)) continue;
      semanticText(term, "diffReview.anchor", 60);
    }
  }
  if (blocks.length > JANITOR_LIMITS.maxBlocks) fail("config: blocos demais");
  const seen = new Set();
  const sources = new Set();
  let hasSemantic = false;
  const out = blocks.map((b, i) => {
    const label = `blocks[${i}]`;
    plainKeys(b, ["target", "id", "source", "kind", "prefix", "extension", "topic"], label);
    if (!KINDS.has(b.kind) && !isProseKind(b.kind)) fail(`${label}: kind invalido`);
    if (b.kind === "semantic") {
      if (hasSemantic) fail("config: no maximo uma regra semantic");
      hasSemantic = true;
      semanticText(b.topic, `${label}.topic`, 160);
    } else if (Object.hasOwn(b, "topic")) {
      fail(`${label}: topic so vale para semantic`);
    }
    if (b.kind === "inline-count") {
      if (typeof b.extension !== "string" || !/^\.[a-z0-9]{1,12}$/i.test(b.extension)) {
        fail(`${label}: extension obrigatoria, use ponto e 1 a 12 letras ou digitos`);
      }
    } else if (Object.hasOwn(b, "extension")) {
      fail(`${label}: extension so vale para inline-count`);
    }
    if (typeof b.id !== "string" || !ID_RE.test(b.id)) fail(`${label}: id invalido`);
    checkRelPath(b.target, `${label}.target`);
    checkRelPath(b.source, `${label}.source`);
    if (!DOC_EXT.some((e) => b.target.toLowerCase().endsWith(e))) fail(`${label}: alvo deve ser .md, .txt ou .rst`);
    const lowSource = b.source.toLowerCase();
    if (b.kind === "copy" && !DOC_EXT.some((e) => lowSource.endsWith(e))) fail(`${label}: fonte copy deve ser .md, .txt ou .rst`);
    if (b.kind === "scripts" && basename(lowSource) !== "package.json") fail(`${label}: fonte scripts deve ser package.json`);
    if (b.kind === "version" && !lowSource.endsWith(".json")) fail(`${label}: fonte version deve ser .json`);
    if (b.kind === "commands" && ![".mjs", ".js", ".cjs", ".md", ".txt"].some((e) => lowSource.endsWith(e))) {
      fail(`${label}: fonte commands deve ser .mjs, .js, .cjs, .md ou .txt`);
    }
    if (isProseKind(b.kind)) {
      validateProseTarget(b.target, label);
      validateProsePrefix(b.prefix, label);
      if (b.kind === "inline-version" && basename(lowSource) !== "package.json") fail(`${label}: fonte inline-version deve ser package.json`);
      if (["sentence", "semantic"].includes(b.kind) && ![".txt", ".md"].some((e) => lowSource.endsWith(e))) fail(`${label}: fonte ${b.kind} deve ser .txt ou .md`);
    } else if (b.prefix !== undefined) {
      fail(`${label}: prefix so vale para regras de prosa`);
    }
    const key = `${b.target.toLowerCase()}\0${b.id}`;
    if (seen.has(key)) fail(`${label}: bloco duplicado (${b.target} ${b.id})`);
    seen.add(key);
    if (b.kind !== "files" && b.kind !== "inline-count") sources.add(lowSource);
    const block = { target: b.target, id: b.id, source: b.source, kind: b.kind };
    if (isProseKind(b.kind)) block.prefix = b.prefix;
    if (b.kind === "semantic") block.topic = b.topic;
    if (b.kind === "inline-count") block.extension = b.extension.toLowerCase();
    return block;
  });
  checkProseOverlap(out);
  if (config.systemMap && sources.has(config.systemMap.target.toLowerCase())) fail("systemMap target is a block source");
  const targets = new Set();
  for (const doc of documents) {
    plainKeys(doc, ["target", "sources"], "document");
    if (!Array.isArray(doc.sources) || !doc.sources.length || doc.sources.length > 4) fail("document: 1 a 4 fontes");
    for (const path of [doc.target, ...doc.sources]) {
      checkRelPath(path, "document");
      if (!/\.(md|txt)$/i.test(path)) fail("document: apenas .md ou .txt");
      validateProseTarget(path.replace(/\.txt$/i, ".md"), "document");
    }
    const key = doc.target.toLowerCase();
    if (targets.has(key) || out.some(b => b.target.toLowerCase() === key && b.target !== doc.target)) fail("document: alvo duplicado");
    targets.add(key);
    for (const source of doc.sources) sources.add(source.toLowerCase());
  }
  for (const b of [...out, ...documents]) {
    if (sources.has(b.target.toLowerCase())) fail(`alvo tambem e fonte: ${b.target}`);
  }
  return out;
}

// ---------- generators (data only) ----------

function parseJson(text, label) {
  try {
    return JSON.parse(text);
  } catch {
    fail(`${label}: JSON invalido`);
  }
}

function countFiles(realRoot, b, label) {
  const segs = checkRelPath(b.source, label);
  const { abs } = walkSafe(realRoot, segs, label, "dir");
  const dir = opendirSync(abs);
  let scanned = 0;
  let count = 0;
  try {
    for (let entry; (entry = dir.readSync());) {
      if (++scanned > JANITOR_LIMITS.maxListEntries) fail(`${label}: entradas demais`);
      const name = entry.name;
      if (!entry.isFile() || name.startsWith(".") || !name.toLowerCase().endsWith(b.extension)) continue;
      if (SECRET_SEG.some(re => re.test(name)) || /secret|credential|password|token|api[ ._-]?key|senha|segredo/i.test(name)) continue;
      const path = join(abs, name);
      const st = lstatSync(path);
      if (st.isFile() && st.nlink === 1 && sameFs(realpathSync.native(path), path)) count++;
    }
  } finally {
    dir.closeSync();
  }
  if (!count) fail(`${label}: nenhum arquivo elegivel para inline-count`);
  return String(count);
}

function readSemantic(realRoot, block, targetText) {
  const label = `${block.target}#${block.id}`;
  const current = semanticText(proseValue(targetText, block), `${label} atual`);
  const { text } = readTextFile(realRoot, block.source, `${label} fonte`);
  const candidates = [];
  const seen = new Set();
  for (const line of text.split(/\r\n?|\n/)) {
    if (/^ *$/.test(line)) continue;
    if (!line.startsWith("- ")) fail(`${label}: lista semantic exige linhas com "- "`);
    const value = semanticText(line.slice(2), `${label} candidata`);
    const key = value.normalize("NFKC").toLowerCase().replace(/ +/g, " ");
    if (seen.has(key)) fail(`${label}: candidata semantic duplicada`);
    seen.add(key);
    candidates.push(value);
    if (candidates.length > 8) fail(`${label}: semantic exige de 2 a 8 candidatas`);
  }
  if (candidates.length < 2) fail(`${label}: semantic exige de 2 a 8 candidatas`);
  return Object.freeze({ topic: block.topic, current, candidates: Object.freeze(candidates) });
}

function generate(realRoot, b) {
  const label = `${b.target}#${b.id}`;
  let lines;
  if (b.kind === "copy") {
    const { text } = readTextFile(realRoot, b.source, `${label} fonte`);
    const norm = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
    lines = norm === "" ? [] : norm.split("\n");
  } else if (b.kind === "scripts") {
    const { text } = readTextFile(realRoot, b.source, `${label} fonte`);
    const pkg = parseJson(text, `${label} fonte`);
    const scripts = pkg && typeof pkg === "object" ? pkg.scripts : undefined;
    if (scripts === undefined) lines = [];
    else {
      if (scripts === null || typeof scripts !== "object" || Array.isArray(scripts)) fail(`${label}: scripts invalido`);
      const names = Object.keys(scripts);
      if (names.length > JANITOR_LIMITS.maxListEntries) fail(`${label}: scripts demais`);
      for (const n of names) if (!/^[A-Za-z0-9:_.-]{1,64}$/.test(n)) fail(`${label}: nome de script invalido`);
      lines = names.map((n) => `- \`${n}\``);
    }
  } else if (b.kind === "version") {
    const { text } = readTextFile(realRoot, b.source, `${label} fonte`);
    const pkg = parseJson(text, `${label} fonte`);
    const v = pkg && typeof pkg === "object" ? pkg.version : undefined;
    if (typeof v !== "string" || !/^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/.test(v)) fail(`${label}: campo version ausente ou invalido`);
    lines = [v];
  } else if (b.kind === "inline-version") {
    const { text } = readTextFile(realRoot, b.source, `${label} fonte`);
    const pkg = parseJson(text, `${label} fonte`);
    const v = pkg && typeof pkg === "object" ? pkg.version : undefined;
    lines = [checkProseNew("inline-version", v, `${label} fonte`)];
  } else if (b.kind === "inline-count") {
    lines = [countFiles(realRoot, b, `${label} fonte`)];
  } else if (b.kind === "sentence") {
    const { text } = readTextFile(realRoot, b.source, `${label} fonte`);
    const body = text.replace(/(\r\n|\n|\r)$/, "");
    if (/[\r\n]/.test(body)) fail(`${label} fonte: a frase deve ter uma so linha`);
    lines = [checkProseNew("sentence", body, `${label} fonte`)];
  } else if (b.kind === "commands") {
    const { text } = readTextFile(realRoot, b.source, `${label} fonte`);
    const seen = new Set();
    lines = [];
    for (const raw of text.split(/\r\n|\n|\r/)) {
      const m = /^\s*(pathos\s+[a-z][^\r\n]*?)\s*$/.exec(raw);
      if (!m) continue;
      const cmd = m[1];
      if (cmd.includes("`") || cmd.includes("${") || MARKER_ANY.test(cmd)) continue;
      if (seen.has(cmd)) continue;
      seen.add(cmd);
      lines.push(`- \`${cmd}\``);
      if (lines.length > JANITOR_LIMITS.maxListEntries) fail(`${label}: comandos demais`);
    }
  } else {
    const segs = checkRelPath(b.source, `${label} fonte`);
    walkSafe(realRoot, segs, `${label} fonte`, "dir");
    const dir = join(realRoot, ...segs);
    const names = [];
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const n = ent.name;
      if (n.startsWith(".")) continue;
      if (!ent.isFile()) continue; // symlinks and dirs are not regular files here
      // eslint-disable-next-line no-control-regex
      if (/[\u0000-\u001f\u007f`<>|*_\[\]]/.test(n)) continue;
      if (SECRET_SEG.some((re) => re.test(n))) continue;
      names.push(n);
    }
    names.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
    if (names.length > JANITOR_LIMITS.maxListEntries) fail(`${label}: arquivos demais`);
    lines = names.map((n) => `- \`${n}\``);
  }
  validateBodyLines(lines, label);
  return lines;
}

// ---------- target rewriting ----------

function rewriteTarget(target, text, blocks, generated) {
  const ids = new Map(blocks.map((b) => [b.id, b]));
  const lines = splitLines(text);
  const fence = makeFenceTracker();
  const regions = new Map(); // id -> {openIdx, closeIdx}
  let current = null;
  for (let i = 0; i < lines.length; i++) {
    const content = lines[i].replace(/(\r\n|\n|\r)$/, "");
    const inFence = fence.step(content);
    if (inFence) continue;
    if (!MARKER_ANY.test(content)) continue;
    const mo = OPEN_RE.exec(content);
    const mc = CLOSE_RE.exec(content);
    if (!mo && !mc) fail(`${target}:${i + 1}: marcador janitor malformado ou injetado`);
    if (mo) {
      const id = mo[1];
      if (current) fail(`${target}:${i + 1}: marcador aninhado (${id} dentro de ${current.id})`);
      if (!ids.has(id)) fail(`${target}:${i + 1}: marcador "${id}" nao configurado`);
      if (regions.has(id)) fail(`${target}:${i + 1}: marcador "${id}" duplicado`);
      if (eolOf(lines[i]) === "") fail(`${target}:${i + 1}: marcador de abertura sem fim de linha`);
      current = { id, openIdx: i };
      regions.set(id, current);
    } else {
      const id = mc[1];
      if (!current || current.id !== id) fail(`${target}:${i + 1}: fechamento "${id}" sem abertura correspondente`);
      current.closeIdx = i;
      current = null;
    }
  }
  if (current) fail(`${target}: bloco "${current.id}" sem fechamento`);
  for (const id of ids.keys()) if (!regions.has(id)) fail(`${target}: marcadores do bloco "${id}" ausentes`);

  const order = [...regions.values()].sort((a, b) => a.openIdx - b.openIdx);
  let out = "";
  let pos = 0;
  for (const r of order) {
    for (; pos <= r.openIdx; pos++) out += lines[pos];
    const eol = eolOf(lines[r.openIdx]);
    const gen = generated.get(r.id);
    out += gen.map((l) => l + eol).join("");
    pos = r.closeIdx;
  }
  for (; pos < lines.length; pos++) out += lines[pos];
  return out;
}

// ---------- atomic write ----------

function atomicWrite(abs, data, mode) {
  const tmp = join(dirname(abs), `.${basename(abs)}.janitor-${process.pid}-${randomBytes(4).toString("hex")}.tmp`);
  let fd;
  try {
    fd = openSync(tmp, "wx", 0o600);
    let off = 0;
    while (off < data.length) off += writeSync(fd, data, off, data.length - off);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    if (mode !== undefined) chmodSync(tmp, mode & 0o7777);
    renameSync(tmp, abs);
  } catch (err) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
    try {
      unlinkSync(tmp); // our own temp file only
    } catch {
      /* ignore */
    }
    throw err;
  }
}

// ---------- public API ----------

function rootDirectory(root) {
  if (typeof root !== "string" || root === "" || !isAbsolute(root)) fail("root deve ser caminho absoluto");
  let realRoot;
  try {
    realRoot = realpathSync.native(resolve(root));
    if (!statSync(realRoot).isDirectory()) fail("root nao e pasta");
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("janitor:")) throw err;
    fail("root inacessivel");
  }
  return realRoot;
}

export function semanticInput(root, config) {
  const realRoot = rootDirectory(root);
  const block = validateConfig(config).find(b => b.kind === "semantic");
  if (!block) return null;
  const file = readTextFile(realRoot, block.target, `${block.target} alvo`);
  return readSemantic(realRoot, block, file.text);
}

export function runJanitor(root, config, { apply = false, beforeWrite, guardWrite, semantic, review = {}, systemMap, diff } = {}) {
  // One request-scoped cache, even if the caller reuses its review options.
  review.n1ndPairs = new Map();
  const realRoot = rootDirectory(root);
  if (beforeWrite !== undefined && typeof beforeWrite !== "function") fail("beforeWrite deve ser funcao");
  if (semantic !== undefined && typeof semantic !== "function") fail("semantic deve ser funcao");
  const blocks = validateConfig(config);
  let snapshot;
  function produce(b, targetText) {
    if (b.kind !== "semantic") return generate(realRoot, b);
    const text = targetText ?? readTextFile(realRoot, b.target, `${b.target} alvo`).text;
    const input = readSemantic(realRoot, b, text);
    const serialized = JSON.stringify(input);
    if (snapshot !== undefined && serialized !== snapshot) fail(`${b.source}: source changed during generation`);
    snapshot = serialized;
    const choice = semantic ? semantic(input) : 0;
    if (!Number.isInteger(choice) || choice < 0 || choice > input.candidates.length) {
      fail("semantic exige um indice inteiro de 0 ao numero de candidatas");
    }
    return [choice === 0 ? input.current : input.candidates[choice - 1]];
  }

  // Phase 1: validate and compute everything in memory.
  const generated = new Map(); // target.lower -> Map(id -> lines)
  const groups = new Map();
  for (const b of blocks) {
    const k = b.target.toLowerCase();
    if (!groups.has(k)) groups.set(k, { target: b.target, blocks: [] });
    groups.get(k).blocks.push(b);
  }
  const sourceFiles = new Map();
  const documents = [];
  for (const doc of config.documents ?? []) {
    const k = doc.target.toLowerCase();
    if (!groups.has(k)) groups.set(k, { target: doc.target, blocks: [] });
    const group = groups.get(k);
    group.sources = doc.sources.map(path => {
      if (!sourceFiles.has(path)) sourceFiles.set(path, readTextFile(realRoot, path, path));
      return { path, text: sourceFiles.get(path).text };
    });
  }
  const plans = [];
  const blockReport = [];
  for (const [k, g] of groups) {
    const gen = new Map();
    const file = readTextFile(realRoot, g.target, `${g.target} alvo`);
    for (const b of g.blocks) gen.set(b.id, produce(b, file.text));
    generated.set(k, gen);
    const prose = g.blocks.filter((b) => isProseKind(b.kind));
    const marked = g.blocks.filter((b) => !isProseKind(b.kind));
    let work = file.text;
    if (prose.length) work = applyProse(work, prose.map((b) => ({ block: b, value: gen.get(b.id)[0] })), g.target);
    let next = marked.length ? rewriteTarget(g.target, work, marked, gen) : work;
    if (g.sources) {
      const doc = reviewDocument(next, g, review);
      next = doc.text;
      documents.push(doc.report);
    }
    const afterBuf = Buffer.concat([file.bom ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0), Buffer.from(next, "utf8")]);
    if (afterBuf.length > JANITOR_LIMITS.maxFileBytes) fail(`${g.target}: resultado maior que o limite`);
    const changed = !afterBuf.equals(file.buf);
    for (const b of g.blocks) blockReport.push({ target: g.target, id: b.id, kind: b.kind });
    if (changed) plans.push({ target: g.target, before: file.buf, after: afterBuf });
  }

  let map, mapBytes;
  if (config.systemMap && systemMap) {
    const { target } = config.systemMap;
    const file = readTextFile(realRoot, target, target);
    map = systemMap.plan(realRoot, config.systemMap, file.text, systemMap.previous, apply);
    mapBytes = Buffer.from((file.bom ? "\uFEFF" : "") + map.text);
    if (mapBytes.length > JANITOR_LIMITS.maxFileBytes) fail("System Map exceeds file limit");
    if (!mapBytes.equals(file.buf)) plans.push({ target, before: file.buf, after: mapBytes });
  }
  if (diff) {
    if (diff.target !== config.diffReview?.target) fail("unapproved diff target");
    const file = readTextFile(realRoot, diff.target, diff.target);
    if (file.text !== diff.before) fail("diff target changed");
    if (diff.before !== diff.after) {
      const after = Buffer.from((file.bom ? "\uFEFF" : "") + diff.after);
      if (after.length > JANITOR_LIMITS.maxFileBytes) fail("diff target exceeds file limit");
      plans.push({ target: diff.target, before: file.buf, after });
    }
  }
  const result = {
    changed: plans.map((p) => p.target).sort(),
    checked: blocks.length + documents.length + Number(Boolean(map)) + Number(Boolean(diff)),
    ...(map ? { systemMap: map.report } : {}),
    ...(documents.length ? { documents } : {}),
    applied: false,
    blocks: blockReport,
  };
  if (!apply || (!plans.length && !map)) return result;

  // Phase 2: hand copies to the caller (backup) before touching anything.
  if (beforeWrite) {
    beforeWrite(plans.map((p) => ({ target: p.target, before: Buffer.from(p.before), after: Buffer.from(p.after) })));
  }

  // Phase 3: concurrent-change check, then atomic writes with rollback.
  const verify = (p) => {
    const segs = checkRelPath(p.target, `${p.target} alvo`);
    const { st } = walkSafe(realRoot, segs, `${p.target} alvo`, "file");
    if (st.nlink > 1) fail(`${p.target}: hardlink recusado`);
    const now = readFileSync(join(realRoot, ...segs));
    if (!now.equals(p.before)) fail(`${p.target}: alterado por outro processo durante a execucao, nada foi gravado`);
    return { abs: join(realRoot, ...segs), mode: st.mode };
  };
  const checked = plans.map((p) => ({ p, ...verify(p) }));
  // A single source may feed several languages. Do not commit a mixed snapshot.
  for (const b of blocks) {
    const expected = generated.get(b.target.toLowerCase()).get(b.id);
    if (JSON.stringify(produce(b)) !== JSON.stringify(expected)) {
      fail(`${b.source}: source changed during generation`);
    }
  }
  const written = [];
  try {
    map?.verify();
    diff?.verify();
    for (const c of checked) {
      for (const [path, original] of sourceFiles) {
        if (!readTextFile(realRoot, path, path).buf.equals(original.buf)) fail(path + ": source changed during generation");
      }
      guardWrite?.();
      verify(c.p); // re-check right before each rename
      atomicWrite(c.abs, c.p.after, c.mode);
      written.push(c);
    }
    if (map) {
      const { target } = config.systemMap;
      systemMap.guard();
      if (!readTextFile(realRoot, target, target).buf.equals(mapBytes)) fail("System Map changed before publication");
      map.publish();
    }
  } catch (err) {
    const stuck = [];
    for (const c of written.reverse()) {
      try {
        const current = readTextFile(realRoot, c.p.target, "rollback");
        if (!current.buf.equals(c.p.after)) fail("concurrent edit during rollback");
        atomicWrite(c.abs, c.p.before, c.mode);
      } catch {
        stuck.push(c.p.target);
      }
    }
    const base = err instanceof Error ? err.message : String(err);
    fail(
      stuck.length
        ? `falha ao gravar (${base}); rollback INCOMPLETO em: ${stuck.join(", ")}`
        : `falha ao gravar (${base}); rollback concluido`,
    );
  }
  result.applied = true;
  return result;
}
