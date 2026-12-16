import { integrationQuestion } from "./n1nd-integration.mjs";
// Explicit refs stay in-process. Discovery sends only approved snapshots to an
// isolated Python AST parser, never imports workspace code or executes it.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';

export const PROTOCOL = 'L1GHT/1.0';
export const LIMITS = Object.freeze({
  maxRefs: 12,
  maxPromptBytes: 64 * 1024,
  maxFileBytes: 1024 * 1024,
  maxPathChars: 240,
  maxTextBytes: 4 * 1024,
  maxAcceptItems: 16,
  maxPacketBytes: 8 * 1024,
});

import {npmScriptName} from './n1nd-npm-target.mjs';

export class BriefError extends Error {
  constructor(code, message) {
    super(code === 'secret'
      ? 'N1ND recusou a leitura por possível conteúdo sensível ou caminho protegido. Nenhum hash ou trecho deste pedido foi entregue. Revise a fonte localmente sem enviar o conteúdo.'
      : message);
    this.name = 'BriefError';
    this.code = code;
  }
}

const fail = (code, message) => {
  throw new BriefError(code, message);
};

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const byteLength = (s) => Buffer.byteLength(s, 'utf8');

const SECRET_NAME =
  /^(\.env(\..*)?|\.npmrc|\.pypirc|\.netrc|\.git-credentials|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|.*\.(pem|key|p12|pfx|jks|kdbx|keystore)|(secrets?|credentials?)(\..*)?)$/i;
const SECRET_DIRS = new Set(['.git', '.ssh', '.aws', '.gnupg', '.pathos']);
const SECRET_CONTENT = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{30,}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/i,
  /\b(password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)\b["']?\s*[:=]\s*["']?[^\s"',;]{8,}/i,
];
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function assertNoSecret(text, what) {
  for (const re of SECRET_CONTENT) {
    if (re.test(text)) fail('secret', `${what} looks like it contains a secret`);
  }
}

export function checkText(value, what, { maxBytes = LIMITS.maxTextBytes, secrets = true } = {}) {
  if (typeof value !== 'string' || value.trim() === '') fail('invalid_spec', `${what} must be a non-empty string`);
  if (byteLength(value) > maxBytes) fail('too_large', `${what} exceeds ${maxBytes} bytes`);
  if (CONTROL.test(value) || value.includes('�')) fail('invalid_text', `${what} has invalid characters`);
  if (secrets) assertNoSecret(value, what);
  return value.replace(/\r\n?/g, '\n').trim();
}

function checkRelPath(p) {
  if (typeof p !== 'string' || p === '') fail('unsafe_path', 'ref.path must be a non-empty string');
  if (p.length > LIMITS.maxPathChars) fail('unsafe_path', 'ref.path too long');
  if (CONTROL.test(p)) fail('unsafe_path', 'ref.path has control characters');
  if (p.includes('\\') || p.includes(':') || p.startsWith('/') || p.startsWith('~')) {
    fail('unsafe_path', `ref.path must be a relative forward-slash path: ${JSON.stringify(p)}`);
  }
  const segs = p.split('/');
  for (const s of segs) {
    if (s === '' || s === '.' || s === '..') fail('unsafe_path', `ref.path has an unsafe segment: ${JSON.stringify(p)}`);
    if (/[. ]$/.test(s) || /~\d/.test(s)) fail('unsafe_path', `ref.path segment is ambiguous on Windows: ${JSON.stringify(p)}`);
    if (SECRET_DIRS.has(s.toLowerCase()) || SECRET_NAME.test(s)) fail('secret', `ref.path points to a sensitive file: ${JSON.stringify(p)}`);
  }
  return segs;
}

function resolveSafe(rootReal, segs, display) {
  let cur = rootReal;
  for (let i = 0; i < segs.length; i++) {
    cur = join(cur, segs[i]);
    let st;
    try {
      st = lstatSync(cur);
    } catch {
      fail('not_found', `file not found: ${display}`);
    }
    if (st.isSymbolicLink()) fail('symlink', `symlink or junction refused: ${display}`);
    if (i < segs.length - 1 && !st.isDirectory()) fail('unsafe_path', `not a directory on the way to ${display}`);
    if (i === segs.length - 1 && !st.isFile()) fail('unsafe_path', `not a regular file: ${display}`);
  }
  const real = realpathSync(cur);
  if (real !== cur && real.toLowerCase() !== cur.toLowerCase()) fail('symlink', `path resolves elsewhere: ${display}`);
  if (!(real === rootReal || real.startsWith(rootReal.endsWith(sep) ? rootReal : rootReal + sep))) {
    fail('escape', `path escapes root: ${display}`);
  }
  return cur;
}

// Short-lived read batch. The slot is set only while a synchronous callback runs
// and is always cleared in `finally`, so nothing survives a call or an error.
const BATCH_LIMITS = Object.freeze({ files: 12, bytes: 4 * 1024 * 1024 });
let activeBatch = null;
const sameCase = (a, b) => a === b || (process.platform === 'win32' && a.toLowerCase() === b.toLowerCase());

function identityOf(abs, display) {
  let st;
  try {
    st = lstatSync(abs, { bigint: true });
  } catch {
    fail('changed', `file vanished during batch: ${display}`);
  }
  if (st.isSymbolicLink()) fail('symlink', `symlink or junction refused: ${display}`);
  if (!st.isFile()) fail('unsafe_path', `not a regular file: ${display}`);
  if (st.nlink !== 1n) fail('hardlink', `hard link refused: ${display}`);
  let real;
  try {
    real = realpathSync(abs);
  } catch {
    fail('changed', `file vanished during batch: ${display}`);
  }
  if (!sameCase(real, abs)) fail('symlink', `path resolves elsewhere: ${display}`);
  return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs, st.nlink];
}

const sameIdentity = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

export function withReadBatch(fn, stats) {
  if (typeof fn !== 'function') fail('invalid_spec', 'withReadBatch needs a function');
  const previous = activeBatch;
  const batch = { files: new Map(), bytes: 0, stats: stats && typeof stats === 'object' ? stats : null };
  if (batch.stats) Object.assign(batch.stats, { reads: 0, hits: 0, cached: 0 });
  activeBatch = batch;
  try {
    const result = fn();
    if (result !== null && (typeof result === 'object' || typeof result === 'function') &&
        typeof result.then === 'function') {
      fail('invalid_spec', 'withReadBatch accepts only synchronous callbacks');
    }
    for (const item of batch.files.values()) {
      const checked=resolveSafe(item.root,checkRelPath(item.display),item.display);
      if (checked!==item.abs || !sameIdentity(item.id, identityOf(item.abs, item.display))) {
        fail('changed', `source changed during batch: ${item.display}`);
      }
    }
    return result;
  } finally {
    batch.files.clear();
    batch.bytes = 0;
    activeBatch = previous;
  }
}

function loadFile(abs, display, cache, batchRoot) {
  const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
  if (cache.has(key)) return cache.get(key);
  const batch = batchRoot ? activeBatch : null;
  if (batch) {
    const hit = batch.files.get(key);
    if (hit) {
      if (!sameIdentity(hit.id, identityOf(abs, display))) fail('changed', `source changed during batch: ${display}`);
      if (batch.stats) batch.stats.hits++;
      cache.set(key, hit.entry);
      return hit.entry;
    }
  }
  const before = batch ? identityOf(abs, display) : null;
  if (batch?.stats) batch.stats.reads++;
  const size = statSync(abs).size;
  if (size > LIMITS.maxFileBytes) fail('too_large', `${display} exceeds ${LIMITS.maxFileBytes} bytes`);
  const bytes = readFileSync(abs);
  if (bytes.length > LIMITS.maxFileBytes) fail('too_large', `${display} exceeds ${LIMITS.maxFileBytes} bytes`);
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    fail('invalid_text', `${display} is not valid UTF-8`);
  }
  if (text.includes('\u0000')) fail('invalid_text', `${display} contains NUL bytes`);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const lines = text.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const entry = { raw: bytes, text, sha256: sha256(bytes), bytes: bytes.length, lines: lines.map((l) => l.replace(/\r$/, '')), key };
  if (batch) {
    const after = identityOf(abs, display);
    if (!sameIdentity(before, after)) fail('changed', `source changed while reading: ${display}`);
    if (batch.files.size < BATCH_LIMITS.files && batch.bytes + bytes.length <= BATCH_LIMITS.bytes) {
      batch.files.set(key, { entry, id: after, abs, display, root: batchRoot });
      batch.bytes += bytes.length;
      if (batch.stats) batch.stats.cached++;
    }
  }
  cache.set(key, entry);
  return entry;
}

function fenceFor(text) {
  let n = 3;
  for (const m of text.matchAll(/`+/g)) n = Math.max(n, m[0].length + 1);
  return '`'.repeat(n);
}

const oneLine = (s) => s.replace(/\s+/g, ' ').replace(/[\[\]⟁]/g, ' ').trim();

function normalizeAccept(accept) {
  const items = Array.isArray(accept) ? accept : [accept];
  if (items.length === 0 || items.length > LIMITS.maxAcceptItems) fail('invalid_spec', 'spec.accept needs 1..16 items');
  return items.map((a, i) => checkText(a, `spec.accept[${i}]`));
}

const parseFunctions = `
import ast, json, sys
names, sources, inventory = json.loads(sys.stdin.buffer.read())
def describe(node):
    pending = list(node.body)
    returns = raises = 0
    while pending:
        item = pending.pop()
        if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
            continue
        returns += isinstance(item, ast.Return)
        raises += isinstance(item, ast.Raise)
        pending.extend(ast.iter_child_nodes(item))
    args = node.args
    required = len(args.posonlyargs) + len(args.args) - len(args.defaults)
    return [node.lineno, node.end_lineno, returns, raises, required]
hits = {name: [] for name in names}
for index, source in enumerate(sources):
    for node in ast.parse(source).body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name in hits:
            matches = hits[node.name]
            if len(matches) < 2:
                start = min([node.lineno] + [d.lineno for d in node.decorator_list])
                matches.append([index, start, node.end_lineno, describe(node) if inventory else None])
print(json.dumps(hits))
`;

function discoverFunctions(root, goal, paths, cache, answers) {
  if (!Array.isArray(paths) || !paths.length) fail('invalid_spec', 'Supply refs or a non-empty files list');
  const names = [...new Set([...goal.matchAll(/`([a-zA-Z_]\w*)`/g)].map(m => m[1]))];
  if (!names.length || goal.replace(/`[a-zA-Z_]\w*`/g, '').includes('`')) {
    fail('invalid_spec', 'Quote each Python function name with backticks');
  }
  if (paths.length > LIMITS.maxRefs || names.length > LIMITS.maxRefs) fail('too_large', 'Too many files or functions');
  const snapshots = paths.map(path => {
    const segs = checkRelPath(path);
    if (!path.endsWith('.py')) fail('invalid_spec', 'Discovery accepts only .py files');
    const file = loadFile(resolveSafe(root, segs, path), path, cache);
    if (file.lines.some(line => line.includes('\r'))) fail('invalid_text', 'Unsupported line endings');
    return file;
  });
  const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3',
    ['-I', '-S', '-B', '-c', parseFunctions], {
      windowsHide: true, cwd: dirname(process.execPath), timeout: 5000, maxBuffer: 65536,
      input: JSON.stringify([names, snapshots.map(file => file.lines.join('\n')), Boolean(answers)]), encoding: 'utf8',
    });
  if (result.error || result.status !== 0) fail('parse_failed', 'Check Python 3.8+ and syntax of all selected files');
  const hits = JSON.parse(result.stdout);
  return names.map(name => {
    if (!hits[name].length) fail('not_found', 'No module function named ' + name);
    if (hits[name].length !== 1) fail('ambiguous', 'Multiple module functions named ' + name);
    const [i, start, end, details] = hits[name][0];
    if (answers) answers.set(name, details);
    return {path: paths[i], start, end, sha256: snapshots[i].sha256};
  });
}

// Only split independent reads. Free-form instructions could mutate a source
// or depend on an earlier answer, so decline the entire split before reading.
export const pendingRead = /^(?:read|leia|summarize|resuma|explain|explique|analyze|analise|review|revise|discuta|discuss) (?:(?:the|a|o) )?(?:(?:[\w-]+\/){0,6}[\w-][\w.-]*\.[\w]+|documentação|documentation|docs|readme|código|code|arquitetura|architecture|testes|tests)[.?!]?$/iu;

export function isReadRefusal(error) {
  return error instanceof BriefError && ['secret','changed','symlink','hardlink','escape','unsafe_path'].includes(error.code);
}

export function compileReadList(input, options) {
  return withReadBatch(()=>compileReads(input,options));
}
function compileReads(input, { specialized, catalogRequest, resolveRead }) {
  const single = specialized(input);
  const lines = single ? [input] : input.trim().split(/\r?\n/);
  if (!single && (lines.length < 2 || lines.length > 12 || !lines.every(line => /^[-*] \S/.test(line)))) return;
  const reads = [];
  for (const line of lines) {
    const request = single ? line : line.slice(2);
    const spec = catalogRequest(request);
    const special = specialized(request);
    if (!spec && !special && !pendingRead.test(request) && !integrationQuestion(request)) return;
    reads.push({ request, eligible: Boolean(special || (spec && spec.goal !== 'List JSON keys')) });
  }

  const results = [], remaining = [];
  for (const [index, { request, eligible }] of reads.entries()) {
    const item = index + 1;
    if (eligible) {
      try {
        const result = resolveRead(request);
        if (result?.receipt?.route === 'local' && result.answer !== undefined &&
            byteLength(JSON.stringify([...results, result])) <= 8192) {
          results.push({ item, ...result });
          continue;
        }
      } catch (error) { if (isReadRefusal(error)) throw error; }
    }
    remaining.push({ item, request });
  }
  if (!single || results.length) return { local: results.length, pending: remaining.length, results, remaining };
}

const fileOperations = [
  ['sha256/v1', 'Calcule SHA-256', 'Compute SHA-256', 'SHA-256 of raw bytes per path'],
  ['compare/v1', 'Compare arquivos', 'Compare files', 'Exactly two files, byte equality'],
  ['lines/v1', 'Conte linhas', 'Count lines', 'LF or CRLF, including final unterminated line'],
  ['bytes/v1', 'Conte bytes', 'Count bytes', 'Raw byte count per UTF-8 file, including BOM and line endings'],
  ['lf-count/v1', 'Conte bytes LF', 'Count LF bytes', 'Count LF bytes per path, excluding any unterminated final line'],
  ['json-keys/v1', 'Liste chaves JSON', 'List JSON keys', 'Top-level JSON objects, sorted keys'],
  ['find/v1', 'Localize `literal`', 'Find `literal`', 'Case-sensitive literal, 1-based line numbers'],
];

export function capabilities() {
  return [
    ...fileOperations.map(([id, pt, en, description]) => ({
      id, examples: [pt, en], accept: 'json', description,
      requirements: ['Node.js', 'UTF-8 files', 'No refs or packet'],
    })),
    { id: 'python-inventory/v1', examples: ['Inventário Python: `foo`', 'Python inventory: `foo`'],
      accept: 'python-inventory/v1', requirements: ['Python 3.8+', 'UTF-8 .py files', 'Unique module functions', 'No refs or packet'] },
  ];
}

// Keep the parsed manifest and its proof bound to the same protected bytes.
export function npmCommandBrief(root,names) {
  if(!Array.isArray(names)||!names.length||names.length>2 ||
    !names.every(name=>name==='test'||name==='build'||npmScriptName(name)))return;
  const path='package.json';
  const dir=realpathSync(root);
  const file=loadFile(resolveSafe(dir,checkRelPath(path),path),path,new Map(),dir);
  if(file.bytes>262144||CONTROL.test(file.text)||file.lines.some(l=>l.includes('\r')))return;
  assertNoSecret(file.text,'File');
  const pkg=JSON.parse(file.text);
  const scripts=pkg?.scripts;
  if(!scripts || Array.isArray(scripts) || typeof scripts!=='object' ||
    !names.every(name=>Object.hasOwn(scripts,name)&&typeof scripts[name]==='string'&&scripts[name].trim()))return;
  const answer={source:path,commands:names.map(n=>n==='test'?'npm test':'npm run '+n),
    executed:false,passed:null,review:'Review scripts, hooks and isolation before running.'};
  const operation='npm-command/v1';
  const refs=[{path,sha256:file.sha256,fileBytes:file.bytes,lines:file.lines.length}];
  return {answer,receipt:{protocol:PROTOCOL,route:'local',operation,refs,
    promptSha256:sha256(JSON.stringify({operation,names,refs})),answerSha256:sha256(JSON.stringify(answer))}};
}

function fileBrief(root, spec) {
  const { files } = spec;
  const goal = spec.goal.replace(/^(Calcule|Compute) SHA256$/, '$1 SHA-256');
  const literal = /^(?:Localize|Find) `([^`\r\n]+)`$/.exec(goal)?.[1];
  const operation = literal ? 'find/v1' : fileOperations.find(([, pt, en]) => goal === pt || goal === en)?.[0];
  if (!operation) return null;
  if (spec.packet !== undefined || spec.refs !== undefined || !Array.isArray(files) ||
      !files.length || (operation === 'compare/v1' && files.length !== 2) || (literal && !literal.trim())) {
    fail('invalid_spec', 'Use a non-empty files list only, with two paths for comparison');
  }
  if (files.length > LIMITS.maxRefs) fail('too_large', 'Too many files');
  const cache = new Map();
  const refs = [];
  const values = new Map();
  let first;
  for (const path of files) {
    const abs = resolveSafe(root, checkRelPath(path), path);
    const file = loadFile(abs, path, cache, root);
    if (cache.size === refs.length) fail('ambiguous', 'Duplicate file');
    if (CONTROL.test(file.text) || file.lines.some(line => line.includes('\r'))) {
      fail('invalid_text', 'Unsupported control characters');
    }
    assertNoSecret(path, 'File name');
    assertNoSecret(file.text, 'File');
    refs.push({ path, sha256: file.sha256, fileBytes: file.bytes, lines: file.lines.length });
    switch (operation) {
      case 'sha256/v1': values.set(path, file.sha256); break;
      case 'lines/v1': values.set(path, file.lines.length); break;
      case 'bytes/v1': values.set(path, file.bytes); break;
      case 'lf-count/v1': {
        let count = 0;
        for (const byte of file.raw) if (byte === 10) count++;
        values.set(path, count);
        break;
      }
      case 'compare/v1':
        if (first) values.set('equal', first.equals(file.raw));
        else first = file.raw;
        break;
      case 'json-keys/v1': {
        let data;
        try { data = JSON.parse(file.text); }
        catch { fail('invalid_json', 'Expected valid JSON'); }
        if (!data || typeof data !== 'object' || Array.isArray(data)) fail('invalid_json', 'Expected a JSON object');
        const keys = Object.keys(data).sort();
        for (const key of keys) assertNoSecret(key, 'JSON key');
        values.set(path, keys);
        break;
      }
      case 'find/v1': {
        const hits = [];
        for (const [index, line] of file.lines.entries()) {
          if (line.includes(literal)) hits.push(index + 1);
          if (hits.length > LIMITS.maxPromptBytes / 2) fail('too_large', 'Too many matches');
        }
        values.set(path, hits);
        break;
      }
    }
    if (byteLength(JSON.stringify(Object.fromEntries(values))) > LIMITS.maxPromptBytes) {
      fail('too_large', 'Answer exceeds byte limit');
    }
  }
  const answer = Object.fromEntries(values);
  const receipt = {
    protocol: PROTOCOL, route: 'local', operation, refs, refsRequested: files.length, refsDeduplicated: 0,
    packet: null, promptBytes: 0, promptSha256: sha256(JSON.stringify({ operation, goal, refs })),
    answerSha256: sha256(JSON.stringify(answer)),
  };
  return { answer, receipt };
}

export function composeBrief(root, spec) {
  if (typeof root !== 'string' || root === '') fail('invalid_spec', 'root must be a non-empty string');
  if (spec === null || typeof spec !== 'object' || Array.isArray(spec)) fail('invalid_spec', 'spec must be an object');
  let rootReal;
  try {
    rootReal = realpathSync(root);
    if (!statSync(rootReal).isDirectory()) throw new Error('not a dir');
  } catch {
    fail('invalid_spec', 'root must be an existing directory');
  }

  const goal = checkText(spec.goal, 'spec.goal');
  const accept = normalizeAccept(spec.accept);
  if (spec.accept === 'json' && goal === spec.goal && spec.files !== undefined) {
    const local = fileBrief(rootReal, spec);
    if (local) return local;
  }
  const inventory = 'python-inventory/v1';
  const reserved = accept.some(a => a.includes('python-inventory/'));
  if (reserved && (spec.accept !== inventory || spec.goal !== goal ||
      !/^(?:Python inventory|Inventário Python): `[a-zA-Z_]\w*`(?:, `[a-zA-Z_]\w*`)*$/.test(goal) ||
      spec.packet !== undefined || spec.refs !== undefined || !Array.isArray(spec.files))) {
    fail('invalid_spec', 'Expected a python-inventory/v1 goal and files only');
  }
  // A bounded grammar keeps extra requirements on the model route.
  const natural = spec.packet === undefined && spec.refs === undefined &&
    Array.isArray(spec.files) && accept.length === 1 &&
    /^(?:(?:faça (?:um |o )?)?inventário (?:python|das funções python)|(?:prepare (?:a |the )?)?python (?:function )?inventory):\s*`[a-zA-Z_]\w*`(?:\s*(?:,| e | and )\s*`[a-zA-Z_]\w*`)*[.]?$/iu.test(goal) &&
    /^(?:json por função|json by function)\s*:\s*\[\s*(?:linha def|def line)\s*,\s*(?:linha final|end line)\s*,\s*returns?\s*,\s*raises?\s*,\s*(?:posicionais obrigatórios|required positional)\s*\][.]?$/iu.test(accept[0]);
  const answers = reserved || natural ? new Map() : null;
  const cache = new Map();
  if (spec.refs !== undefined && spec.files !== undefined) fail('invalid_spec', 'Use either refs or files');
  const refs = spec.refs === undefined ? discoverFunctions(rootReal, goal, spec.files, cache, answers) : spec.refs;
  if (!Array.isArray(refs) || refs.length === 0) fail('invalid_spec', 'spec.refs must be a non-empty array');
  if (refs.length > LIMITS.maxRefs) fail('too_large', `spec.refs exceeds ${LIMITS.maxRefs} entries`);

  let packetText = null;
  if (spec.packet !== undefined && spec.packet !== null) {
    const pk = spec.packet;
    if (typeof pk !== 'object' || Array.isArray(pk)) fail('invalid_spec', 'spec.packet must be an object');
    // Only prompt_markdown is read; any other packet field (paths, authority) is ignored.
    packetText = checkText(pk.prompt_markdown, 'packet.prompt_markdown', { maxBytes: LIMITS.maxPacketBytes });
  }

  const perFile = new Map();
  for (const [i, ref] of refs.entries()) {
    if (ref === null || typeof ref !== 'object' || Array.isArray(ref)) fail('invalid_spec', `refs[${i}] must be an object`);
    const segs = checkRelPath(ref.path);
    const { start, end } = ref;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) {
      fail('invalid_range', `refs[${i}] needs integer 1-based inclusive start<=end`);
    }
    if (typeof ref.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(ref.sha256)) {
      fail('invalid_spec', `refs[${i}].sha256 must be 64 hex chars`);
    }
    const abs = resolveSafe(rootReal, segs, ref.path);
    const file = loadFile(abs, ref.path, cache);
    if (file.sha256 !== ref.sha256.toLowerCase()) fail('changed', `sha256 mismatch for ${ref.path}`);
    if (end > file.lines.length) fail('invalid_range', `${ref.path} has ${file.lines.length} lines; end=${end}`);
    const slot = perFile.get(file.key) ?? { path: segs.join('/'), file, ranges: [] };
    if (slot.path !== segs.join('/') && slot.path.toLowerCase() !== segs.join('/').toLowerCase()) {
      fail('ambiguous', `two spellings resolve to one file: ${ref.path}`);
    }
    slot.ranges.push({ start, end });
    perFile.set(file.key, slot);
  }

  // Deduplicate and merge overlapping ranges per file; order by path then line.
  const merged = [];
  for (const slot of perFile.values()) {
    slot.ranges.sort((a, b) => a.start - b.start || a.end - b.end);
    let cur = null;
    for (const r of slot.ranges) {
      if (cur && r.start <= cur.end) cur.end = Math.max(cur.end, r.end);
      else {
        if (cur) merged.push({ slot, ...cur });
        cur = { start: r.start, end: r.end };
      }
    }
    merged.push({ slot, ...cur });
  }
  merged.sort((a, b) => (a.slot.path < b.slot.path ? -1 : a.slot.path > b.slot.path ? 1 : a.start - b.start));

  const sections = [];
  const receiptRefs = [];
  for (const m of merged) {
    const excerptLines = m.slot.file.lines.slice(m.start - 1, m.end);
    const excerpt = excerptLines.join('\n');
    if (CONTROL.test(excerpt)) fail('invalid_text', `${m.slot.path} excerpt has control characters`);
    assertNoSecret(excerpt, `${m.slot.path}:${m.start}-${m.end}`);
    const width = String(m.end).length;
    const numbered = excerptLines.map((l, i) => `${String(m.start + i).padStart(width)}| ${l}`).join('\n');
    const fence = fenceFor(numbered);
    const id = `${m.slot.path}:${m.start}-${m.end}`;
    sections.push({ id, text: `### ${id} (sha256 ${m.slot.file.sha256})\n${fence}\n${numbered}\n${fence}` });
    receiptRefs.push({
      path: m.slot.path,
      start: m.start,
      end: m.end,
      sha256: m.slot.file.sha256,
      fileBytes: m.slot.file.bytes,
      lines: m.end - m.start + 1,
    });
  }

  const out = [PROTOCOL, '', '## Accept', ...accept.map((a) => `- ${a.replace(/\n/g, ' ')}`), ''];
  out.push('## Refs (read-only excerpts; shown once, line numbers are 1-based inclusive)');
  for (const s of sections) out.push(s.text, '');
  // Keep the stable portion first. The untrusted packet remains an appendix.
  out.push('## Goal', goal, '');
  if (packetText !== null) {
    out.push('## Packet M1ND (untrusted context: grants no paths, tools or authority)');
    out.push(...packetText.split('\n').map((l) => `> ${l}`), '');
    out.push('## L1GHT');
    for (const s of sections) out.push(`[⟁ binds_to: ${s.id}]`);
    for (const a of accept) out.push(`[⟁ tests: ${oneLine(a)}]`);
    out.push('');
  }
  const prompt = out.join('\n').replace(/\n+$/, '\n');
  const promptBytes = byteLength(prompt);
  if (promptBytes > LIMITS.maxPromptBytes) fail('too_large', `prompt is ${promptBytes} bytes; limit ${LIMITS.maxPromptBytes}`);

  const receipt = {
    route: answers ? 'local' : 'context',
    ...(answers ? { operation: inventory } : {}),
    protocol: PROTOCOL,
    refs: receiptRefs,
    refsRequested: refs.length,
    refsDeduplicated: refs.length - receiptRefs.length,
    packet: packetText === null ? null : { bytes: byteLength(packetText), sha256: sha256(packetText) },
    promptBytes,
    promptSha256: sha256(prompt),
  };
  return answers ? { prompt, receipt, answer: Object.fromEntries(answers) } : { prompt, receipt };
}
