const CATALOG_OPERATION=/^(lines|bytes|lf-count|find|sha256|compare|json-keys|npm-runner|npm-command|compound|git-context|context|manifest|regression|economy|routing|symbol-location|janitor-status)\/v1$/;
import { createHash, createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { adoption } from "./n1nd-adoption.mjs";
import { DIRECT_REASONS } from "./n1nd-reasons.mjs";
const filename = "metrics.sqlite";

// The catalog key and fingerprints stay local. Only aggregate counts leave stats.
function linkRequest(db, {query, cwd, directRequest, adviceBatch}) {
  db.exec(`CREATE TABLE IF NOT EXISTS request_secret(id INTEGER PRIMARY KEY CHECK(id=1), secret BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS request_keys(id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL)`);
  let secret=db.prepare("SELECT secret FROM request_secret WHERE id=1").get()?.secret;
  if(!secret){
    // recordMetric holds BEGIN IMMEDIATE while initializing the key.
    secret=randomBytes(32);
    db.prepare("INSERT INTO request_secret VALUES(1,?)").run(secret);
  }
  const fingerprint=createHmac("sha256",secret).update(JSON.stringify([cwd,directRequest])).digest("hex");
  if (adviceBatch) {
    // A following tool call cannot be attributed to a particular batch item.
    db.exec("CREATE TABLE IF NOT EXISTS batch_keys(id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL)");
    db.prepare("INSERT OR IGNORE INTO batch_keys VALUES(?,?)").run(query,fingerprint);
  } else db.prepare("INSERT OR IGNORE INTO request_keys VALUES(?,?)").run(query,fingerprint);
}

const sequenceTotals=()=>({linked:0,repeats:0,crossClientGroups:0,conflicts:0});

// Only standalone requests have a request key. Never persist the file name or raw digest.
function linkSequence(db,id,kind,relativeName,sha){
  if(typeof relativeName!=="string" || !relativeName || !/^[a-f0-9]{64}$/.test(sha))return;
  const key=db.prepare(`SELECT secret FROM request_secret WHERE id=1
    AND EXISTS(SELECT 1 FROM request_keys WHERE id=?)`).get(id);
  if(!key)return;
  const source=createHmac("sha256",key.secret).update(JSON.stringify([kind,relativeName,sha])).digest("hex");
  db.exec("CREATE TABLE IF NOT EXISTS sequence_keys(id TEXT PRIMARY KEY,source TEXT NOT NULL)");
  db.prepare("INSERT OR IGNORE INTO sequence_keys VALUES(?,?)").run(id,source);
}

export function linkDirect(dir,client,id,event,kind,relativeName,sha){
  if(!/^[a-f0-9]{32}$/.test(id)||!["read","sha256"].includes(kind)||!event)return;
  const file=join(dir,filename);
  if(!existsSync(file)||!lstatSync(file).isFile())return;
  const db=new DatabaseSync(file);
  try{
    db.exec("CREATE TABLE IF NOT EXISTS after_direct(id TEXT PRIMARY KEY,event TEXT UNIQUE,kind TEXT)");
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='advice_batches'").get()){
      // A complete all-direct batch is one opportunity, even with many items.
      const batch=db.prepare(`SELECT b.size,COUNT(*) n,MIN(c.at) firstAt,MAX(c.at) lastAt,
        SUM(CASE WHEN c.client=? AND c.state='direct' AND c.channel IN ('manual','brief') THEN 1 ELSE 0 END) eligible
        FROM advice_batches b JOIN consultations c USING(id) WHERE b.group_id=? GROUP BY b.size`).all(client,id);
      if(batch.length){
        const [g]=batch;
        if(batch.length===1 && g.n===g.size && g.eligible===g.size)
          db.prepare("INSERT OR IGNORE INTO after_direct SELECT ?,?,? WHERE ? >= unixepoch()-120 AND ? <= unixepoch()")
            .run(id,digest(event),kind,g.firstAt,g.lastAt);
        return;
      }
    }
    const {changes}=db.prepare(`INSERT OR IGNORE INTO after_direct SELECT id,?,? FROM consultations
      WHERE id=? AND client=? AND channel IN ('manual','brief') AND state='direct'
      AND at BETWEEN unixepoch()-120 AND unixepoch()`).run(digest(event),kind,id,client);
    if(changes){
      try { linkSequence(db,id,kind,relativeName,sha); } catch { /* Optional evidence, including on older catalogs. */ }
    }
  }finally{db.close();}
}
const channels = ["prompt", "brief", "inline", "manual", "light"];
const actions = ["route", "accept", "apply", "undo"];
const inventoryActions = ["preflight", "find", "verify"];
const inventoryOutcomes = ["matched", "empty", "mismatch"];
const object = value => value && typeof value === "object" && !Array.isArray(value);
const digest = id => typeof id === "string" && id.trim()
  ? createHash("sha256").update(id).digest("hex") : null;

// Only fixed categories, hashes and counts cross the storage boundary.
function counters(kind, result) {
  if (kind === "error") {
    const action = actions.includes(result?.action) ? result.action : "other";
    return ["error", action, 0, 0, 0, 0, 0];
  }
  if (!object(result)) return null;
  if (kind === "advice") {
    if (!channels.includes(result.channel) || typeof result.detected !== "boolean" ||
        typeof result.suggested !== "boolean" || (result.suggested && !result.detected)) return null;
    return [kind, result.channel, Number(result.detected), Number(result.suggested), 0, 0, 0];
  }
  if (kind === "autoHash" && ["compare","verify"].includes(result.operation))
    return [kind, result.operation + "-" + metricClient(result.origin), 0, 0, 0, 0, 0];
  if (kind === "compare") return [kind, "", 0, 0, 0, 0, 0];
  if (kind === "route") {
    const key = digest(result.batch);
    if (!key || !Array.isArray(result.local) || !Array.isArray(result.pending)) return null;
    return [kind, key, result.local.length, result.pending.length, 0, 0, 0];
  }
  if (kind === "accept") {
    const { learned, skipped, candidates = {} } = result;
    if (!object(learned) || !Array.isArray(skipped) || !object(candidates)) return null;
    return [kind, "", 0, 0, Object.keys(learned).length, skipped.length, Object.keys(candidates).length];
  }
  if (kind === "apply" || kind === "undo") {
    const key = digest(result.receipt);
    if (key) return [kind, key, 0, 0, 0, 0, 0];
  }
  return null;
}

// Hooks pass the client explicitly. In shells use only runtime markers, never
// installation directories, inherited profile names or API credentials.
export function metricClient(env = {}, detail={}) {
  detail.reason="invalid";
  if (env.PATHOS_N1ND_CLIENT)
    return ["codex","claude","hermes"].includes(env.PATHOS_N1ND_CLIENT) ? env.PATHOS_N1ND_CLIENT : "unknown";
  const present = (...keys) => keys.some(key =>
    typeof env[key] === "string" && !/^(?:0|false|off|no)?$/i.test(env[key].trim()));
  const signals = [
    present("CODEX_THREAD_ID", "CODEX_SESSION_ID", "CODEX_TOOL_CALL_ID", "CODEX_SANDBOX") && "codex",
    present("CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_SESSION_ID", "CLAUDE_CODE_SESSION_ID") && "claude",
    present("HERMES_SESSION_ID") && "hermes",
    present("ANTIGRAVITY_AGENT", "ANTIGRAVITY_CONVERSATION_ID") && "unknown",
  ].filter(Boolean);
  if(!signals.length && present("CODEX_APP_RUNTIME_CLI_PATH") && present("CODEX_APP_TOOLS_PIPE_PATH")) return "codex";
  if(!signals.length && present("CODEX_TOOL_CALL_ID","CODEX_APP_RUNTIME_CLI_PATH","CODEX_VERSION") && present("CODEX_INTERNAL_ORIGINATOR_OVERRIDE","CODEX_WINDOWS_REGISTERED_CORE"))return "codex";
  detail.reason=signals.length>1?"conflict":signals.length?"unsupported":"missing";
  return signals.length === 1 ? signals[0] : "unknown";
}

// A telemetry failure must never turn a completed file operation into a retry.
// Agent attestation only. Keep the original prediction hidden during review.
export function reviewProcess(directory,id,actual,env=process.env){
  if(!/^[a-f0-9]{32}$/.test(id)||!['child','timeout','other'].includes(actual)||
      env.PATHOS_N1ND_METRICS==='0')throw Error('Invalid process review or metrics disabled');
  const path=join(directory,filename);
  if(!existsSync(path)||!lstatSync(path).isFile())throw Error('No local metrics');
  const db=new DatabaseSync(path,{timeout:1500});
  try{
    db.exec('BEGIN IMMEDIATE');
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='process_shadow_v1'").get()||
       !db.prepare("SELECT 1 FROM process_shadow_v1 JOIN consultations USING(id) WHERE id=? AND state='direct'").get(id))
      throw Error('No local shadow prediction for query');
    db.exec('CREATE TABLE IF NOT EXISTS process_reviews_v1(id TEXT PRIMARY KEY,actual TEXT,reviewer TEXT)');
    const inserted=db.prepare('INSERT OR IGNORE INTO process_reviews_v1 VALUES(?,?,?)').run(id,actual,metricClient(env)).changes;
    if(!inserted&&db.prepare('SELECT actual FROM process_reviews_v1 WHERE id=?').get(id).actual!==actual)
      throw Error('Conflicting review');
    db.exec('COMMIT');
    return {recorded:true,duplicate:!inserted};
  }finally{db.close();}
}

export function recordMetric(directory, kind, result, env = {}) {
  try {
    const row = counters(kind, kind === "autoHash" ? {...result,origin:env} : result);
    if (kind === "inventory") {
      if (env.PATHOS_N1ND_METRICS === "0" || ["lab", "proof"].includes(env.PATHOS_N1ND_ORIGIN) ||
          !inventoryActions.includes(result?.action) || !inventoryOutcomes.includes(result?.outcome)) return false;
    } else if (!row && kind!=="preflight" && kind!=="syntaxRecipe") return false;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(join(directory, filename), { timeout: kind === "advice" ? 30 : 1500 });
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS counts (
        kind TEXT, bucket TEXT, calls INTEGER, proposals INTEGER, pending INTEGER,
        learned INTEGER, skipped INTEGER, candidates INTEGER, PRIMARY KEY(kind, bucket)
      ) WITHOUT ROWID`);
      db.exec("BEGIN IMMEDIATE");
      if(['lab','proof'].includes(env.PATHOS_N1ND_ORIGIN)){
        db.exec('CREATE TABLE IF NOT EXISTS metric_origin(origin TEXT PRIMARY KEY)');
        db.prepare('INSERT OR IGNORE INTO metric_origin VALUES(?)').run(env.PATHOS_N1ND_ORIGIN);
      }
      const detail={};
      const client = metricClient(env,detail);
      if (kind === "inventory") {
        db.exec(`CREATE TABLE IF NOT EXISTS inventory_counts (
          client TEXT, action TEXT, outcome TEXT, n INTEGER, PRIMARY KEY(client, action, outcome)
        ) WITHOUT ROWID`);
        db.prepare("INSERT INTO inventory_counts VALUES(?,?,?,1) ON CONFLICT DO UPDATE SET n=n+1")
          .run(client, result.action, result.outcome);
        db.exec("COMMIT");
        return true;
      }
      if(kind==="syntaxRecipe"){
        const {proof,mode}=result;
        if(!['single','fresh','batch'].includes(mode))return false;
        const outcome=!proof?'unavailable':!proof.syntaxOk?'failed':proof.reused?'cached':'compiled';
        const producer=outcome==='cached' && ['codex','claude','hermes'].includes(proof.producer)?proof.producer:'unknown';
        db.exec('CREATE TABLE IF NOT EXISTS syntax_recipes(executor TEXT,mode TEXT,outcome TEXT,producer TEXT,n INTEGER, PRIMARY KEY(executor,mode,outcome,producer))');
        db.prepare('INSERT INTO syntax_recipes VALUES(?,?,?,?,1) ON CONFLICT DO UPDATE SET n=n+1')
          .run(client,mode,outcome,producer);
        recordSyntaxFiles(db,client,proof);
        db.exec('COMMIT');
        return true;
      }
      if(kind==="preflight"||kind==="compare"||kind==="autoHash"){
        const op=kind==="compare"?"compare":result.operation;
        const state=kind==="preflight"?result.state:"completed";
        const channel=kind==="preflight"?(["mixedPrompt","mixedManual","discovered","learnedRead"].includes(result.channel)?result.channel:"prompt"):kind==="compare"?"manual":"autoHash";
        if(!["locate","compare","verify"].includes(op)||!["completed","refused","partial"].includes(state))return false;
        db.exec("CREATE TABLE IF NOT EXISTS operations(client TEXT, channel TEXT,operation TEXT,state TEXT,n INTEGER, PRIMARY KEY(client,channel,operation,state))");
        db.prepare("INSERT INTO operations VALUES(?,?,?,?,1) ON CONFLICT DO UPDATE SET n=n+1").run(client,channel,op,state);
        if(kind==="preflight"){db.exec("COMMIT");return true;}
      }
      if(["advice","apply","undo"].includes(kind)){
        db.exec(`CREATE TABLE IF NOT EXISTS consultations(
          id TEXT PRIMARY KEY, at INTEGER, client TEXT, channel TEXT, state TEXT, ms INTEGER,
          preview TEXT, receipt TEXT UNIQUE, executor TEXT)`);
        if(kind==="advice" && /^[a-f0-9]{32}$/.test(result.query) &&
            ["completed","partial","refused","suggested","direct"].includes(result.status)){
          db.prepare("INSERT OR IGNORE INTO consultations VALUES(?,unixepoch(),?,?,?,?,?,NULL,NULL)")
            .run(result.query,client,result.discovered?"discovered":row[1],result.status,result.elapsed,
              result.suggested?digest(result.preview):null);
          if(result.directRequest && result.status==="direct" &&
              ["manual","brief"].includes(row[1]) && env.PATHOS_N1ND_METRICS!=="0"){
            try { linkRequest(db,result); } catch { /* Optional shadow evidence must not suppress other metrics. */ }
          }
          if(result.status==="completed" && CATALOG_OPERATION.test(result.localOperation)){
            if(/^[0-9a-f]{64}$/.test(result.answerKey)){
              db.exec("CREATE TABLE IF NOT EXISTS answer_keys(id TEXT PRIMARY KEY, fingerprint TEXT)");
              db.prepare("INSERT OR IGNORE INTO answer_keys VALUES(?,?)").run(result.query,result.answerKey);
            }
            db.exec("CREATE TABLE IF NOT EXISTS local_answers(id TEXT PRIMARY KEY,operation TEXT)");
            db.prepare("INSERT OR IGNORE INTO local_answers VALUES(?,?)").run(result.query,result.localOperation);
          }
          if(result.status==='completed' && result.learnedAlias===true && ['lines/v1','sha256/v1'].includes(result.localOperation)){
            db.exec('CREATE TABLE IF NOT EXISTS learned_answers(id TEXT PRIMARY KEY)');
            db.prepare('INSERT OR IGNORE INTO learned_answers VALUES(?)').run(result.query);
          }
          if(result.syntaxLink && /^[a-f0-9]{64}$/.test(result.syntaxLink)){
            db.exec('CREATE TABLE IF NOT EXISTS syntax_links(id TEXT PRIMARY KEY, binding TEXT, executor TEXT, outcome TEXT, producer TEXT)');
            const proof=result.syntaxProof;
            const linked=db.prepare('INSERT OR IGNORE INTO syntax_links VALUES(?,?,?,?,?)').run(result.query,result.syntaxLink,
              proof?client:null,proof?(proof.reused?'cached':proof.syntaxOk?'compiled':'failed'):null,proof?.producer??null);
            if(linked.changes)recordSyntaxFiles(db,client,proof);
          }
          if(result.adviceBatch){
            const {id,index,size}=result.adviceBatch;
            if(/^[a-f0-9]{32}$/.test(id)&&Number.isInteger(size)&&size>=2&&size<=12&&Number.isInteger(index)&&index>=0&&index<size){
              db.exec("CREATE TABLE IF NOT EXISTS advice_batches(id TEXT PRIMARY KEY,group_id TEXT,position INTEGER,size INTEGER,UNIQUE(group_id,position))");
              db.prepare("INSERT OR IGNORE INTO advice_batches VALUES(?,?,?,?)").run(result.query,id,index,size);
            }
          }
          if(result.status==='direct'&&['child','timeout','other'].includes(result.shadow)){
            db.exec('CREATE TABLE IF NOT EXISTS process_shadow_v1(id TEXT PRIMARY KEY,label TEXT)');
            db.prepare('INSERT OR IGNORE INTO process_shadow_v1 VALUES(?,?)').run(result.query,result.shadow);
          }
          if(result.status==="direct"&&DIRECT_REASONS.includes(result.reason)){
            db.exec("CREATE TABLE IF NOT EXISTS direct_reasons(id TEXT PRIMARY KEY,reason TEXT)");
            db.prepare("INSERT OR IGNORE INTO direct_reasons VALUES(?,?)").run(result.query,result.reason);
          }
          if(Array.isArray(result.checks)){
            db.exec("CREATE TABLE IF NOT EXISTS query_checks(id TEXT,seq INTEGER,op TEXT,state TEXT,PRIMARY KEY(id,seq))");
            const add=db.prepare("INSERT OR IGNORE INTO query_checks VALUES(?,?,?,?)");
            for(const [i,[op,s]] of result.checks.slice(0,3).entries())
              if(["compare","verify","locate"].includes(op)&&["completed","partial","refused"].includes(s))
                add.run(result.query,i,op,s);
          }
        }
      }
      if(client==="unknown" && kind==="advice"){
        db.exec("CREATE TABLE IF NOT EXISTS attribution(reason TEXT PRIMARY KEY,n INTEGER)");
        db.prepare("INSERT INTO attribution VALUES(?,1) ON CONFLICT(reason) DO UPDATE SET n=n+1").run(detail.reason);
      }
      const update = db.prepare(`INSERT INTO counts VALUES (?, ?, 1, ?, ?, ?, ?, ?)
        ON CONFLICT(kind, bucket) DO UPDATE SET
          calls=calls+1, proposals=proposals+excluded.proposals, pending=pending+excluded.pending,
          learned=learned+excluded.learned, skipped=skipped+excluded.skipped,
          candidates=candidates+excluded.candidates RETURNING calls`).get(...row);
      if(kind==="apply" && update.calls===1 && /^ready-[a-f0-9]{32}$/.test(result.link?.key)){
        db.prepare("UPDATE consultations SET receipt=?,executor=?,state='applied' WHERE id=? AND preview=? AND state='suggested' AND receipt IS NULL")
          .run(row[1],client,result.link.key.slice(6),digest(result.link.preview));
      }
      if(kind==="undo" && update.calls===1 && result.link?.original)
        db.prepare("UPDATE consultations SET state='reverted' WHERE receipt=?").run(digest(result.link.original));
      if (kind === "advice" || (["apply", "undo"].includes(kind) && update.calls === 1)) {
        db.exec(`CREATE TABLE IF NOT EXISTS usage_daily (
          day TEXT, client TEXT, channel TEXT, checks INTEGER, suggestions INTEGER,
          subtasks INTEGER, receipts INTEGER, undos INTEGER, PRIMARY KEY(day,client,channel)
        ) WITHOUT ROWID`);
        const advice = kind === "advice";
        db.prepare(`INSERT INTO usage_daily VALUES(date('now'),?,?,?,?,?,?,?)
          ON CONFLICT(day,client,channel) DO UPDATE SET checks=checks+excluded.checks,
          suggestions=suggestions+excluded.suggestions, subtasks=subtasks+excluded.subtasks,
          receipts=receipts+excluded.receipts, undos=undos+excluded.undos`)
          .run(client, advice ? row[1] : kind === "apply" && result.automatic === true ? "automatic" : "execution", Number(advice), Number(advice && result.suggested),
            Number(Boolean(advice && result.suggested && result.partial)), Number(kind === "apply"), Number(kind === "undo"));
      }
      if (kind === "advice" || (kind === "apply" && update.calls === 1)) {
        db.exec("CREATE TABLE IF NOT EXISTS client_counts (client TEXT PRIMARY KEY, checks INTEGER, suggestions INTEGER, receipts INTEGER) WITHOUT ROWID");
        db.prepare(`INSERT INTO client_counts VALUES (?,?,?,?) ON CONFLICT(client) DO UPDATE SET
          checks=checks+excluded.checks,suggestions=suggestions+excluded.suggestions,receipts=receipts+excluded.receipts`)
          .run(client, Number(kind === "advice"), Number(kind === "advice" && result.suggested), Number(kind === "apply"));
      }
      if (kind === "advice" && result.suggested && result.plan?.generic && result.cwd) {
        db.exec("CREATE TABLE IF NOT EXISTS generic_advice(key TEXT PRIMARY KEY, suggested INTEGER, reason TEXT) WITHOUT ROWID");
        db.prepare("DELETE FROM generic_advice WHERE suggested < unixepoch()-1800 AND reason IS NULL").run();
        const genericKey = digest(JSON.stringify([result.cwd, result.plan.generic]));
        // Count before refreshing the rolling window, including previously classified suggestions.
        db.prepare(`INSERT INTO counts VALUES ('generic','plan',1,
          EXISTS(SELECT 1 FROM generic_advice WHERE key=? AND suggested BETWEEN unixepoch()-1800 AND unixepoch()),0,0,0,0)
          ON CONFLICT(kind,bucket) DO UPDATE SET calls=calls+1, proposals=proposals+excluded.proposals`).run(genericKey);
        db.prepare("INSERT OR REPLACE INTO generic_advice VALUES (?,unixepoch(),NULL)").run(genericKey);
      }
      const key = result?.plan && !result.plan.generic && result.cwd ? digest(JSON.stringify([result.cwd, result.plan.out, result.plan.use]))
        : kind === "apply" && /^[a-f0-9]{64}$/.test(result?.literalDigest) ? result.literalDigest : null;
      if (key && ((kind === "advice" && result.ready && result.suggested) || (kind === "apply" && update.calls === 1))) {
        db.exec("CREATE TABLE IF NOT EXISTS ready_plans (key TEXT PRIMARY KEY, offered INTEGER, calls INTEGER, matched INTEGER) WITHOUT ROWID");
        if (kind === "advice")
          db.prepare("INSERT INTO ready_plans VALUES (?,unixepoch(),1,0) ON CONFLICT(key) DO UPDATE SET offered=unixepoch(),calls=calls+1").run(key);
        else db.prepare("UPDATE ready_plans SET matched=1 WHERE key=? AND offered BETWEEN unixepoch()-1800 AND unixepoch()").run(key);
      }
      if (key && ((kind === "apply" && update.calls === 1) || (kind === "advice" && result.suggested))) {
        db.exec("CREATE TABLE IF NOT EXISTS literal_matches (key TEXT PRIMARY KEY, suggested INTEGER, matched INTEGER) WITHOUT ROWID");
        db.exec("CREATE TABLE IF NOT EXISTS client_links (key TEXT PRIMARY KEY, advisor TEXT, executor TEXT) WITHOUT ROWID");
        if (kind === "advice") {
          db.prepare(`INSERT INTO client_links SELECT ?,?,NULL WHERE NOT EXISTS
            (SELECT 1 FROM literal_matches WHERE key=? AND matched=1)
            ON CONFLICT(key) DO UPDATE SET advisor=excluded.advisor WHERE executor IS NULL`).run(key, client, key);
          if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='outcomes'").get())
            db.prepare("DELETE FROM outcomes WHERE key=?").run(key);
          db.prepare("INSERT INTO literal_matches VALUES (?,unixepoch(),0) ON CONFLICT(key) DO UPDATE SET suggested=unixepoch()").run(key);
        } else {
          const match = db.prepare("UPDATE literal_matches SET matched=1 WHERE key=? AND matched=0 AND suggested BETWEEN unixepoch()-1800 AND unixepoch()").run(key);
          if (match.changes) db.prepare("UPDATE client_links SET executor=? WHERE key=? AND executor IS NULL").run(client, key);
        }
      }
      db.exec("COMMIT");
    } finally {
      db.close();
    }
    return true;
  } catch {
    return false;
  }
}

// Only classify a recent suggestion. Never infer waste from silence.
export function classifyPlan(directory, cwd, plan, reason) {
  if (!plan || !["format","scope","safety","script","possibleRepeat"].includes(reason)) return false;
  const path = join(directory, filename);
  if (!existsSync(path)) return false;
  const db = new DatabaseSync(path, { timeout: 1500 });
  try {
    db.exec("BEGIN IMMEDIATE");
    if (plan.generic) {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='generic_advice'").get()) return false;
      const key = digest(JSON.stringify([cwd, plan.generic]));
      const result = db.prepare("UPDATE generic_advice SET reason=? WHERE key=? AND suggested BETWEEN unixepoch()-1800 AND unixepoch()").run(reason, key);
      db.exec("COMMIT");
      return result.changes === 1;
    }
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='literal_matches'").get()) return false;
    const key = digest(JSON.stringify([cwd, plan.out, plan.use]));
    db.exec("CREATE TABLE IF NOT EXISTS outcomes (key TEXT PRIMARY KEY, reason TEXT) WITHOUT ROWID");
    const result = db.prepare(`INSERT INTO outcomes SELECT key, ? FROM literal_matches
      WHERE key=? AND matched=0 AND suggested BETWEEN unixepoch()-1800 AND unixepoch()
      ON CONFLICT(key) DO UPDATE SET reason=excluded.reason`).run(reason, key);
    db.exec("COMMIT");
    return result.changes === 1;
  } finally { db.close(); }
}

// A batch can be routed again after learning. Count proposals per call and
// distinguish repeated calls from distinct batches and distinct receipts.
// No project names, paths, prompts or receipt identifiers in the cross-project view.
function recordSyntaxFiles(db,client,proof){
  if(!proof)return;
  const {filesReused:a,filesCompiled:b,crossAgentFiles:c}=proof??{};
  if([a,b,c].every(n=>Number.isInteger(n)&&n>=0&&n<=48) && c<=a && a+b===proof.filesChecked){
    db.exec('CREATE TABLE IF NOT EXISTS syntax_file_counts(client TEXT PRIMARY KEY, reused INTEGER, compiled INTEGER, crossAgent INTEGER)');
    db.prepare('INSERT INTO syntax_file_counts VALUES(?,?,?,?) ON CONFLICT(client) DO UPDATE SET reused=reused+excluded.reused,compiled=compiled+excluded.compiled,crossAgent=crossAgent+excluded.crossAgent').run(client,a,b,c);
  }
}

function recipeTotals(rows=[]){
  const {queries,...counts}=adoption(rows);
  return {items:queries,batchItems:rows.reduce((n,r)=>n+(r.mode==='batch'?r.n:0),0),...counts};
}

function inventoryTotals(rows) {
  const totals = Object.fromEntries(inventoryActions.map(action => [action,
    Object.fromEntries(inventoryOutcomes.map(outcome => [outcome, 0])),
  ]));
  for (const { action, outcome, n } of rows) totals[action][outcome] += n;
  return totals;
}

export function allMetrics(root,excluded=new Set()) {
  const totals = { afterDirect:{read:0,sha256:0}, sequenceEvidence:sequenceTotals(), processReviews:{hit:0,wrong:0,missed:0,declined:0}, processShadow:{child:0,timeout:0,other:0}, syntaxFiles:{reused:0,compiled:0,crossAgent:0}, syntaxRecipes: recipeTotals(), syntaxAdoption: adoption([]), completedLocal:0, catalogReceipts:0, batchEvidence:{linked:0,repeats:0,crossClientGroups:0}, requestEvidence:{linked:0,repeats:0,crossClientGroups:0}, answerEvidence:{linked:0,repeats:0,crossClientGroups:0}, catalogs: 0, unavailable: 0, checks: 0, suggestions: 0, receipts: 0, undos: 0,
    routeCalls: 0, localProposals: 0, learned: 0, linkedPlans: 0, ready: 0, uniqueReady: 0, readyMatched: 0, savingsUsd: null, dailyUTC: [] };
  const days = new Map();
  const inventoryClients = new Map();
  const usage = new Map();
  const operations = new Map();
  const janitor = new Map();
  const reasons = new Map();
  for (const entry of existsSync(root) ? readdirSync(root, { withFileTypes: true }) : []) {
    if (!entry.isDirectory() || !/^[0-9a-f]{64}$/.test(entry.name)) continue;
    const dir = join(root, entry.name);
    try {
      if (!existsSync(join(dir, filename)) || !lstatSync(join(dir, filename)).isFile()) continue;
      const r = readCatalog(dir, true);
      if(r.origin||excluded.has(entry.name)){totals.excludedNonWork=(totals.excludedNonWork||0)+1;continue;}
      for (const row of r.directReasons) {
        const key = [row.client, row.channel, row.reason].join("/");
        const prior = reasons.get(key);
        if (prior) prior.n += row.n;
        else reasons.set(key, { ...row });
      }
      for (const row of r.janitorUsage) {
        const key = row.client + "/" + row.channel;
        const prior = janitor.get(key);
        if (prior) prior.n += row.n;
        else janitor.set(key, row);
      }
      for(const row of r.usageByClient){
        const key=row.client+"/"+row.channel;
        const prior=usage.get(key);
        if(!prior)usage.set(key,row);
        else for(const k of ["calls","queries","batches","completed","partial","callsWithCompletion","incompleteBatches"])prior[k]+=row[k];
      }
      for (const row of r.inventoryByClient) {
        const key = `${row.client}/${row.action}/${row.outcome}`;
        const existing = inventoryClients.get(key);
        if (existing) existing.n += row.n;
        else inventoryClients.set(key, row);
      }
      for(const {label,actual,n} of r.processReviews){
        const key=label==='other'?(actual==='other'?'declined':'missed'):label===actual?'hit':'wrong';
        totals.processReviews[key]+=n;
      }
      for(const {label,n} of r.processShadow)if(Object.hasOwn(totals.processShadow,label))totals.processShadow[label]+=n;
      const syntax = adoption(r.syntaxLinks);
      for (const key of Object.keys(syntax)) totals.syntaxAdoption[key] += syntax[key];
      for(const key of Object.keys(totals.syntaxFiles))totals.syntaxFiles[key]+=r.syntaxFiles[key];
      for(const [key,value] of Object.entries(r.syntaxRecipes))totals.syntaxRecipes[key]+=value;
      totals.catalogs++;
      totals.completedLocal+=r.completedLocal;
      totals.catalogReceipts+=r.catalogReceipts;
      for(const {operation,n} of r.localByOperation??[]){
        if(typeof operation==="string" && CATALOG_OPERATION.test(operation) && Number.isSafeInteger(n) && n>0)
          operations.set(operation,(operations.get(operation)||0)+n);
      }
      for(const key of Object.keys(totals.afterDirect))totals.afterDirect[key]+=r.afterDirect[key];
      for(const field of ["answerEvidence","requestEvidence","batchEvidence","sequenceEvidence"])
        for(const key of Object.keys(totals[field]))totals[field][key]+=r[field][key];
      if (r.autoHashes) for (const [key,n] of Object.entries(r.autoHashes)) {
        totals.autoHashes ??= {};
        totals.autoHashes[key]=(totals.autoHashes[key] || 0)+n;
      }
      if (r.comparisons) totals.comparisons = (totals.comparisons || 0) + r.comparisons;
      totals.ready += r.proposals.calls;
      totals.uniqueReady += r.proposals.distinctPlans;
      totals.readyMatched += r.proposals.assembledWithin30m;
      for (const row of Object.values(r.advice)) {
        totals.checks += row.checks;
        totals.suggestions += row.suggested;
      }
      totals.receipts += r.apply.uniqueReceipts;
      totals.undos += r.undo.uniqueReceipts;
      totals.routeCalls += r.route.calls;
      totals.localProposals += r.route.localProposals;
      totals.learned += r.accept.learned;
      totals.linkedPlans += r.literalPlans.assembledWithin30m;
      for (const row of r.dailyUTC) {
        const key = JSON.stringify([row.day, row.client, row.channel]);
        if (!days.has(key)) days.set(key, { ...row });
        else for (const field of ["checks","suggestions","subtasks","receipts","undos"])
          days.get(key)[field] += row[field];
      }
    } catch { totals.unavailable++; }
  }
  totals.dailyUTC = [...days.values()].sort((a,b) => a.day.localeCompare(b.day));
  totals.inventoryByClient = [...inventoryClients.keys()].sort().map(key => inventoryClients.get(key));
  totals.inventory = inventoryTotals(totals.inventoryByClient);
  totals.localByOperation=[...operations.keys()].sort().map(operation=>({operation,n:operations.get(operation)}));
  totals.usageByClient = [...usage.keys()].sort().map(key=>usage.get(key));
  totals.janitorUsage = [...janitor.keys()].sort().map(key => janitor.get(key));
  totals.directReasons = [...reasons.keys()].sort().map(key => reasons.get(key));
  return totals;
}

export function readMetrics(directory) {
  return readCatalog(directory, false);
}

function readCatalog(directory, aggregate) {
  const report = { dailyUTC: [], proposals: { calls: 0, distinctPlans: 0, assembledWithin30m: 0 },
    genericActivity: { calls: 0, repeatsWithin30m: 0 },
    genericSkips: { format: 0, scope: 0, safety: 0 },
    inventory: inventoryTotals([]), inventoryByClient: [], usageByClient: [], janitorUsage: [],
    schema: "pathos-n1nd-metrics-v1",
    afterDirect:{read:0,sha256:0}, sequenceEvidence:sequenceTotals(), completedLocal:0, catalogReceipts:0, batchEvidence:{linked:0,repeats:0,crossClientGroups:0}, requestEvidence:{linked:0,repeats:0,crossClientGroups:0}, answerEvidence:{linked:0,repeats:0,crossClientGroups:0}, syntaxLinks:[], syntaxFiles:{reused:0,compiled:0,crossAgent:0}, syntaxRecipes:recipeTotals(), syntaxRecipesByClient:[], learnedAnswers:[], processReviews:[], processShadow:[], directReasons:[], recipeEvidence:[], localByClient:[], localByOperation:[], observedHashes:[],
    clients: [], literalLinks: [],
    unmatched: { format: 0, scope: 0, safety: 0, script: 0, possibleRepeat: 0, unknown: 0 },
    literalPlans: { suggested: 0, assembledWithin30m: 0 },
    advice: Object.fromEntries(channels.map(c => [c, { checks: 0, detected: 0, suggested: 0 }])),
    route: { calls: 0, uniqueBatches: 0, localProposals: 0, pending: 0 },
    accept: { calls: 0, learned: 0, skipped: 0, candidates: 0 },
    apply: { calls: 0, uniqueReceipts: 0 },
    undo: { calls: 0, uniqueReceipts: 0 },
    errors: { route: 0, accept: 0, apply: 0, undo: 0, other: 0 },
  };
  const path = join(directory, filename);
  if (!existsSync(path)) return report;
  const db = new DatabaseSync(path, { readOnly: true, timeout: 1500 });
  try {
    const has=name=>db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
    if (has("inventory_counts")) {
      report.inventoryByClient = db.prepare(
        "SELECT client, action, outcome, n FROM inventory_counts ORDER BY client, action, outcome",
      ).all().map(row => ({ ...row }));
      report.inventory = inventoryTotals(report.inventoryByClient);
    }
    if(has('syntax_file_counts')){
      report.syntaxFilesByClient=db.prepare('SELECT client,reused,compiled,crossAgent FROM syntax_file_counts').all();
      for(const row of report.syntaxFilesByClient)for(const key of Object.keys(report.syntaxFiles))
        if(Number.isSafeInteger(row[key]) && row[key]>=0)report.syntaxFiles[key]+=row[key];
    }
    if(has('syntax_recipes')){
      report.syntaxRecipesByClient=db.prepare('SELECT executor,mode,outcome,producer,n FROM syntax_recipes').all();
      report.syntaxRecipes=recipeTotals(report.syntaxRecipesByClient);
    }
    if(has('metric_origin'))report.origin=db.prepare('SELECT origin FROM metric_origin').get()?.origin;
    if(has('after_direct'))for(const {kind,n} of db.prepare('SELECT kind,count(*) n FROM after_direct GROUP BY kind').all())
      if(Object.hasOwn(report.afterDirect,kind))report.afterDirect[kind]=n;
    if(has('consultations')){
      const joinBatch=has('advice_batches')?"LEFT JOIN advice_batches b USING(id)":
        "LEFT JOIN (SELECT NULL id,NULL group_id,NULL size) b USING(id)";
      const usageChannel = "CASE WHEN b.group_id IS NULL THEN c.channel WHEN c.channel='prompt' THEN 'promptBatch' ELSE 'batch' END";
      if (has("local_answers")) {
        report.janitorUsage = db.prepare(`SELECT c.client, ${usageChannel} AS channel, count(*) AS n
          FROM consultations c JOIN local_answers a USING(id) ${joinBatch}
          WHERE c.state='completed' AND a.operation='janitor-status/v1'
          GROUP BY 1,2 ORDER BY 1,2`).all().map(row => ({ ...row }));
      }
      report.usageByClient=db.prepare(`SELECT client,channel,count(*) calls,sum(n) queries,sum(batch) batches,
        sum(done) completed,sum(part) partial,sum(done>0) callsWithCompletion,sum(n<>expected) incompleteBatches
        FROM (SELECT client,${usageChannel} channel,
          b.group_id IS NOT NULL batch,coalesce(b.size,1) expected,count(*) n,
          sum(c.state='completed') done,sum(c.state='partial') part
          FROM consultations c ${joinBatch} GROUP BY c.client,coalesce(b.group_id,c.id))
        GROUP BY client,channel ORDER BY client,channel`).all();
      if(has('syntax_links'))report.syntaxLinks=db.prepare("SELECT c.client,c.channel,s.executor,coalesce(s.outcome,'pending') outcome,s.producer,count(*) n FROM syntax_links s JOIN consultations c USING(id) GROUP BY c.client,c.channel,s.executor,s.outcome,s.producer").all();
      if(has('learned_answers'))report.learnedAnswers=db.prepare("SELECT client,channel,operation,count(*) n FROM learned_answers JOIN consultations USING(id) JOIN local_answers USING(id) GROUP BY client,channel,operation").all();
      if(has('process_reviews_v1'))report.processReviews=db.prepare(
        "SELECT client,channel,reviewer,label,actual,count(*) n FROM process_reviews_v1 JOIN process_shadow_v1 USING(id) JOIN consultations USING(id) WHERE state='direct' GROUP BY client,channel,reviewer,label,actual").all();
      if(has('process_shadow_v1'))report.processShadow=db.prepare("SELECT client,channel,label,count(*) n FROM process_shadow_v1 JOIN consultations USING(id) WHERE state='direct' GROUP BY client,channel,label").all();
      if (has("direct_reasons")) {
        // Local stats retain the original channel. Work totals follow usageByClient.
        const allowedChannels = [...channels, "discovered"];
        report.directReasons = aggregate
          ? db.prepare(`SELECT c.client, ${usageChannel} AS channel, d.reason, count(*) AS n
              FROM consultations c JOIN direct_reasons d USING(id) ${joinBatch}
              WHERE c.state='direct' AND c.client IN ('codex','claude','hermes')
                AND c.channel IN (${allowedChannels.map(() => "?").join(",")})
                AND d.reason IN (${DIRECT_REASONS.map(() => "?").join(",")})
              GROUP BY 1,2,3`).all(...allowedChannels, ...DIRECT_REASONS)
          : db.prepare("SELECT client,channel,reason,count(*) n FROM direct_reasons JOIN consultations USING(id) GROUP BY client,channel,reason").all();
      }
      report.localByClient=db.prepare("SELECT client,channel,count(*) n FROM consultations WHERE state='completed' GROUP BY client,channel").all();
      report.completedLocal=report.localByClient.reduce((n,r)=>n+r.n,0);
    }
    if(has("batch_keys") && has("advice_batches") && has("consultations")){
      report.batchEvidence={...db.prepare(`SELECT coalesce(sum(items),0) linked, coalesce(sum(groups_seen-1),0) repeats,
        coalesce(sum(clients>1),0) crossClientGroups FROM (
          SELECT count(*) items,count(distinct group_id) groups_seen,
          count(distinct CASE WHEN client IN ('codex','claude','hermes') THEN client END) clients
          FROM batch_keys JOIN consultations USING(id) JOIN advice_batches USING(id)
          WHERE state='direct' AND channel='brief' GROUP BY fingerprint)`).get()};
    }
    if(has('request_keys')&&has('consultations')){
      report.requestEvidence={...db.prepare(`SELECT coalesce(sum(n),0) linked, coalesce(sum(n-1),0) repeats,
        coalesce(sum(clients>1),0) crossClientGroups FROM (
          SELECT count(*) n,count(distinct CASE WHEN client IN ('codex','claude','hermes') THEN client END) clients
          FROM request_keys JOIN consultations USING(id)
          WHERE state='direct' AND channel IN ('manual','brief') GROUP BY fingerprint)`).get()};
    }
    if(has('sequence_keys')&&has('after_direct')&&has('request_keys')&&has('consultations')){
      report.sequenceEvidence={...db.prepare(`WITH groups_by_source AS (
        SELECT fingerprint,source,count(*) n,
          count(distinct CASE WHEN client IN ('codex','claude','hermes') THEN client END) clients
        FROM sequence_keys JOIN after_direct USING(id) JOIN request_keys USING(id) JOIN consultations USING(id)
        WHERE state='direct' AND channel IN ('manual','brief') GROUP BY fingerprint,source
      ) SELECT coalesce(sum(n),0) linked,coalesce(sum(n-1),0) repeats,
        coalesce(sum(clients>1),0) crossClientGroups,
        (SELECT count(*) FROM (SELECT fingerprint FROM groups_by_source GROUP BY fingerprint HAVING count(*)>1)) conflicts
        FROM groups_by_source`).get()};
    }
    if(has('answer_keys')&&has('local_answers')){
      report.answerEvidence={...db.prepare(`SELECT coalesce(sum(n),0) linked, coalesce(sum(n-1),0) repeats,
        coalesce(sum(clients>1),0) crossClientGroups FROM (
          SELECT count(*) n,count(distinct CASE WHEN client IN ('codex','claude','hermes') THEN client END) clients
          FROM answer_keys JOIN local_answers USING(id) JOIN consultations USING(id)
          WHERE state='completed' GROUP BY operation,fingerprint)`).get()};
    }
    if(has('local_answers')){
      report.localByOperation=db.prepare("SELECT operation,count(*) n FROM local_answers GROUP BY operation").all();
      report.catalogReceipts=report.localByOperation.reduce((n,r)=>n+r.n,0);
    }
    if(has('verified_hashes')){
      if(has('recipe_kinds'))report.recipeEvidence=db.prepare("SELECT kind,sum(n) observations,count(*) targets,sum(n>=2) candidates,sum(clients>=2) crossClient FROM (SELECT kind,target,count(*) n,count(distinct client) clients FROM verified_hashes JOIN recipe_kinds USING(target) WHERE at>=unixepoch()-2592000 GROUP BY kind,target) GROUP BY kind").all();
      report.observedHashes=db.prepare("SELECT client,count(*) n,count(distinct target) targets FROM verified_hashes GROUP BY client").all();
    }
    if(!has('counts'))return report;
    if(has('ready_plans'))
      report.proposals = { ...db.prepare("SELECT COALESCE(SUM(calls),0) calls,COUNT(*) distinctPlans,COALESCE(SUM(matched),0) assembledWithin30m FROM ready_plans").get() };
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='usage_daily'").get())
      report.dailyUTC = db.prepare("SELECT day, client, channel, checks, suggestions, subtasks, receipts, undos FROM usage_daily ORDER BY day,client,channel").all().map(r => ({...r}));
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='generic_advice'").get()) {
      for (const row of db.prepare("SELECT reason, COUNT(*) AS n FROM generic_advice WHERE reason IS NOT NULL GROUP BY reason").all())
        if (Object.hasOwn(report.genericSkips, row.reason)) report.genericSkips[row.reason] = row.n;
    }
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='literal_matches'").get()) {
      const hasReasons = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='outcomes'").get();
      const sql = hasReasons ? "SELECT COALESCE(reason,'unknown') AS reason, COUNT(*) AS n FROM literal_matches LEFT JOIN outcomes USING(key) WHERE matched=0 GROUP BY 1"
        : "SELECT 'unknown' AS reason, COUNT(*) AS n FROM literal_matches WHERE matched=0";
      for (const { reason, n } of db.prepare(sql).all())
        if (Object.hasOwn(report.unmatched, reason)) report.unmatched[reason] = n;
      report.literalPlans = { ...db.prepare("SELECT COUNT(*) suggested, COALESCE(SUM(matched),0) assembledWithin30m FROM literal_matches").get() };
    }
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='client_counts' AND type='table'").get())
      report.clients = db.prepare("SELECT client, checks, suggestions, receipts FROM client_counts ORDER BY client").all().map(row => ({ ...row }));
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='client_links' AND type='table'").get())
      report.literalLinks = db.prepare(`SELECT advisor, executor, count(*) AS plans FROM client_links
        WHERE executor IS NOT NULL GROUP BY advisor, executor ORDER BY advisor, executor`).all().map(row => ({ ...row }));
    const rows = db.prepare(`SELECT kind, CASE WHEN kind IN ('error','advice') THEN bucket ELSE '' END AS action,
      count(*) AS distinctKeys, sum(calls) AS calls, sum(proposals) AS proposals,
      sum(pending) AS pending, sum(learned) AS learned, sum(skipped) AS skipped,
      sum(candidates) AS candidates FROM counts GROUP BY kind, action`).all();
    for (const { kind, action, distinctKeys, calls, proposals, pending, learned, skipped, candidates } of rows) {
      if (kind === "autoHash") {
        report.autoHashes=Object.fromEntries(db.prepare("SELECT bucket,calls FROM counts WHERE kind='autoHash'").all().filter(r=>/^(compare|verify)-(codex|claude|hermes|unknown)$/.test(r.bucket)).map(r=>[r.bucket,r.calls]));
      }
      if (kind === "compare") report.comparisons = calls;
      if (kind === "generic") report.genericActivity = { calls, repeatsWithin30m: proposals };
      if (kind === "advice" && channels.includes(action))
        report.advice[action] = { checks: calls, detected: proposals, suggested: pending };
      if (kind === "route") report.route = { calls, uniqueBatches: distinctKeys, localProposals: proposals, pending };
      if (kind === "accept") report.accept = { calls, learned, skipped, candidates };
      if (kind === "apply" || kind === "undo") report[kind] = { calls, uniqueReceipts: distinctKeys };
      if (kind === "error" && Object.hasOwn(report.errors, action)) report.errors[action] = calls;
    }
    return report;
  } finally {
    db.close();
  }
}

// Only a verified digest and opaque identifiers survive the tool event.
export function hashHistory(directory,file,observation){
  let db;
  try{
    const path=join(directory,filename);
    if(!observation && !existsSync(path))return 0;
    if(observation)mkdirSync(directory,{recursive:true,mode:0o700});
    db=new DatabaseSync(path,{timeout:30,readOnly:!observation});
    if(observation){
      const {client,event,sha}=observation;
      if(!['codex','claude'].includes(client)||!event||!/^[a-f0-9]{64}$/.test(sha))return 0;
      db.exec("CREATE TABLE IF NOT EXISTS verified_hashes(event TEXT PRIMARY KEY, target TEXT, client TEXT, sha TEXT, at INTEGER)");
      db.prepare("INSERT OR IGNORE INTO verified_hashes VALUES(?,?,?,?,unixepoch())").run(digest(event),digest(file),client,digest(sha));
      db.exec("CREATE TABLE IF NOT EXISTS recipe_kinds(target TEXT PRIMARY KEY,kind TEXT)");
      db.prepare("INSERT OR IGNORE INTO recipe_kinds VALUES(?,?)").run(digest(file),observation.kind==='read'?'read':'sha256');
      db.exec("DELETE FROM verified_hashes WHERE at<unixepoch()-2592000");
    }
    return db.prepare("SELECT count(*) n FROM verified_hashes WHERE target=? AND at>=unixepoch()-2592000").get(digest(file)).n;
  }catch{return 0;}finally{db?.close();}
}

export function syntaxStatus(directory,id,binding){
  if(!/^[a-f0-9]{32}$/.test(id))return;
  let db;
  try{
    db=new DatabaseSync(join(directory,filename),{readOnly:true,timeout:300});
    return db.prepare('SELECT outcome FROM syntax_links WHERE id=? AND binding=?').get(id,binding)?.outcome;
  }catch{return;}finally{db?.close();}
}
// Read-only diagnosis of why a --query link cannot be claimed. Never grants a proof.
// Returns: no-catalog | unknown | stale | pending | running | cached | compiled | failed | unavailable
export function syntaxDiagnosis(directory,id,binding){
  if(!/^[a-f0-9]{32}$/.test(id))return 'unknown';
  const file=join(directory,filename);
  if(!existsSync(file))return 'no-catalog';
  let db;
  try{
    db=new DatabaseSync(file,{readOnly:true,timeout:300});
    const row=db.prepare('SELECT binding,outcome FROM syntax_links WHERE id=?').get(id);
    if(!row)return 'unknown';
    if(row.binding!==binding)return 'stale';
    return row.outcome??'pending';
  }catch{return 'unknown';}finally{db?.close();}
}
export function syntaxLink(directory,id,binding,executor,proof){
  if(!/^[a-f0-9]{32}$/.test(id))return false;
  const file=join(directory,filename);
  if(!existsSync(file))return false;
  let db;
  try{
    db=new DatabaseSync(file,{timeout:300});
    if(!proof)return db.prepare("UPDATE syntax_links SET outcome='running' WHERE id=? AND binding=? AND outcome IS NULL").run(id,binding).changes===1;
    const outcome=proof.unavailable?'unavailable':proof.reused?'cached':proof.syntaxOk?'compiled':'failed';
    const updated=db.prepare("UPDATE syntax_links SET executor=?,outcome=?,producer=? WHERE id=? AND binding=? AND outcome='running'")
      .run(executor,outcome,proof.producer??null,id,binding).changes===1;
    if(updated)try{recordSyntaxFiles(db,executor,proof);}catch{}
    return updated;
  }catch{return false;}finally{db?.close();}
}
