import {DatabaseSync} from "node:sqlite";
import {createHash} from "node:crypto";
import {mkdirSync,realpathSync,existsSync} from "node:fs";
import {join} from "node:path";
const hash=x=>createHash("sha256").update(x).digest("hex");
export function registered(home,slug) {
  if (!/^[a-z0-9][a-z0-9_-]{0,95}$/i.test(slug)) return false;
  const file=join(home,"state.sqlite");
  if (!existsSync(file)) return false;
  const db=new DatabaseSync(file,{readOnly:true});
  try {
    db.exec("PRAGMA trusted_schema=OFF");
    return !!db.prepare("SELECT 1 FROM projects WHERE slug=?").get(slug);
  } catch {return false;} finally {db.close();}
}

export function readerHome(home,origin) {
  if(!["work","lab","proof"].includes(origin))throw Error("Unknown read origin");
  return join(home,"n1nd-read-v2",origin);
}
export function readStats(home) {
  const file=join(readerHome(home,"work"),"n1nd-reads.sqlite");
  // The previous aggregate did not carry an origin. Never infer one from the current caller.
  const legacy=existsSync(join(home,"n1nd-reads.sqlite"))?{legacySharedReadsExcluded:true}:{};
  if (!existsSync(file)) return {...legacy,sharedReads:[]};
  const db=new DatabaseSync(file,{readOnly:true,timeout:500});
  try {
    const rows=db.prepare("SELECT client,calls,hits,crossClient,sourceBytes,responseBytes FROM totals").all();
    return {...legacy,sharedReads:rows};
  } finally {db.close();}
}

// Only offsets and digests persist. Read the local file again before trusting an index.
export function lookup(home,root,client,bytes,sha,query,enabled,project="local") {
  if (!query || query.length>160 || /[\r\n\0]/.test(query) || bytes.includes(0)) throw Error("Expected UTF-8 text and one literal query");
  const text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
  const key=hash(JSON.stringify([realpathSync(root),sha,query]));
  let db;
  try {
    if (enabled) {
      mkdirSync(home,{recursive:true,mode:0o700});
      db=new DatabaseSync(join(home,"n1nd-reads.sqlite"),{timeout:1200});
      db.exec("PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS spans(k TEXT PRIMARY KEY, offsets TEXT, owner TEXT); CREATE TABLE IF NOT EXISTS totals(client TEXT PRIMARY KEY,calls INTEGER,hits INTEGER,crossClient INTEGER,sourceBytes INTEGER,responseBytes INTEGER)");
    }
    const bucket=Math.floor(Math.log2(Math.max(1,bytes.length)));
    db?.exec("CREATE TABLE IF NOT EXISTS read_cost(project TEXT,client TEXT,bucket INTEGER,calls INTEGER,hits INTEGER,probes INTEGER,scanMs REAL,indexMs REAL,bypassed INTEGER,PRIMARY KEY(project,client,bucket))");
    const stat=db?.prepare("SELECT * FROM read_cost WHERE project=? AND client=? AND bucket=?").get(project,client,bucket);
    const bypass=stat?.probes>=3 && stat.indexMs>=stat.scanMs && stat.calls%16!==0;
    const start=performance.now();
    const row=bypass?null:db?.prepare("SELECT offsets,owner FROM spans WHERE k=?").get(key);
    const cached=row?JSON.parse(row.offsets):null;
    const elapsed=performance.now()-start;
    const probe=!!row && (!stat || stat.probes<3 || stat.calls%16===0);
    const offsets=[];
    const scanStart=performance.now();
    if (!row || probe) {
      let i=0,n=1;
      while (i<text.length && offsets.length<41) {
        let end=text.indexOf("\n",i);
        if (end<0) end=text.length;
        if (text.slice(i,end).includes(query)) offsets.push([n,i,end]);
        i=end+1;n++;
      }
    } else offsets.push(...cached);
    const scanMs=performance.now()-scanStart;
    if (probe && JSON.stringify(offsets)!==JSON.stringify(cached)) throw Error("Invalid cached offsets");
    db?.prepare(`INSERT INTO read_cost VALUES(?,?,?,1,?,?,?,?,?)
      ON CONFLICT(project,client,bucket) DO UPDATE SET calls=calls+1,hits=hits+excluded.hits,
      probes=probes+excluded.probes,scanMs=scanMs+excluded.scanMs,indexMs=indexMs+excluded.indexMs,
      bypassed=bypassed+excluded.bypassed`).run(project,client,bucket,+!!row,+probe,probe?scanMs:0,probe?elapsed:0,+bypass);
    if (!row && !bypass) {
      db?.prepare("INSERT INTO spans VALUES(?,?,?)").run(key,JSON.stringify(offsets),client);
      db?.exec("DELETE FROM spans WHERE rowid <= (SELECT max(rowid)-4096 FROM spans)");
    }
    const matches=[];
    let size=0;
    for (const [n,i,end] of offsets.slice(0,40)) {
      const line=text.slice(i,end).replace(/\r$/,"");
      if (!line.includes(query)) throw Error("Invalid cached span");
      if ((size+=Buffer.byteLength(line))>16384) break;
      matches.push([n,line]);
    }
    const crossClient=!!row && row.owner!==client && ![row.owner,client].includes("unknown");
    const result={sha256:sha,hit:!!row,crossClient,matches,truncated:matches.length<offsets.length};
    db?.prepare("INSERT INTO totals VALUES(?,1,?,?,?,?) ON CONFLICT(client) DO UPDATE SET calls=calls+1,hits=hits+excluded.hits,crossClient=crossClient+excluded.crossClient,sourceBytes=sourceBytes+excluded.sourceBytes,responseBytes=responseBytes+excluded.responseBytes").run(client,+!!row,+crossClient,bytes.length,Buffer.byteLength(JSON.stringify(result))+1);
    db?.exec("COMMIT");
    return result;
  } finally {db?.close();}
}
