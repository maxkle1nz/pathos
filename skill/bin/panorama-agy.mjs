import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function expandHome(rawPath, homeDir = homedir()) {
  if (typeof rawPath !== "string") return "";
  const trimmed = rawPath.trim();
  if (!trimmed) return "";
  if (trimmed === "~") return homeDir;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return join(homeDir, trimmed.slice(2));
  }
  return trimmed;
}

export function resolveAgyLedgerPath({ env = process.env, homeDir = homedir() } = {}) {
  const configured = expandHome(env?.AGY_LEDGER, homeDir);
  if (configured) return resolve(configured);
  return join(homeDir, ".agy", "ledger.jsonl");
}

export function resolveAgyHome({ env = process.env, homeDir = homedir() } = {}) {
  const configured = expandHome(env?.AGY_BRIDGE_HOME, homeDir);
  if (configured) return resolve(configured);
  return join(homeDir, ".gemini", "antigravity");
}

function ledgerFlags(entry) {
  const flags = [];
  if (entry.adopted) flags.push("adopted");
  if (entry.kept) flags.push("kept");
  if (entry.deleted) flags.push("deleted");
  if (entry.reconciled) flags.push("reconciled");
  if (
    !entry.deleted &&
    !entry.adopted &&
    (entry.verified === false || entry.event === "dispatched")
  ) {
    flags.push("unverified");
  }
  return flags;
}

export function foldAgyLedger(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) return [];
  const folded = new Map();
  const anon = [];

  for (const rawLine of rawText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    let obj;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) continue;

    const cid = typeof obj.conversationId === "string" ? obj.conversationId : "";
    if (!cid) {
      anon.push({ ...obj });
      continue;
    }

    let cur = folded.get(cid);
    const ev = obj.event;
    if (!cur) {
      cur = { ...obj };
      folded.set(cid, cur);
    } else {
      if (ev === "dispatched" || !("event" in obj)) {
        for (const [k, v] of Object.entries(obj)) {
          if (k === "ts" && cur.ts) continue;
          if (v !== null && v !== undefined) cur[k] = v;
          else if (!(k in cur)) cur[k] = v;
        }
      } else {
        if (obj.ran_model !== null && obj.ran_model !== undefined) {
          cur.ran_model = obj.ran_model;
        }
        for (const k of ["requested_model", "planned_model", "title", "project"]) {
          if (obj[k] && !cur[k]) cur[k] = obj[k];
        }
        if (obj.max_invocations !== null && obj.max_invocations !== undefined && cur.max_invocations == null) {
          cur.max_invocations = obj.max_invocations;
        }
        if (ev && ev !== "kept" && ev !== "unkept") {
          cur.event = ev;
        }
      }
      if (obj.adopted) cur.adopted = true;
    }

    if (ev === "verified") cur.verified = true;
    else if (ev === "unverified") cur.verified = false;
    else if (ev === "kept") {
      cur.kept = true;
      cur.keep_reason = String(obj.reason ?? "");
    } else if (ev === "unkept") {
      cur.kept = false;
      cur.keep_reason = "";
    }
    if (obj.deleted || ev === "deleted" || ev === "reconciled") {
      cur.deleted = true;
    }
    if (obj.reconciled || ev === "reconciled") {
      cur.deleted = true;
      cur.reconciled = true;
    }
  }

  return [...folded.values(), ...anon].map((entry) => {
    const flags = ledgerFlags(entry);
    return {
      ...entry,
      flags,
      status: flags.join(",") || "active",
    };
  });
}

export function pickLatestAgyLedgerEntry(entries) {
  if (!Array.isArray(entries)) return null;
  return entries.reduce((best, cur) => {
    if (!cur?.ts) return best;
    const flags = Array.isArray(cur.flags) ? cur.flags : [];
    if (cur.deleted || cur.reconciled || flags.includes("deleted") || flags.includes("reconciled")) {
      return best;
    }
    const curMs = Date.parse(cur.ts);
    if (!Number.isFinite(curMs)) return best;
    if (!best) return cur;
    return curMs >= Date.parse(best.ts) ? cur : best;
  }, null);
}

export function readAgyTranscriptTailMeta(transcriptPath) {
  if (typeof transcriptPath !== "string" || !transcriptPath.trim()) return null;
  let fd;
  try {
    fd = openSync(transcriptPath, "r");
    const stat = fstatSync(fd);
    const maxBytes = 16 * 1024;
    const length = Math.min(stat.size, maxBytes);
    const offset = Math.max(0, stat.size - length);
    const buf = Buffer.alloc(length);
    if (length > 0) readSync(fd, buf, 0, length, offset);
    const lines = buf.toString("utf8").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    let lastEntry = null;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        lastEntry = JSON.parse(lines[i]);
        break;
      } catch {
        // Linha inicial parcial ou malformada: tenta anterior.
      }
    }
    return {
      at: typeof lastEntry?.created_at === "string" ? lastEntry.created_at : null,
      mtimeMs: Number.isFinite(stat.mtimeMs) ? stat.mtimeMs : null,
      lastStep: lastEntry
        ? {
            step_index: lastEntry.step_index,
            type: lastEntry.type,
            status: lastEntry.status,
            hasToolCalls: Array.isArray(lastEntry.tool_calls) && lastEntry.tool_calls.length > 0,
          }
        : null,
    };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function readAgyDaemonStatus(agyHome) {
  const daemonDir = join(agyHome, "daemon");
  const convDir = join(agyHome, "conversations");

  let convCount = null;
  try {
    if (existsSync(convDir)) {
      convCount = readdirSync(convDir, { withFileTypes: true }).filter(
        (d) => d.isFile() && d.name.endsWith(".db")
      ).length;
    }
  } catch {
    convCount = null;
  }

  let hubFiles = [];
  try {
    if (existsSync(daemonDir)) {
      hubFiles = readdirSync(daemonDir, { withFileTypes: true })
        .filter((d) => d.isFile() && /^hub_.*\.json$/.test(d.name))
        .map((d) => join(daemonDir, d.name));
    }
  } catch {
    hubFiles = [];
  }

  let liveDaemon = null;
  let sawValidHub = false;
  for (const filePath of hubFiles) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8"));
      if (!parsed || typeof parsed !== "object") continue;
      const pid = Number(parsed.pid);
      if (!Number.isInteger(pid) || pid <= 0) continue;
      sawValidHub = true;
      if (isPidAlive(pid)) {
        const mtimeMs = statSync(filePath).mtimeMs;
        if (!liveDaemon || mtimeMs >= liveDaemon.mtimeMs) {
          liveDaemon = {
            pid,
            version: typeof parsed.lsVersion === "string" ? parsed.lsVersion : "",
            mtimeMs,
          };
        }
      }
    } catch {
      // Ignora arquivo hub corrompido ou transitório.
    }
  }

  if (liveDaemon) {
    return {
      daemonUp: true,
      daemonInfo: liveDaemon.version
        ? `pid ${liveDaemon.pid}, v${liveDaemon.version}`
        : `pid ${liveDaemon.pid}`,
      conversations: convCount !== null ? `${convCount} readable` : "",
    };
  }

  if (sawValidHub) {
    return {
      daemonUp: false,
      daemonInfo: "",
      conversations: convCount !== null ? `${convCount} readable` : "",
    };
  }

  if (convCount !== null && convCount > 0) {
    return {
      daemonUp: null,
      daemonInfo: "",
      conversations: `${convCount} readable`,
    };
  }

  return null;
}

function readAgyStepsRo(dbPath, limit = 20) {
  if (!existsSync(dbPath)) return { steps: null, total: null, error: null };
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare("SELECT idx, step_type, status FROM steps ORDER BY idx DESC LIMIT ?")
      .all(limit);
    const countRow = db.prepare("SELECT COUNT(*) AS cnt FROM steps").get();
    return {
      steps: rows
        .map((r) => ({ idx: r.idx, step_type: r.step_type, status: r.status }))
        .reverse(),
      total: Number(countRow?.cnt ?? rows.length),
      error: null,
    };
  } catch (err) {
    return {
      steps: null,
      total: null,
      error: err?.message ? `sqlite: ${err.message}` : "sqlite-indisponivel",
    };
  } finally {
    if (db) {
      try { db.close(); } catch {}
    }
  }
}

function readAgyArtifacts(brainDir) {
  if (!existsSync(brainDir)) return [];
  const out = [];
  let entries;
  try {
    entries = readdirSync(brainDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith(".") || entry.name.endsWith(".metadata.json")) {
      continue;
    }
    let meta = {};
    const metaPath = join(brainDir, `${entry.name}.metadata.json`);
    if (existsSync(metaPath)) {
      try {
        meta = JSON.parse(readFileSync(metaPath, "utf8")) ?? {};
      } catch {
        meta = {};
      }
    }
    out.push({
      name: entry.name,
      summary: typeof meta.summary === "string" ? meta.summary : "",
      updated: typeof meta.updatedAt === "string" ? meta.updatedAt : "",
      userFacing: meta.userFacing ?? null,
    });
  }
  return out;
}

/**
 * Leitura direta e leve (< 10 ms) do estado do Antigravity sem spawnar Python ou PowerShell.
 */
export function readAgyFastState(options = {}) {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? homedir();
  const ledgerPath = options.ledgerPath ? resolve(options.ledgerPath) : resolveAgyLedgerPath({ env, homeDir });
  const agyHome = options.agyHome ? resolve(options.agyHome) : resolveAgyHome({ env, homeDir });
  const stepLimit = Number.isInteger(options.stepLimit) && options.stepLimit > 0 ? options.stepLimit : 20;

  const status = readAgyDaemonStatus(agyHome);

  let ledger = null;
  let ledgerFailed = false;
  if (existsSync(ledgerPath)) {
    try {
      const rawText = readFileSync(ledgerPath, "utf8");
      ledger = foldAgyLedger(rawText);
    } catch {
      ledger = null;
      ledgerFailed = true;
    }
  }

  const chosen = pickLatestAgyLedgerEntry(ledger);
  let show = null;
  let transcriptMeta = null;
  let showError = null;

  if (chosen?.conversationId && UUID_RE.test(String(chosen.conversationId))) {
    const cid = String(chosen.conversationId);
    const dbPath = join(agyHome, "conversations", `${cid}.db`);
    const brainDir = join(agyHome, "brain", cid);
    const transcriptPath = join(brainDir, ".system_generated", "logs", "transcript.jsonl");
    const dbRes = readAgyStepsRo(dbPath, stepLimit);
    const artifacts = readAgyArtifacts(brainDir);
    const hasTranscript = existsSync(transcriptPath);
    if (hasTranscript) {
      transcriptMeta = readAgyTranscriptTailMeta(transcriptPath);
    }

    if (dbRes.error && !hasTranscript && artifacts.length === 0) {
      showError = "indisponível";
    } else if (dbRes.steps || hasTranscript || artifacts.length > 0) {
      show = {
        conversationId: cid,
        ran_models: chosen.ran_model ? [{ model: chosen.ran_model, displayName: chosen.ran_model }] : [],
        brain_dir: brainDir,
        artifacts,
        total_steps: dbRes.total,
        steps: dbRes.steps ?? [],
        transcript: hasTranscript ? transcriptPath : null,
      };
      if (dbRes.error && (!dbRes.steps || dbRes.steps.length === 0)) {
        showError = "indisponível";
      }
    }
  }

  const error =
    status === null && ledger === null
      ? ledgerFailed
        ? "indisponível"
        : null
      : null;

  return {
    status,
    ledger,
    chosen,
    show,
    transcriptMeta,
    showError,
    error,
  };
}
