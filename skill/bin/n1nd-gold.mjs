import {npmNamedTarget,npmScriptName} from './n1nd-npm-target.mjs';
import fs from 'node:fs';
import path from 'node:path';

const MAX = 262144;
const NAME = /(^|[:_.-])(test|lint|check|verify|validate)([:_.-]|$)/i;
const KINDS = ['test', 'lint', 'check', 'verify', 'validate'];

function readSafe(root, file) {
  try {
    const p = path.join(root, file);
    const st = fs.lstatSync(p);
    if (!st.isFile() || st.isSymbolicLink() || st.size > MAX) return null;
    return fs.readFileSync(p, 'utf8');
  } catch {
    return null;
  }
}

function kindsOf(name, body) {
  const out = new Set();
  const m = NAME.exec(name);
  if (m) out.add(KINDS.find((k) => k === m[2].toLowerCase()) || 'check');
  if (/\bsha256sum\b/.test(body)) out.add('sha256sum');
  if (/\bwc\s+-l\b/.test(body)) out.add('wc-l');
  return out;
}

function add(res, source, name, body) {
  if (res.length>=256 || !/^[a-zA-Z0-9:_.-]{1,64}$/.test(name)) return;
  const clean = name;
  for (const kind of kindsOf(clean, body)) res.push({ source, name: clean, kind });
}

// snap (optional, per call): records the single package.json read so callers reuse it.
function inspect(root, visit, snap) {
  const res = [];
  if (fs.lstatSync(root).isSymbolicLink()) return res;
  const pkg = readSafe(root, 'package.json');
  if (snap) snap.pkg = pkg;
  if (pkg) {
    try {
      const scripts = JSON.parse(pkg).scripts;
      if (snap) snap.scripts = scripts;
      if (scripts && typeof scripts === 'object') {
        for (const [n, v] of Object.entries(scripts)) {
          if (typeof v !== 'string' || res.length>=256) continue;
          add(res, 'package.json', n, v);
          if (n==='test' && /^(?:tap|mocha|jest|ava|vitest|node --test)$/.test(v))
            res.push({source:'package.json',name:n,kind:'npm-runner/v1'});
          visit?.(n,v,scripts);
        }
      }
    } catch {
      // invalid JSON: ignore
    }
  }
  for (const f of [...(process.platform === 'win32' ? ['Makefile'] : ['Makefile','makefile']), 'GNUmakefile']) {
    const mk = readSafe(root, f);
    if (!mk) continue;
    let cur = null;
    let body = '';
    const flush = () => { if (cur) add(res, f, cur, body); };
    for (const line of mk.split(/\r?\n/)) {
      const t = /^([A-Za-z0-9_.-]+)\s*:(?!=)/.exec(line);
      if (t) { flush(); cur = t[1]; body = ''; }
      else if (cur && /^[\t ]/.test(line)) body += line + '\n';
    }
    flush();
  }
  return res;
}
export function mine(root) { return inspect(root); }

// Translate a single exact, side-effect-free npm check. Never run a shell.
function validator(root,name,parse) {
  let spec;
  inspect(root,(n,v,scripts)=>{
    if(n!==name || Object.hasOwn(scripts,'pre'+n) || Object.hasOwn(scripts,'post'+n)) return;
    const m=/^sha256sum ([A-Za-z0-9_][A-Za-z0-9_./-]*)$/.exec(v);
    if(m && !m[1].endsWith('.')) spec=parse('Compute SHA-256 of '+m[1]);
  });
  return spec;
}
export function route(input) {
  const unknown = { choice: "unknown", warmUsd: null, freshUsd: null };
  try {
    if (input === null || typeof input !== "object") return unknown;
    const { warm, fresh, prices, local = false } = input;
    const num = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
    const okUsage = (u) =>
      u !== null && typeof u === "object" &&
      ["input", "cached", "output", "coord"].every((k) => num(u[k]));
    const okPrices = (p) =>
      p !== null && typeof p === "object" &&
      ["input", "cached", "output"].every((k) => num(p[k]));
    if (typeof local !== "boolean") return unknown;
    if (!okUsage(warm) || !okUsage(fresh)) return unknown;
    const pricesGiven = prices !== undefined && prices !== null;
    if (pricesGiven && !okPrices(prices)) return unknown;
    const cost = (u) => {
      const usd =
        ((u.input + u.coord) * prices.input +
          u.cached * prices.cached +
          u.output * prices.output) / 1e6;
      return Number.isFinite(usd) && usd >= 0 ? usd : null;
    };
    const warmUsd = pricesGiven ? cost(warm) : null;
    const freshUsd = pricesGiven ? cost(fresh) : null;
    if (pricesGiven && (warmUsd === null || freshUsd === null)) {
      return local ? { choice: "local", warmUsd: null, freshUsd: null } : unknown;
    }
    if (local) return { choice: "local", warmUsd, freshUsd };
    if (!pricesGiven) return unknown;
    return { choice: warmUsd <= freshUsd ? "warm" : "fresh", warmUsd, freshUsd };
  } catch {
    return unknown;
  }
}

import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { composeBrief, isReadRefusal, npmCommandBrief } from './n1nd-brief.mjs';
import { missionDataHome } from './mission.mjs';

// Store only operation IDs and project digests. Never persist commands, paths or answers.
function evidence(env, project, op, write) {
  if (env.PATHOS_N1ND_METRICS === '0' || !project) return 0;
  const home = missionDataHome(env);
  let db;
  try {
    const file = path.join(home,'n1nd-evidence.sqlite');
    if (!write && !fs.existsSync(file)) return 0;
    if (write) fs.mkdirSync(home,{recursive:true});
    db = new DatabaseSync(file,{timeout:250,readOnly:!write});
    if (write) {
      db.exec('CREATE TABLE IF NOT EXISTS seen(op TEXT, project TEXT, PRIMARY KEY(op,project))');
      db.prepare('INSERT OR IGNORE INTO seen VALUES (?,?)').run(op,project);
    }
    return db.prepare('SELECT count(*) n FROM seen WHERE op=? AND project<>?').get(op,project).n;
  } catch { return 0; } finally { db?.close(); }
}
// Parse both clauses before reading. Never drop unknown instructions or negations.
function pair(request, parse) {
  // Only neutral formatting and read-only constraints can accompany a complete pair.
  let text=request.trim();
  const guard= / (?:informe os valores e método|ambiente privado em loopback|só leitura local(?:, sem (?:executar scripts do projeto|apagar|matar processos|rede|jogos|janelas)(?:(?:, | ou )(?:executar scripts do projeto|apagar|matar processos|rede|jogos|janelas))*)?)\.$/iu;
  while (guard.test(text)) text=text.replace(guard,'');
  // One explicit file shared by two requests. Keep the grammar anchored.
  const polite=text.replace(/^(?:hey team|team|pessoal|equipe|time|galera), /iu,'')
    .replace(/^(?:can you|could someone|can we|anyone able to|what's|please|por favor,?|podem) /iu,'')
    .replace(/, (?:folks|por favor)(?=[?.]?$)/iu,'');
  const shared=/^(.+?) (?:for|of|de|do|da|em|in|tem) ([\w-]+(?:\.[\w-]+)+)[?.]?$/iu.exec(polite);
  if (shared) {
    const ops=shared[1].split(/ (?:e|and|plus|junto com) /iu).map(part=>{
      const noun=part.replace(/^(?:(?:me )?(?:dê|passe|calcule|mostre|informe|quero|preciso|conte|qual é|confira|gere|apure|verifique|contem|calculem|apurem|trazer|grab both|find|count|get|give me|show|compute|calculate|return|provide|report|check) )?(?:the |as |a |o |do |da |de )?/iu,'');
      if (/^(?:line count|number of lines|lines|(?:(?:número|quantidade|total|contagem) de )?linhas|quantas linhas(?: há)?)$/iu.test(noun))
        return 'Count lines in ';
      if (/^(?:bytes|byte count|size in bytes|tamanho em bytes)$/iu.test(noun)) return 'Count bytes in ';
      if (/^(?:hash )?sha-?256(?: hash)?$/iu.test(noun)) return 'Compute SHA-256 of ';
    });
    if (ops.length===2 && ops.every(Boolean) && ops[0]!==ops[1])
      return ops.map(op=>op+shared[2]);
  }
  function clause(raw) {
    const s=raw.trim().replace(/[?.]$/,'');
    if (/^(?:qual executor está declarado no script test|identifique o executor de testes npm|identify npm test runner)$/i.test(s))
      return 'Identify npm test runner';
    const canonical=s.replace(/^quantas linhas há em /i,'Conte linhas em ')
      .replace(/^dê também o sha-256 de /i,'Calcule SHA-256 de ')
      .replace(/^(\S+) e (\S+) são idênticos byte a byte$/i,'Compare byte a byte $1 e $2');
    const spec=parse(canonical);
    if (['Count lines','Count bytes','Compute SHA-256','Compare files'].includes(spec?.goal)) return canonical;
  }
  for (const m of text.matchAll(/(?:[?;.] | e | and )/gi)) {
    const a=clause(text.slice(0,m.index)), b=clause(text.slice(m.index+m[0].length));
    if (a && b) return [a,b];
  }
}

function compound(root,env,project,request,parse,parts) {
  const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
  try {
    const specs=parts.map(parse);
    const fields=new Map([['Compute SHA-256',['sha256','sha256/v1']],['Count lines',['lines','lines/v1']],['Count bytes',['fileBytes','bytes/v1']]]);
    let results;
    if (specs.every(s=>fields.has(s?.goal) && s.files.length===1 && s.files[0]===specs[0].files[0])) {
      // One validated receipt contains all three metadata values over the same bytes.
      const first=Math.max(0,specs.findIndex(s=>s.goal==='Compute SHA-256'));
      const source=single(root,env,project,parts[first],parse);
      const ref=source?.receipt.refs[0];
      if(!ref || ref.path!==specs[0].files[0])return;
      results=specs.map(({goal},i)=>{
        if(i===first)return source;
        const [field,operation]=fields.get(goal),refs=[ref];
        if(!Number.isSafeInteger(ref[field]) && field!=='sha256')throw Error('Invalid metadata');
        return {answer:{[ref.path]:ref[field]},receipt:{route:'local',protocol:source.receipt.protocol,
          operation,refs,promptSha256:digest({operation,goal,refs})}};
      });
    } else results=parts.map(p=>single(root,env,project,p,parse));
    if (results.some(r=>r?.receipt.route!=='local')) return;
    const refs=new Map();
    let total=0;
    const operations=results.map(({answer,receipt})=>{
      const files=receipt.refs.map(ref=>{
        const old=refs.get(ref.path);
        if (old && old.sha256!==ref.sha256) throw Error('Changed input');
        refs.set(ref.path,ref);
        total++;
        return ref.path;
      });
      return {operation:receipt.operation,files,answer};
    });
    const answer={operations};
    if (JSON.stringify(answer).length>1200) return;
    return {answer,receipt:{protocol:results[0].receipt.protocol,route:'local',operation:'compound/v1',
      refs:[...refs.values()],refsRequested:total,refsDeduplicated:total-refs.size,packet:null,promptBytes:0,
      promptSha256:digest([request,...results.map(r=>r.receipt.promptSha256)]),answerSha256:digest(answer)}};
  } catch (error) { if (isReadRefusal(error)) throw error; return; }
}

export function solve(root,env,project,request,parse) {
  if (env.PATHOS_N1ND_AUTO === '0' || typeof request !== 'string' || request.length>600 || /[\r\n]/.test(request)) return;
  const names=npmCommandRequest(request);
  if(names){
    try{return npmCommandBrief(root,names);}
    catch(error){if(isReadRefusal(error))throw error;return;}
  }
  const parts=pair(request,parse);
  if (parts) return compound(root,env,project,request,parse,parts);
  return single(root,env,project,request,parse);
}
const runnerRequest = /^(?:identify npm test runner|identifique o executor de testes npm|qual o executor de testes npm\?)$/i;
export function extraBriefRead(request, parse) {
  return typeof request === 'string' && request.length <= 600 && !/[\r\n]/.test(request) &&
    Boolean(runnerRequest.test(request) || pair(request, parse));
}
function single(root,env,project,request,parse) {
  // Report a declared runner, never claim that tests ran or passed.
  if (runnerRequest.test(request)) {
    const spec=parse('Compute SHA-256 of package.json');
    const result=composeBrief(root,spec);
    const bytes=readSafe(root,'package.json');
    if (!bytes || createHash('sha256').update(bytes).digest('hex')!==result.answer['package.json']) return;
    let test;
    try { test=JSON.parse(bytes)?.scripts?.test; } catch { return; }
    if (typeof test!=='string' || !/^(?:tap|mocha|jest|ava|vitest|node --test)$/.test(test)) return;
    const key='runner/v1:'+test;
    const count=evidence(env,project,key,false);
    if (request.toLowerCase().startsWith('qual ') && count<2) return;
    evidence(env,project,key,true);
    const answer={declaredRunner:test,executed:false};
    return {answer,receipt:{...result.receipt,operation:'npm-runner/v1',transferred:count>=2,
      promptSha256:createHash('sha256').update('npm-runner/v1:'+result.receipt.promptSha256).digest('hex'),
      answerSha256:createHash('sha256').update(JSON.stringify(answer)).digest('hex')}};
  }
  const alias=/^(?:check npm|verifique npm) ([A-Za-z0-9:_.-]{1,64})$/.exec(request);
  const spec=alias ? validator(root,alias[1],parse) : parse(request);
  if (!spec) return;
  const key=name=>createHash('sha256').update(JSON.stringify([name,spec.goal,spec.files])).digest('hex');
  if (alias && evidence(env,project,key(alias[1]),false)<2) return;
  const result=composeBrief(root,spec);
  if (result.receipt.route!=='local' || !result.answer) throw Error('Expected local answer');
  if (alias) result.receipt.transferred=true;
  else if (result.receipt.operation==='sha256/v1' && spec.files.length===1) {
    inspect(root,(name,v,scripts)=>{
      if (/^[A-Za-z0-9:_.-]{1,64}$/.test(name) && v==='sha256sum '+spec.files[0] &&
          !Object.hasOwn(scripts,'pre'+name) && !Object.hasOwn(scripts,'post'+name))
        evidence(env,project,key(name),true);
    });
  }
  return result;
}

// Standard-library roots from Python 3.10 (used by syntaxProof on Windows),
// with additions from later releases. A real sibling still takes precedence.
const PYTHON_STDLIB = new Set(`
  __future__ _abc _aix_support _ast _asyncio _bisect _blake2 _bootsubprocess _bz2
  _codecs _codecs_cn _codecs_hk _codecs_iso2022 _codecs_jp _codecs_kr _codecs_tw
  _collections _collections_abc _compat_pickle _compression _contextvars _crypt _csv
  _ctypes _curses _curses_panel _datetime _dbm _decimal _elementtree _frozen_importlib
  _frozen_importlib_external _functools _gdbm _hashlib _heapq _imp _io _json _locale
  _lsprof _lzma _markupbase _md5 _msi _multibytecodec _multiprocessing _opcode _operator
  _osx_support _overlapped _pickle _posixshmem _posixsubprocess _py_abc _pydecimal
  _pyio _queue _random _scproxy _sha1 _sha256 _sha3 _sha512 _signal _sitebuiltins
  _socket _sqlite3 _sre _ssl _stat _statistics _string _strptime _struct _symtable
  _thread _threading_local _tkinter _tracemalloc _uuid _warnings _weakref _weakrefset
  _winapi _zoneinfo abc aifc antigravity argparse array ast asynchat asyncio asyncore
  atexit audioop base64 bdb binascii binhex bisect builtins bz2 cProfile calendar
  cgi cgitb chunk cmath cmd code codecs codeop collections colorsys compileall
  concurrent configparser contextlib contextvars copy copyreg crypt csv ctypes curses
  dataclasses datetime dbm decimal difflib dis distutils doctest email encodings
  ensurepip enum errno faulthandler fcntl filecmp fileinput fnmatch fractions ftplib
  functools gc genericpath getopt getpass gettext glob graphlib grp gzip hashlib
  heapq hmac html http idlelib imaplib imghdr imp importlib inspect io ipaddress
  itertools json keyword lib2to3 linecache locale logging lzma mailbox mailcap marshal
  math mimetypes mmap modulefinder msilib msvcrt multiprocessing netrc nis nntplib
  nt ntpath nturl2path numbers opcode operator optparse os ossaudiodev pathlib pdb
  pickle pickletools pipes pkgutil platform plistlib poplib posix posixpath pprint
  profile pstats pty pwd py_compile pyclbr pydoc pydoc_data pyexpat queue quopri random
  re readline reprlib resource rlcompleter runpy sched secrets select selectors shelve
  shlex shutil signal site smtpd smtplib sndhdr socket socketserver spwd sqlite3
  sre_compile sre_constants sre_parse ssl stat statistics string stringprep struct
  subprocess sunau symtable sys sysconfig syslog tabnanny tarfile telnetlib tempfile
  termios textwrap this threading time timeit tkinter token tokenize trace traceback
  tracemalloc tty turtle turtledemo types typing unicodedata unittest urllib uu uuid
  venv warnings wave weakref webbrowser winreg winsound wsgiref xdrlib xml xmlrpc
  zipapp zipfile zipimport zlib zoneinfo
  _android_support _apple_support _colorize _interpchannels _interpqueues _interpreters
  _ios_support _opcode_metadata _pydatetime _pyrepl _pystat _sha2 _suggestions
  _sysconfig _testcapi _testinternalcapi _tokenize _types _typing _xxsubinterpreters
  _zstd annotationlib compression tomllib
`.trim().split(/\s+/));

function pythonSource(bytes) {
  return bytes.toString('utf8').replace(/"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\[^\r\n]|[^"\\\r\n])*"|'(?:\\[^\r\n]|[^'\\\r\n])*'|#[^\r\n]*/g, token =>
    token.startsWith('#') || token.startsWith('"""') || token.startsWith("'''") ? token.replace(/[^\r\n]/g,' ') : token);
}

// Match simple path loads and sibling path assignments without running Python.
const PYTHON_FILE = String.raw`(?:"[A-Za-z_][\w.-]{0,90}\.py"|'[A-Za-z_][\w.-]{0,90}\.py')`;
const PYTHON_SIBLING_PATH = String.raw`Path\s*\(\s*__file__\s*\)\s*\.\s*with_name\s*\(\s*${PYTHON_FILE}\s*\)`;
const PYTHON_PATH_ARG = String.raw`(?:${PYTHON_SIBLING_PATH}|${PYTHON_FILE}|[A-Za-z_]\w{0,63})`;
const PYTHON_PATH_ASSIGN = new RegExp(String.raw`^[\t ]*([A-Za-z_]\w{0,63})[\t ]*=[\t ]*(${PYTHON_SIBLING_PATH}|${PYTHON_FILE})[\t ]*$`,'gm');
const PYTHON_LOCAL_FILE = new RegExp(PYTHON_FILE);
const PYTHON_CALL_PREFIX = String.raw`^[\t ]*(?:[A-Za-z_]\w{0,63}[\t ]*=[\t ]*|return[\t ]+)?`;
const PYTHON_LOADERS = [
  String.raw`(?:importlib\.util\.)?spec_from_file_location\s*\(\s*(?:name\s*=\s*)?(?:"[^"\r\n]{0,128}"|'[^'\r\n]{0,128}')\s*,\s*(?:location\s*=\s*)?`,
  String.raw`(?:runpy\.)?run_path\s*\(\s*(?:path_name\s*=\s*)?`,
].map(loader=>new RegExp(PYTHON_CALL_PREFIX+loader+
  String.raw`(?:str\s*\(\s*(${PYTHON_PATH_ARG})\s*\)|(${PYTHON_PATH_ARG}))\s*(?=[,)])`,'gm'));
const pythonFilename = expr => PYTHON_LOCAL_FILE.exec(expr)?.[0].slice(1,-1);

function pythonFileLoads(source) {
  const paths=new Map();
  for(const [,variable,expr] of source.matchAll(PYTHON_PATH_ASSIGN)){
    if(!paths.has(variable))paths.set(variable,new Set());
    paths.get(variable).add(pythonFilename(expr));
  }
  const files=new Set();
  for(const loader of PYTHON_LOADERS){
    for(const [,wrapped,bare] of source.matchAll(loader)){
      const expr=wrapped??bare;
      const filename=pythonFilename(expr);
      if(filename)files.add(filename);
      else for(const file of paths.get(expr)??[])files.add(file);
    }
  }
  return files;
}

// Inventory only. A digest proves file identity, never that the program is safe or passed.
export function preflight(root, diagnostic) {
  return inventory(root,diagnostic,{});
}

function inventory(root,diagnostic,snap) {
  if(fs.lstatSync(root).isSymbolicLink())throw Error('Expected a regular workspace');
  const recipes=[];
  const hash=data=>createHash('sha256').update(data).digest('hex');
  const skipped=[];
  let examined=0;
  const dirs=['','server','client','tests','scripts','tools'];
  for(const dir of dirs){
    const folder=path.join(root,dir);
    let handle;
    try {
      const st=fs.lstatSync(folder);
      if(!st.isDirectory() || st.isSymbolicLink()) { skipped.push(dir||'.'); continue; }
      handle=fs.opendirSync(folder);
      let entry;
      while((entry=handle.readSync())){
        if(++examined>2048 || recipes.length>=48){skipped.push('limit');break;}
        const name=entry.name;
        if(!entry.isFile() || !/^(?:test_[\w.-]+|[\w.-]+_test|(?:git_)?build(?:_[\w.-]+)?)\.py$/.test(name))continue;
        if(name.length>96)continue;
        const file=path.join(folder,name);
        const stat=fs.lstatSync(file);
        if(!stat.isFile()||stat.isSymbolicLink()||stat.size>MAX){skipped.push(dir||'.');continue;}
        const bytes=fs.readFileSync(file);
        if(diagnostic){
          const lines=bytes.toString('utf8').split(/\r?\n/);
          for(let i=0;i<lines.length;i++){
            if(diagnostic.symptom){
              const method=/^\s*(?:async\s+)?def\s+test_(\w+)\s*\(/.exec(lines[i]);
              if(method&&diagnostic.symptom(method[1].toLowerCase().replaceAll('_',' '))){
                diagnostic.lines.set(dir?dir+'/'+name:name,i+1);
                break;
              }
              continue;
            }
            const assertion=/^\s*(?:with\s+)?self\.assertRaisesRegex\(\s*[\w.]+\s*,\s*r?(['"])\^?([a-zA-Z]\w{2,79})\$?\1\s*\)/.exec(lines[i]);
            if(assertion && assertion[2]===diagnostic.code){
              diagnostic.lines.set(dir?dir+'/'+name:name,i+1);
              break;
            }
          }
        }
        const siblings=[],dependencies={},unresolved=new Set();
        // Static candidates only. Never import a project module or assume Python's search path.
        const candidates=new Set(),children=new Map(),relative=new Set();
        const source=pythonSource(bytes),loadedFiles=pythonFileLoads(source);
        let childCount=0;
        let incomplete=false;
        for(const line of source.split(/\r?\n/)){
          const m=/^\s*(?:from\s+([.\w]+)\s+)?import\s+([^#;]+)/.exec(line);
          if(!m)continue;
          const mod=m[1]?.replace(/^\./,'');
          if(m[1]?.startsWith('..') || /[()\\;]/.test(m[2]) || line.includes(';'))incomplete=true;
          for(const part of mod?[mod]:m[2].split(',')){
            const id=/^\s*([A-Za-z_]\w{0,63})(?=\s|\.|$)/.exec(part)?.[1];
            if(!id || candidates.size>=64){incomplete=true;continue;}
            candidates.add(id);
            if(m[1]?.startsWith('.'))relative.add(id);
            const parts=part.trim().split(/\s+/)[0].split('.');
            if(parts.length>2)incomplete=true;
            const names=parts.length>1?[parts[1]]:mod?m[2].split(',').map(v=>v.trim().split(/\s+/)[0]):[];
            for(const name of names){
              if(!/^[A-Za-z_]\w{0,63}$/.test(name)||childCount>=64){incomplete=true;break;}
              if(!children.has(id))children.set(id,new Set());
              children.get(id).add(name);
              childCount++;
            }
          }
        }
        const direct=new Set(candidates);
        for(const id of candidates){
          // Check both candidates without importing or following package links.
          const pkg=fs.lstatSync(path.join(folder,id),{throwIfNoEntry:false});
          if(pkg?.isSymbolicLink())incomplete=true;
          const files=[id+'.py'];
          if(pkg?.isDirectory() && !pkg.isSymbolicLink()){
            files.push(id+'/__init__.py');
            for(const child of children.get(id)??[])files.push(id+'/'+child+'.py');
          }
          let found=false;
          for(const sibling of files){
            const dep=path.join(folder,sibling);
            const st=fs.lstatSync(dep,{throwIfNoEntry:false});
            if(!st)continue;
            found=true;
            if(siblings.includes(sibling))continue;
            if(!st.isFile()||st.isSymbolicLink()||st.size>MAX){incomplete=true;continue;}
            if(siblings.length>=8){incomplete=true;break;}
            siblings.push(sibling);
            const sourceBytes=fs.readFileSync(dep);
            dependencies[sibling]=hash(sourceBytes);
            // One additional hop for flat sibling modules. Bound work and stop cycles.
            if(direct.has(id) && sibling===id+'.py'){
              for(const line of pythonSource(sourceBytes).split(/\r?\n/)){
                const nested=/^\s*(?:from\s+([.\w]+)\s+)?import\s+([^#;]+)/.exec(line);
                if(!nested)continue;
                const from=nested[1]?.replace(/^\./,'');
                for(const entry of from?[from]:nested[2].split(',')){
                  const next=/^\s*([A-Za-z_]\w{0,63})(?=\s|\.|$)/.exec(entry)?.[1];
                  if(!next || candidates.size>=64){incomplete=true;break;}
                  if(next+'.py'!==name){
                    candidates.add(next);
                    if(nested[1]?.startsWith('.'))relative.add(next);
                  }
                }
              }
            }
          }
          if(!found && (!pkg?.isDirectory() || relative.has(id)) &&
              (relative.has(id) || !PYTHON_STDLIB.has(id)))unresolved.add(relative.has(id)?'.'+id:id);
        }
        // Path loads name a file, including names that cannot be imported as identifiers.
        for(const sibling of loadedFiles){
          if(siblings.includes(sibling))continue;
          if(siblings.length>=8 || unresolved.size>=64){incomplete=true;break;}
          const dep=path.join(folder,sibling);
          const st=fs.lstatSync(dep,{throwIfNoEntry:false});
          if(!st){unresolved.add(sibling);continue;}
          if(!st.isFile()||st.isSymbolicLink()||st.size>MAX){incomplete=true;continue;}
          siblings.push(sibling);
          dependencies[sibling]=hash(fs.readFileSync(dep));
        }
        if(incomplete)skipped.push('python-imports');
        recipes.push({source:dir?dir+'/'+name:name,kind:name.startsWith('test_')||name.endsWith('_test.py')?'python-test':'python-build',
          sha256:hash(bytes),siblingImports:siblings,dependencies,
          ...(unresolved.size?{unresolvedImports:[...unresolved]}:{})});
      }
    } catch(e){if(e.code!=='ENOENT')skipped.push(dir||'.');}
    finally{handle?.closeSync();}
    if(skipped.includes('limit'))break;
  }
  const npmBuilds=[];
  const checks=inspect(root,(name,body)=>{
    if(name.startsWith('build:') && npmScriptName(name) && body.trim())
      npmBuilds.push({source:'package.json',name,kind:'npm-build',eligible:false,reason:'Named build script. Inventory only.'});
    if(name==='build' && body.trim())
      npmBuilds.push({source:'package.json',name,kind:'npm-build',eligible:false,
        reason:body.includes('&&')
          ? 'scripts.build contains &&. Composed npm scripts are excluded from executable recipes.'
          : 'scripts.build is inventory only.'});
  },snap).filter(r=>r.source!=='package.json'||r.name!=='build');
  const knownRunner=checks.some(r=>r.kind==='npm-runner/v1');
  for(const item of checks){
    if(item.source==='package.json' && item.name==='test' && !knownRunner)item.eligible=false;
  }
  for(const item of [...checks,...npmBuilds]){
    if(recipes.length>=48){skipped.push('limit');break;}
    const data=item.source==='package.json'?snap.pkg:readSafe(root,item.source);
    if(data!==null)recipes.push({...item,sha256:hash(data)});
  }
  recipes.sort((a,b)=>a.source.localeCompare(b.source));
  const answer={recipes,skipped,executed:false,passed:null,
    isolationRisk:skipped.includes("python-imports")||recipes.some(r=>r.siblingImports?.length>0||r.unresolvedImports?.length>0)};
  return {answer,receipt:{operation:'preflight/v1',route:'local',answerSha256:hash(JSON.stringify(answer))}};
}

// Match affirmative process symptoms to evidence in an individual test.
function processSymptom(request){
  if(typeof request!=='string'||request.length>180)return;
  const text=request.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
  if(!/^[a-z0-9 ,.-]+[!?]?$/.test(text)||
    /\b(nao|nenhum|sem|nunca|no|not|never|without|zero|ignore|exceto|except|arquivo|file|socket|janela|window|browser|navegador)\b/.test(text))return;
  if(/\b(em andamento|em curso|ainda compilando|ainda esta compilando|still compiling|in progress|ongoing|still building)\b/.test(text))return;
  if(!/\b(compilador|compilacao|compiler|build|job|executor|subprocesso|subprocess|processo filho|child process)\b/.test(text))return;
  if(/\b(estourou o prazo|excedeu o tempo|passou do limite de tempo|timed out|exceeded the time limit)\b/.test(text))
    return words=>/\btimeout\b/.test(words)&&/\b(job|process|tree|subprocess|executor)\b/.test(words);
  if(/\b(processo|subprocesso|filho|auxiliar|child|process|helper|subprocess)\b/.test(text)&&
    /\b(ficou|continua|continuou|permaneceu|deixou|sobrou|ainda|still|remained|left|kept)\b.{0,42}\b(aberto|ativo|rodando|vivo|running|alive|active|open)\b|\b(sobreviveu|survived)\b/.test(text))
    return words=>/\b(child|children|process|subprocess|helper)\b/.test(words)&&/\b(surviving|survives|survived|lingering|remaining|orphaned)\b/.test(words);
}

// Only answer discovery questions about the two root package scripts.
function npmDiscovery(request) {
  if(typeof request!=='string'||request.length>180||/[\r\n]/.test(request))return;
  const text=request.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
    .trim().replace(/[.?]$/,'').replace(/ +/g,' ');
  const goal=text
    .replace(/^(?:quais sao |qual e |qual |que |quais |mostre |liste |encontre |me mostre |me diga |cade |com que |what is |what are |which |what |show me |show |list |find )(?:the |o |a |os |as )?(?:npm )?(?:comandos?|scripts?|entradas?|atalhos?|commands?)(?: do npm| npm)?(?: temos aqui)?(?: para| pra| de| do| dos| for| to| que)? /,'')
    .replace(/^(?:como (?:eu )?|how (?:do i |can i |to )?)(?=rodar |rodo |executar |executo |compilar|testar|run |build|test)/,'')
    .replace(/^qual linha eu colo no terminal (?:pra|para) /,'');
  if(goal===text){
    const reversed=/^(?:what is|what are|show|list|find) (?:the )?(?:npm )?(test|build|test and build) (?:commands?|scripts?)$/.exec(text);
    if(!reversed)return;
    return reversed[1].split(' and ');
  }
  const items=goal.replace(/ (?:no package\.json|in package\.json|com npm|with npm|desse projeto|deste projeto|esse projeto|este projeto|aqui|daqui|this project|locally)$/,'')
    .split(/ (?:e|and) /);
  if(items.length>2)return;
  const names=items.map(item=>{
    const target=item.replace(/^(?:(?:rodar|rodo|roda|executar|executo|executa|run|fazer|faco|gerar) )?(?:os |a |o |the )?(?:npm )?/,'');
    if(/^(?:testes?|tests?|testar|suite|test suite)$/.test(target))return 'test';
    if(/^(?:build|compilacao|compilar)$/.test(target))return 'build';
  });
  if(names.every(Boolean)&&new Set(names).size===names.length)return names;
}

// Natural PT questions about the root test/build scripts. Closed grammar: any
// qualifier (CI, Make, flags, subpackage, test kind, negation, action) fails to match.
// The only negation allowed is an explicit "consult only" tail.
const NPM_SLOT='(?:testes?|suite(?: de testes?)?|builds?|compilacao|compilacoes|compilar)';
const NPM_SLOTS='('+NPM_SLOT+'(?: e '+NPM_SLOT+')?)';
const NPM_SCOPE='(?: (?:daqui|aqui|da raiz|deste projeto|desse projeto|do projeto))?';
const NPM_TAIL='(?:,? (?:sem (?:executar|rodar)(?: nada)?|nao (?:execute|rode)(?: nada)?|so consultando|apenas consultando))?';
const NPM_NATURAL=[
  new RegExp('^(?:o que|que comando|qual comando) (?:eu )?(?:digito|escrevo|coloco|uso) (?:pra|para) (?:rodar|executar) (?:a |o |os |as )?'+NPM_SLOTS+NPM_SCOPE+NPM_TAIL+'$'),
  new RegExp('^(?:(?:(?:so|apenas) )?(?:me )?(?:de|mostre|liste|passe) |a )?(?:lista d[eao]s? |os )?comandos? d[eo] '+NPM_SLOTS+NPM_SCOPE+NPM_TAIL+'$'),
  new RegExp('^(?:(?:so|apenas) )?(?:me )?(?:diga|fale|informe|mostre) (?:qual e )?o comando (?:padrao )?d[eo] '+NPM_SLOTS+'(?: padrao)? (?:deste|desse|do) projeto'+NPM_TAIL+'$'),
];
function npmNatural(request) {
  if(typeof request!=='string'||request.length>180||/[\r\n]/.test(request))return;
  const text=request.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
    .trim().replace(/[.?!]+$/,'').replace(/ *, */g,', ').replace(/ +/g,' ');
  const question=text.replace(/^(?:sem (?:executar|rodar) nada, |nao quero (?:executar|rodar)(?: agora)?[,.] |acabei de clonar o (?:repo|repositorio)\. )/,'');
  for(const re of NPM_NATURAL){
    const m=re.exec(question);
    if(!m)continue;
    const names=m[1].split(' e ').map(s=>/^(?:testes?|suite)/.test(s)?'test':'build');
    if(new Set(names).size===names.length)return names;
  }
}

export function inventoryTarget(request) {
  const match=/^(?:verificar|verifique|conferir|confira|validar|valide|checar|cheque|check|validate|verify) (?:os |a |o |the )?(testes|tests|build)(?: (?:locais|local|offline))?[.!]?$/i.exec(request);
  if(match)return match[1].toLowerCase()==='build'?'build':'test';
}

export function npmCommandRequest(request) {
  const named=npmNamedTarget(request);
  return named?[named]:npmDiscovery(request)||npmNatural(request);
}

export function hybrid(root,request,env,client,batch) {
  const named=npmNamedTarget(request);
  const plain=named?[named]:npmDiscovery(request);
  const natural=plain?undefined:npmNatural(request);
  const discovery=plain||natural;
  const symptom=processSymptom(request);
  const error=typeof request==='string' && request.length<=180 &&
    /^(?:erro|error|falha|failure|bloqueado|blocked)[: ]+[\x60'"]?([a-z]\w{2,79})[\x60'"]?(?: (?:na|no|ao|em|during|in|on) [\p{L}\w -]+)?[.!?]?$/iu.exec(request);
  const search=typeof request==='string' && request.length<=180 &&
    /^(?:encontrar|encontre|localizar|localize|buscar|achar|find|locate) (?:o |os |the )?(?:testes?(?: de regress[aã]o)?|(?:regression )?tests?) (?:do |de |da |para |for )?([a-z0-9_-]+(?: [a-z0-9_-]+){0,5})[.?!]?$/i.exec(request);
  const syntax=typeof request==='string' && /^(?:verificar|verifique|validar|valide|conferir|confira|check|verify|validate) (?:a |the )?(?:sintaxe python|python syntax)(?: (?:dos testes descobertos|of discovered scripts))?[.!]?$/i.test(request);
  if(typeof request!=='string'||request.length>180||/[\r\n]/.test(request)||
    !discovery && !syntax && !search && !error && !symptom &&
    !/^(?:validar?|valide|verifique|verificar|confira|conferir|checar|cheque|validate|verify|check) (?:a |o |os |as |the )?(?:integração|integracao|integration|testes|tests|build|fixture|executor|replay|preflight|pacote|offline|módulo|modulo|CLI)(?: [\p{L}\d_.→+-]+){0,10}[.?!]?$/iu.test(request)||
    !natural&&/\b(?:sem|never|not|ignore|except|delete|apague|exceto|evite|proibido)\b|não|nao |do not /iu.test(request))return;
  try{
    const diagnostic=error||symptom?{code:error?.[1],symptom,lines:new Map()}:undefined;
    const target=inventoryTarget(request);
    const snap=batch && target ? batch : {};
    const result=snap.inventory ??= inventory(root,diagnostic,snap);
    if(!result.answer.recipes.length)return;
    const available=name=>typeof snap.scripts?.[name]==='string' && snap.scripts[name].trim() &&
      result.answer.recipes.some(r=>r.source==='package.json'&&r.name===name);
    if(discovery){
      if(!discovery.every(available))return;
      const commands=discovery.map(name=>name==='test'?'npm test':'npm run '+name);
      return {choice:'hybrid',partial:true,syntaxEligible:false,...result,commands,
        remaining:'package.json: '+commands.join(', ')+'. Inventory only. Review scripts and isolation. No build or test ran.'};
    }
    if(search||diagnostic){
      const terms=(search?.[1]??'diagnostic').toLowerCase().split(/[ _-]+/).filter(Boolean);
      if(!terms.length)return;
      const matches=result.answer.recipes.filter(({kind,source})=>{
        if(kind!=='python-test'||!/^[a-z0-9_-]+(?:\/[a-z0-9_-]+)?\.py$/i.test(source))return false;
        if(diagnostic)return diagnostic.lines.has(source);
        const words=source.slice(0,-3).toLowerCase().split(/[_/-]/);
        return terms.every(term=>words.includes(term));
      }).map(r=>diagnostic?r.source+':'+diagnostic.lines.get(r.source):r.source);
      if(!matches.length)return;
      return {choice:'hybrid',partial:true,...result,matches,
        remaining:(symptom?'Possible process regression by test name: ':error?'Python test candidates by error assertion: ':'Python test candidates by filename: ')+matches.slice(0,3).join(', ')+
          '. Check coverage and isolation before running. No test ran.'};
    }
    const hasPython=result.answer.recipes.some(r=>['python-test','python-build'].includes(r.kind));
    if(syntax && !hasPython)return;
    const eligible=!result.answer.skipped.length && hasPython;
    let proof;
    if(eligible && env && env.PATHOS_N1ND_AUTO!=='0'){
      try{proof=syntaxProof(root,env,client,syntax?'normal':'lookup',result);}catch{}
    }
    const commands=target && available(target)?[target==='test'?'npm test':'npm run build']:undefined;
    const related=target && !commands ? [...new Set(result.answer.recipes.map(r=>r.name)
      .filter(n=>npmScriptName(n) && n.startsWith(target+':') && available(n)))].sort().slice(0,4) : [];
    return {choice:'hybrid',partial:true,...(related.length?{relatedScripts:related}:{}),syntaxEligible:eligible,...result,...(proof?{proof}:{}),...(commands?{commands}:{}),
      remaining:(related.length?'Related root scripts only. Review their scope. ':'')+(commands?'Root package.json only. Review scripts and hooks. Offline use unverified. ':'')+(result.answer.isolationRisk?'Check sibling imports and sys.path under Python -I. ':'')+
        (result.answer.recipes.some(r=>r.unresolvedImports?.length)?'Resolve flagged imports in the target Python environment. ':'')+
        'Review compatibility, environment and isolation. No build or test ran. Validate actual outcomes independently.'};
  }catch{return;}
}

import {spawnSync} from 'node:child_process';

const checker=`import json,base64,sys
if sys.version_info < (3,10): sys.exit(78)
ok=[]
for s in json.load(sys.stdin):
    try:
        compile(base64.b64decode(s),"<input>","exec",dont_inherit=True)
    except (SyntaxError,ValueError,OverflowError):
        ok.append(False)
    else:
        ok.append(True)
print(json.dumps([sys.version.split()[0],ok]))`;
const sha=data=>createHash('sha256').update(data).digest('hex');

// Only an operator-selected interpreter or a known installation directory.
// Looking up a receipt must never spawn a probe or search the project's PATH.
function syntaxCompiler(root,env){
  try{
    const {exe,stamp}=resolveCompiler(root,env);
    return {exe,stamp:()=>{
      try{return stamp();}catch{throw compilerUnavailable();}
    }};
  }catch{throw compilerUnavailable();}
}
function compilerUnavailable(){
  return Object.assign(Error('Python compiler unavailable. Set absolute PATHOS_PYTHON to Python 3.10+ outside the project.'),{code:'PATHOS_NO_COMPILER'});
}
function resolveCompiler(root,env){
  const win=process.platform==='win32';
  const project=fs.realpathSync.native(root);
  const unavailable=()=>{throw compilerUnavailable();};
  const absolute=p=>typeof p==='string' && path.isAbsolute(p) && (!win || /^[a-z]:[\\/]/i.test(p));
  function external(file){
    if(!absolute(file))unavailable();
    const real=fs.realpathSync.native(file);
    const outside=p=>{
      const rel=path.relative(project,p);
      return path.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+path.sep);
    };
    if(!outside(path.resolve(file)) || !outside(real) || !fs.statSync(real).isFile())unavailable();
    return real;
  }
  const explicit=(env.PATHOS_PYTHON??process.env.PATHOS_PYTHON)||undefined;
  let target=explicit;
  if(explicit===undefined){
    if(!win)target='/usr/bin/python3';
    else if(absolute(process.env.pythonLocation))target=path.join(process.env.pythonLocation,'python.exe');
    else{
      if(!absolute(process.env.LOCALAPPDATA))unavailable();
      const dir=path.join(process.env.LOCALAPPDATA,'Programs','Python');
      const versions=fs.readdirSync(dir,{withFileTypes:true})
        .filter(e=>e.isDirectory() && /^Python3[1-9]\d$/i.test(e.name))
        .map(e=>e.name).sort().reverse();
      target=versions.map(name=>path.join(dir,name,'python.exe')).find(file=>fs.existsSync(file));
    }
  }
  const exe=external(target);
  if(win && path.basename(exe).toLowerCase()!=='python.exe')unavailable();
  function stamp(){
    const files=[exe];
    if(win){
      const folder=path.dirname(exe);
      const runtime=fs.readdirSync(folder).filter(name=>/^python3[1-9]\d(?:t)?\.dll$/i.test(name));
      if(runtime.length!==1)unavailable();
      files.push(path.join(folder,runtime[0]));
    }
    return files.map(file=>{
      if(external(file)!==file)unavailable();
      const s=fs.statSync(file,{bigint:true});
      return [file,String(s.dev),String(s.ino),String(s.size),String(s.mtimeNs),String(s.ctimeNs)];
    });
  }
  return {exe,stamp};
}

export function syntaxProof(root,env,client,mode='normal',inventory=preflight(root),recheck=preflight){
  const {answer,receipt}=inventory;
  const recipes=answer.recipes.filter(r=>['python-test','python-build'].includes(r.kind) || (recheck!==preflight && r.kind==='python-file'));
  if(!recipes.length || answer.skipped.length)throw Error('No complete Python recipe inventory');
  const {exe,stamp}=syntaxCompiler(root,env);
  // Compile-only receipts. No test execution, imports or project code evaluation.
  const context=()=>sha(JSON.stringify(['syntax-file/v1',env.PATHOS_N1ND_ORIGIN||'work',
    fs.realpathSync(root),process.platform,process.arch,checker,stamp()]));
  const scope=context();
  const key=sha(JSON.stringify([scope,receipt.answerSha256]));
  const ids=recipes.map(r=>sha(JSON.stringify([scope,r])));
  const label=x=>['codex','claude','hermes'].includes(x)?x:'unknown';
  const result={receipt,operation:'syntax/v1',key,client:label(client),filesChecked:recipes.length,testsExecuted:false};
  const verify=()=>{
    if(context()!==scope || recheck(root).receipt.answerSha256!==receipt.answerSha256)
      throw Error('Changed during syntax check');
  };
  let db,hits=[];
  try{
    if(env.PATHOS_N1ND_METRICS!=='0' && mode!=='fresh'){
      try{
        const dir=missionDataHome(env),file=path.join(dir,'n1nd-syntax.sqlite');
        if(mode==='lookup' && !fs.existsSync(file))return;
        if(mode!=='lookup')fs.mkdirSync(dir,{recursive:true});
        db=new DatabaseSync(file,{timeout:250,readOnly:mode==='lookup'});
        db.exec("PRAGMA trusted_schema=OFF");
        if(mode!=='lookup')db.exec('CREATE TABLE IF NOT EXISTS syntax_files(id TEXT PRIMARY KEY, producer TEXT NOT NULL)');
        const get=db.prepare('SELECT producer FROM syntax_files WHERE id=?');
        hits=ids.map(id=>get.get(id));
      }catch{db?.close();db=undefined;hits=[];}
    }
    const pending=recipes.map((_,i)=>i).filter(i=>!hits[i]);
    const reused=recipes.length-pending.length;
    const producers=hits.filter(Boolean).map(row=>label(row.producer));
    const counts={filesReused:reused,filesCompiled:pending.length,
      crossAgentFiles:producers.filter(c=>c!=='unknown' && c!==result.client && result.client!=='unknown').length};
    if(!pending.length){
      verify();
      return {...result,...counts,syntaxOk:true,reused:true,
        producer:new Set(producers).size===1?producers[0]:'unknown',compilerRuns:0};
    }
    if(mode==='lookup')return;
    let size=0;
    const inputs=pending.map(i=>{
      const r=recipes[i],data=readSafe(root,r.source);
      if(data===null || sha(data)!==r.sha256 || (size+=Buffer.byteLength(data))>2097152)
        throw Error('Changed, oversized or unsupported source');
      return Buffer.from(data).toString('base64');
    });
    const run=spawnSync(exe,['-I','-S','-B','-c',checker],{
      input:JSON.stringify(inputs),timeout:5000,windowsHide:true,shell:false,cwd:path.dirname(exe)
    });
    if(run.status===78 || run.error?.code==='ENOENT')throw compilerUnavailable();
    if(run.error || run.status!==0)throw Error('Python compilation incomplete. Check compiler and source limits.');
    const [pythonVersion,ok]=JSON.parse(run.stdout.toString('utf8'));
    if(!Array.isArray(ok)||ok.length!==pending.length||ok.some(v=>typeof v!=='boolean'))
      throw Error('Invalid syntax receipt');
    verify();
    if(db)try{
      db.exec('BEGIN IMMEDIATE');
      const put=db.prepare('INSERT OR IGNORE INTO syntax_files VALUES(?,?)');
      pending.forEach((index,i)=>{if(ok[i])put.run(ids[index],result.client);});
      db.exec('COMMIT');
    }catch{try{db.exec('ROLLBACK');}catch{}}
    return {...result,...counts,pythonVersion,syntaxOk:ok.every(Boolean),reused:false,compilerRuns:1};
  }finally{db?.close();}
}
