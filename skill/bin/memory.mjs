import { execFileSync } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { nativeUsage } from "./usage-native.mjs";

const VERSION = 1;
const CHECKPOINT_BUNDLE_VERSION = 2;
// Highest PRAGMA user_version this code understands (1 = optional sync-pilot tables beside the CLI tables).
const SCHEMA = 1;
const KINDS = ["decision", "test", "pending", "next", "reference"];
const STATES = {
  decision: ["approved", "proposed"], test: ["pass", "fail", "pending"],
  pending: ["open", "closed"], next: ["open", "closed"], reference: ["unverified"],
};
const KEY = /^[a-z0-9][a-z0-9._-]{0,95}$/;
const REV = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SECRET = /(?:\b(?:csk|sk|xox[baprs]|gh[pousr])[-_][a-z0-9_-]{12,}|\b(?:github_pat_|AKIA|AIza)[a-z0-9_-]{15,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:bearer|basic)\s+[a-z0-9._+/=-]{8,}|\b(?:password|passwd|senha|secret|token|cookie|(?:api[-_ ]?)?key|rcon)\s*["']?\s*[:=]\s*["']?\S+|https?:\/\/[^/\s]+:[^@\s]+@)/i;
const PRIVATE_PATH = /(?:[a-z]:[/\\][^\s"'<>]+|\\\\[^\\\s]+\\[^\s]+|(?:file:\/\/|~\/)[^\s]+|(?:^|[\s("'=])\/(?:[a-z_.-][a-z0-9_.-]*\/)+[^\s"'<>)]*)/gi;
const ANSI = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const SCOPE = /^[A-Za-z0-9][A-Za-z0-9/._-]{0,109}$/;

function fail(message) {
  throw new Error(message);
}

function text(value, name, max, optional = false) {
  if (optional && (value === "" || value === undefined)) return "";
  if (typeof value !== "string" || !value.trim() || value.length > max || ANSI.test(value) || SECRET.test(value)) {
    fail("Invalid or sensitive field: " + name);
  }
  return value.trim();
}

function key(value, name) {
  if (typeof value !== "string" || !KEY.test(value)) fail("Invalid identifier: " + name);
  return value;
}

function git(cwd, args) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

function location(cwd) {
  const common = git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const root = git(cwd, ["rev-parse", "--show-toplevel"]) || cwd;
  const real = realpathSync(common || root);
  return { root, locator: process.platform === "win32" ? real.toLowerCase() : real };
}

function dataHome() {
  return resolve(process.env.PATHOS_MEMORY_HOME || join(process.env.LOCALAPPDATA || homedir(), ".pathos", "memory"));
}

function open(create) {
  const home = dataHome();
  const filename = join(home, "state.sqlite");
  if (!create && !existsSync(filename)) return null;
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(filename);
  db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;");
  if (db.prepare("PRAGMA user_version").get().user_version > SCHEMA) {
    db.close();
    fail("This memory store uses a newer schema. Upgrade PATHOS before using it.");
  }
  if (create) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS projects (slug TEXT PRIMARY KEY, locator TEXT NOT NULL UNIQUE);" +
      "CREATE TABLE IF NOT EXISTS workspaces (locator TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(slug));" +
      "CREATE TABLE IF NOT EXISTS events (project TEXT NOT NULL REFERENCES projects(slug), revision TEXT NOT NULL," +
      " payload TEXT NOT NULL, PRIMARY KEY(project, revision));" +
      "CREATE TABLE IF NOT EXISTS usage (project TEXT NOT NULL REFERENCES projects(slug), mark TEXT NOT NULL," +
      " seq INTEGER PRIMARY KEY, payload TEXT NOT NULL);",
    );
  }
  return db;
}

function atomic(db, operation) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = operation();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function project(db, cwd) {
  if (!db) return null;
  const { locator } = location(cwd);
  const primary = db.prepare("SELECT slug FROM projects WHERE locator=?").get(locator)?.slug;
  if (primary) return primary;
  const aliases = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspaces'").get();
  return aliases ? db.prepare("SELECT project FROM workspaces WHERE locator=?").get(locator)?.project ?? null : null;
}

function input(file) {
  if (typeof file !== "string") fail("Specify a JSON input with --file <path> or --file -.");
  return JSON.parse(readFileSync(file === "-" ? 0 : file, "utf8").replace(/^\uFEFF/, ""));
}

function revision(value) {
  if (typeof value !== "string" || !REV.test(value)) fail("Invalid revision UUID.");
  return value;
}

function normalize(value, imported = false) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("Expected an event object.");
  const { kind, state } = value;
  if (!KINDS.includes(kind) || !STATES[kind].includes(state)) fail("Invalid event kind or state.");
  const evidence = value.evidence ?? {};
  const event = {
    id: key(value.id, "id"),
    kind, state,
    scope: text(value.scope ?? "project", "scope", 110),
    origin: key(value.origin, "origin"),
    title: text(value.title, "title", 170),
    detail: text(value.detail, "detail", 600, true),
    build: text(value.build, "build", 100, true),
    environment: text(value.environment, "environment", 100, true),
    evidence: {
      label: text(evidence.label, "evidence.label", 170, true),
      path: imported ? "" : text(evidence.path, "evidence.path", 900, true),
    },
    parents: [],
  };
  if (!SCOPE.test(event.scope) || event.scope.split("/").some((part) => ["", ".", ".."].includes(part))) fail("Invalid scope.");
  if (event.environment) key(event.environment, "environment");
  if (value.parents !== undefined) {
    if (!Array.isArray(value.parents) || value.parents.length > 128) fail("Invalid parents.");
    event.parents = [...new Set(value.parents.map(revision))].sort();
  }
  if (kind === "test" && (!event.environment || event.scope === "project")) {
    fail("Tests require a named scope and environment.");
  }
  if (kind === "test" && state !== "pending" && (!event.build || !event.detail || !event.evidence.label)) {
    fail("Completed tests require a build, observed result and evidence label.");
  }
  if (event.evidence.path && !event.evidence.label) fail("Evidence path requires a label.");
  if (value.checkpoint !== undefined) {
    const checkpoint = value.checkpoint;
    if (kind !== "next" || state !== "open" || event.scope === "project" || !checkpoint ||
        checkpoint.version !== 1 || typeof checkpoint !== "object" || Array.isArray(checkpoint)) {
      fail("Invalid checkpoint or missing mission scope.");
    }
    event.checkpoint = {
      version: 1,
      run: key(checkpoint.run, "run"),
      next: text(checkpoint.next, "next", 400),
    };
    if (checkpoint.proof !== undefined) {
      if (!event.environment || !event.build) fail("A checkpoint with proof requires its build and environment.");
      event.checkpoint.proof = revision(checkpoint.proof);
      event.checkpoint.ifUnavailable = text(checkpoint.ifUnavailable, "ifUnavailable", 400);
    }
  }
  const date = value.at ?? new Date().toISOString();
  if (typeof date !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(date) || !Number.isFinite(Date.parse(date))) {
    fail("Invalid event timestamp.");
  }
  return { ...event, revision: value.revision ? revision(value.revision) : randomUUID(), at: date };
}

const bucket = (e) => JSON.stringify(e.checkpoint ? [e.id, "checkpoint", e.scope] : [e.id, e.kind, e.scope, e.environment]);
const content = (e) => JSON.stringify([e.id, e.kind, e.state, e.scope, e.title, e.detail, e.build, e.environment, e.evidence, e.parents]);
const events = (db, slug) => db.prepare("SELECT payload FROM events WHERE project=? ORDER BY rowid").all(slug).map((row) => JSON.parse(row.payload));

function portableValue(value) {
  return value.replace(PRIVATE_PATH, " [local path]").trim();
}

function portable(event) {
  return {
    ...event, scope: portableValue(event.scope), title: portableValue(event.title), detail: portableValue(event.detail),
    build: portableValue(event.build), environment: portableValue(event.environment),
    evidence: { label: portableValue(event.evidence.label).trim(), path: "" },
    ...(event.checkpoint ? {
      checkpoint: {
        ...event.checkpoint,
        next: portableValue(event.checkpoint.next),
        ...(event.checkpoint.proof ? { ifUnavailable: portableValue(event.checkpoint.ifUnavailable) } : {}),
      },
    } : {}),
  };
}

function add(db, slug, event, existing, imported = false) {
  const sameId = existing.find((old) => old.revision === event.revision);
  if (sameId) {
    if (JSON.stringify(portable(sameId)) !== JSON.stringify(portable(event))) fail("Revision UUID already has different data.");
    return sameId;
  }
  for (const id of event.parents) {
    const old = existing.find((candidate) => candidate.revision === id);
    if (!old || bucket(old) !== bucket(event)) fail("Parent revision missing or belongs to another record scope.");
  }
  if (event.checkpoint?.proof) {
    const proof = existing.find((candidate) => candidate.revision === event.checkpoint.proof);
    if (!proof || proof.kind !== "test" || proof.state === "pending" || proof.scope !== event.scope ||
        proof.build !== event.build || proof.environment !== event.environment) {
      fail("Checkpoint proof must be a recorded test result for this mission, build and environment.");
    }
  }
  if (!imported && !event.checkpoint) {
    // Only a current head of the same record can absorb an identical write; a superseded match must not.
    const superseded = new Set(existing.flatMap((old) => old.parents));
    const matching = existing.find((old) => !superseded.has(old.revision) && bucket(old) === bucket(event) &&
      content(old) === content(event));
    if (matching) return matching;
  }
  db.prepare("INSERT INTO events VALUES (?, ?, ?)").run(slug, event.revision, JSON.stringify(event));
  existing.push(event);
  return event;
}

// Shared validation for the isolated sync pilot (pilot/sync). The CLI behaviour does not depend on these exports.
export { normalize, add, heads, bucket, portable, SCHEMA };

function heads(all) {
  const superseded = new Set(all.flatMap((event) => event.parents));
  const groups = new Map();
  for (const event of all) {
    if (superseded.has(event.revision)) continue;
    const name = bucket(event);
    const group = groups.get(name) ?? [];
    group.push(event);
    groups.set(name, group);
  }
  return [...groups.values()];
}

function evidenceStatus(e, cwd) {
  const path = e.evidence.path ? resolve(cwd, e.evidence.path) : "";
  if (!path || !existsSync(path)) return { status: "unavailable" };
  return { status: "available", path };
}

function proofFile(path) {
  try {
    return path && statSync(path, { throwIfNoEntry: false })?.isFile();
  } catch {
    return false;
  }
}

function resumeStage(groups, all, cwd, slug, scope, stage) {
  const mission = text(scope, "mission", 110);
  const id = key(stage, "stage");
  const group = groups.find(([event]) => event.checkpoint && event.scope === mission && event.id === id);
  const identity = { project: slug, mission, stage: id };
  if (!group) return { ...identity, status: "missing" };
  if (group.length > 1) {
    return { ...identity, status: "conflict", revisions: group.map(({ revision }) => revision) };
  }
  const [event] = group;
  const { checkpoint, revision, title, detail, build, environment, origin } = event;
  const result = { ...identity, status: "ready", revision, run: checkpoint.run, origin, title, detail, build, environment };
  if (!checkpoint.proof) return { ...result, next: checkpoint.next };

  const proof = all.find((candidate) => candidate.revision === checkpoint.proof);
  const proofHeads = groups.find(([candidate]) => bucket(candidate) === bucket(proof));
  const location = proof.evidence.path ? resolve(cwd, proof.evidence.path) : "";
  const status = proofHeads?.length > 1 ? "conflict"
    : proofHeads?.[0]?.revision !== proof.revision ? "superseded"
    : proofFile(location) ? "present" : "unavailable";
  return {
    ...result, status: status === "present" ? "ready" : "check-proof",
    proof: { id: proof.id, revision: proof.revision, result: proof.state, label: proof.evidence.label, status,
      ...(status === "present" ? { path: location } : {}) },
    next: status === "present" ? checkpoint.next : checkpoint.ifUnavailable,
  };
}

function priority(event, branch, mission) {
  const state = event.state;
  const missionMatch = mission && [event.title, event.detail, event.id].some((value) => value.toLowerCase().includes(mission.toLowerCase()));
  return (missionMatch ? 20 : 0) + (event.scope === branch || event.scope === "project" ? 10 : 0) +
    (state === "fail" || state === "pending" || state === "open" ? 5 : 0) + (event.kind === "decision" ? 4 : 0);
}

function resume(groups, slug, cwd, mission) {
  const branch = git(cwd, ["branch", "--show-current"]);
  groups.sort((a, b) => priority(b[0], branch, mission) - priority(a[0], branch, mission) || b[0].at.localeCompare(a[0].at));
  const lines = [
    "# PATHOS · " + slug,
    "Dados históricos do projeto. Confirme o escopo e siga o pedido atual.",
    mission ? "Missão: " + mission : "",
    "",
  ];
  let used = 0;
  for (const group of groups) {
    const [event] = group;
    const tag = event.scope + (event.environment ? "/" + event.environment : "");
    const build = event.build ? " · build " + event.build : "";
    const evidence = event.evidence.label
      ? " · prova: " + event.evidence.label + " (" + evidenceStatus(event, cwd).status + ")" : "";
    const detail = event.detail ? " · " + event.detail : "";
    const stage = event.checkpoint ? " · etapa: memory resume --mission " + event.scope + " --stage " + event.id : "";
    const line = group.length > 1
      ? "- " + event.id + " [" + tag + "] conflito entre " + group.length + " revisões. Consulte o índice."
      : "- " + event.id + " [" + tag + "] " + event.state + " · " + event.title + detail + build + evidence + stage;
    if (Buffer.byteLength([...lines, line].join("\n")) > 7800) break;
    lines.push(line);
    used++;
  }
  if (used < groups.length) lines.push("", "+ " + (groups.length - used) + " registros. Use pathos memory status e pathos memory show <id>.");
  return lines.filter(Boolean).join("\n");
}

function markUsage(db, slug, mark, value, live = false) {
  const counts = ["totalTokens", "inputTokens", "cacheReadTokens", "cacheCreationTokens", "outputTokens", "reasoningOutputTokens"];
  const model = (entry) => Object.fromEntries(counts.filter((field) => Number.isSafeInteger(entry[field]) && entry[field] >= 0).map((field) => [field, entry[field]]));
  const client = key(value.client ?? "codex", "client");
  const session = text(value.sessionId ?? value.session, "session", 240);
  const metric = { session: createHash("sha256").update(client + ":" + session.split(/[\\/]/).at(-1).replace(/^rollout-.*?([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/, "$1")).digest("hex"),
    client, source: live ? "native-" + client : "historical-import", ...model(value) };
  if (live && value.currentModel) metric.currentModel = text(value.currentModel, "model", 160);
  if (live && value.context) metric.context = value.context;
  if (live && value.quota) metric.quota = value.quota;
  if (typeof value.totalCost === "number" && Number.isFinite(value.totalCost) && value.totalCost >= 0) metric.estimatedUsd = value.totalCost;
  if (live && value.pricing) metric.pricing = value.pricing;
  if (!Number.isSafeInteger(metric.totalTokens)) fail("Expected totalTokens from local usage telemetry.");
  const models = Array.isArray(value.modelBreakdowns)
    ? value.modelBreakdowns.map((entry) => [entry.modelName, entry]) : Object.entries(value.models ?? {});
  metric.models = Object.fromEntries(models.map(([name, entry]) => [text(name, "model", 160), {
    ...model(entry), fallbackRate: entry.isFallback === true,
    ...(live && entry.tiers ? { tiers: entry.tiers, compactionTokens: entry.compactionTokens,
      estimatedUsd: entry.estimatedUsd } : {}),
  }]));
  const breakdown = Object.values(metric.models);
  for (const field of counts) {
    if (metric[field] === undefined && breakdown.length && breakdown.every((entry) => Number.isSafeInteger(entry[field]))) {
      metric[field] = breakdown.reduce((sum, entry) => sum + entry[field], 0);
    }
  }
  return atomic(db, () => {
    const history = db.prepare("SELECT payload FROM usage WHERE project=? ORDER BY seq DESC").all(slug).map((row) => JSON.parse(row.payload));
    const previous = history.find((entry) => entry.session === metric.session && entry.source === metric.source);
    const lastMark = db.prepare("SELECT payload FROM usage WHERE project=? AND mark=? ORDER BY seq DESC LIMIT 1").get(slug, mark);
    const { measuredAt: _, ...lastReading } = lastMark ? JSON.parse(lastMark.payload) : {};
    const same = JSON.stringify(lastReading) === JSON.stringify(metric);
    metric.measuredAt = same ? _ : new Date().toISOString();
    if (!same) db.prepare("INSERT INTO usage(project, mark, payload) VALUES (?, ?, ?)").run(slug, mark, JSON.stringify(metric));
    const counterReset = !!previous && metric.totalTokens < previous.totalTokens;
    const delta = {};
    for (const field of [...counts, "estimatedUsd"]) {
      if (field === "estimatedUsd" && (previous?.pricing?.catalog !== metric.pricing?.catalog ||
          previous?.pricing?.method !== metric.pricing?.method)) continue;
      if (previous && Number.isFinite(previous[field]) && Number.isFinite(metric[field]) && metric[field] >= previous[field]) {
        delta[field] = metric[field] - previous[field];
      }
    }
    return { mark, metric, delta: previous && !counterReset ? delta : null, counterReset, unchanged: !!same };
  });
}

// ---- Autoclear: advisory session rotation. Local table only; never an external action. ----
const ROTATION_VERSION = 1;
const ROTATION_CLIENTS = ["claude", "codex", "antigravity"];
const ROTATION_REASONS = ["stage-closed", "context-threshold", "context-ceiling"];
const LEAN_BYTES = 12000;
const POLICY_DEFAULTS = { thresholdRatio: 0.6, hardRatio: 0.85, handoffMaxAgeMinutes: 30, requestTtlHours: 12 };
const FALLBACK_CEILING = 200000;

function rotationTable(db) {
  db.exec("CREATE TABLE IF NOT EXISTS autoclear (project TEXT NOT NULL, seq INTEGER PRIMARY KEY," +
    " kind TEXT NOT NULL, payload TEXT NOT NULL)");
}

function rows(db, slug, kind) {
  return db.prepare("SELECT seq, payload FROM autoclear WHERE project=? AND kind=? ORDER BY seq").all(slug, kind)
    .map(({ seq, payload }) => ({ seq, ...JSON.parse(payload) }));
}

function insertRow(db, slug, kind, payload) {
  const { lastInsertRowid } = db.prepare("INSERT INTO autoclear (project, kind, payload) VALUES (?, ?, ?)")
    .run(slug, kind, JSON.stringify(payload));
  return Number(lastInsertRowid);
}

function rotationClient(value) {
  if (!ROTATION_CLIENTS.includes(value)) fail("Invalid client. Use claude, codex or antigravity.");
  return value;
}

export function sessionHash(client, session) {
  if (typeof session !== "string" || !session || session.length > 300) return "";
  return createHash("sha256").update(client + ":" + session).digest("hex").slice(0, 24);
}

function ratioValue(value, name) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0 || number >= 1) fail("Invalid ratio: " + name);
  return number;
}

function positive(value, name) {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) fail("Invalid number: " + name);
  return number;
}

export function rotationPolicy(stored = {}) {
  const policy = { ...POLICY_DEFAULTS, ...stored };
  if (policy.hardRatio < policy.thresholdRatio) policy.hardRatio = policy.thresholdRatio;
  return policy;
}

// Fixed event format: same keys, same order, for rotate-requested and rotated.
export function rotationEvent(type, fields) {
  if (!["rotate-requested", "rotated"].includes(type)) fail("Invalid rotation event.");
  if (!ROTATION_REASONS.includes(fields.reason)) fail("Invalid rotation reason.");
  const context = fields.context ?? {};
  return {
    type, version: ROTATION_VERSION, project: fields.project, client: fields.client, session: fields.session,
    previousSession: fields.previousSession ?? null, mission: fields.mission, stage: fields.stage,
    revision: fields.revision, reason: fields.reason,
    context: { inputTokens: context.inputTokens ?? null, ceilingTokens: context.ceilingTokens ?? null,
      ratio: context.ratio ?? null },
    gate: fields.gate ?? null, at: fields.at ?? new Date().toISOString(), advisory: true, externalAction: false,
  };
}

// Pure policy. stage = resumeStage(); closed = stage-closed signal for the current head.
export function rotationDecision({ policy, stage, client, closed, context, busy, newerInScope, now = Date.now() }) {
  const rules = rotationPolicy(policy);
  const ceiling = rules.ceilingTokens ?? context?.windowTokens ?? FALLBACK_CEILING;
  const input = Number.isFinite(context?.inputTokens) ? context.inputTokens : null;
  const ratio = input === null ? null : Math.round((input / ceiling) * 1000) / 1000;
  const measured = { inputTokens: input, ceilingTokens: ceiling, ratio };
  const reason = closed ? "stage-closed"
    : ratio !== null && ratio >= rules.hardRatio ? "context-ceiling"
    : ratio !== null && ratio >= rules.thresholdRatio ? "context-threshold" : null;
  const base = { mission: stage.mission, stage: stage.stage, revision: stage.revision ?? null, context: measured };
  if (!reason) return { ...base, action: "none", reason: ratio === null ? "context-unavailable" : "below-threshold" };

  const problems = [];
  if (stage.status !== "ready") problems.push("stage-" + stage.status);
  else {
    if (stage.origin !== client) problems.push("handoff-other-agent");
    if (now - Date.parse(stage.at) > rules.handoffMaxAgeMinutes * 60000) problems.push("handoff-stale");
    if (newerInScope) problems.push("records-after-handoff");
  }
  if (problems.length) return { ...base, action: "handoff", reason, problems };
  if (busy === true) return { ...base, action: "defer", reason, problems: ["operation-in-progress"] };
  return { ...base, action: "rotate", reason, ...(busy === undefined ? { activity: "unknown" } : {}) };
}

function stageAt(all, revisionId) {
  return all.find((event) => event.revision === revisionId)?.at;
}

function closedFor(db, slug, stage) {
  return Boolean(stage.revision) && rows(db, slug, "stage-closed")
    .some((row) => row.mission === stage.mission && row.stage === stage.stage && row.revision === stage.revision);
}

function pendingRequests(db, slug, client, ttlHours, now = Date.now()) {
  const done = new Set(rows(db, slug, "rotated").map((row) => row.request));
  return rows(db, slug, "rotate-requested").filter((row) => row.client === client && !done.has(row.seq) &&
    now - Date.parse(row.at) <= ttlHours * 3600000);
}

function binding(db, slug, client, session, claim) {
  const all = rows(db, slug, "binding").filter((row) => row.client === client && row.active !== false);
  const own = all.filter((row) => row.session === session);
  if (own.length) return own.at(-1);
  const open = all.filter((row) => !row.session);
  if (!claim || open.length !== 1 || !session) return null;
  const claimed = { ...open[0], session, claimedAt: new Date().toISOString() };
  db.prepare("UPDATE autoclear SET payload=? WHERE seq=?").run(JSON.stringify({ ...claimed, seq: undefined }), open[0].seq);
  return claimed;
}

export function leanResume({ slug, stage, request, client, pending = 1, requests = [] }) {
  const lines = ["# PATHOS · retomada pós-rotação · " + slug,
    "Dados históricos. A rotação é local e consultiva; ela não autoriza ação externa."];
  const reopen = (mission, id) => "Abra a etapa com: pathos memory resume --mission " + mission + " --stage " + id;
  if (pending > 1) {
    lines.push("Há " + pending + " pedidos de rotação pendentes para " + client + ". Sem próximo passo automático.",
      ...requests.map((row) => "- " + reopen(row.mission, row.stage)), "Escolha a etapa com o usuário.");
    return { text: lines.join("\n"), gate: "ambiguous" };
  }
  lines.push("Missão: " + request.mission + " · etapa: " + request.stage + " · motivo: " + request.reason);
  let gate = "pass";
  if (stage.status === "missing") gate = "stage-missing";
  else if (stage.status === "conflict") gate = "stage-conflict";
  else if (stage.revision !== request.revision) gate = "head-moved";
  else if (stage.origin !== request.client) gate = "other-agent";
  else if (stage.status !== "ready") gate = "proof-" + (stage.proof?.status ?? "unavailable");
  if (gate !== "pass") {
    lines.push("Gate não liberou o próximo passo (" + gate + "). Não continue a partir deste aviso.",
      reopen(request.mission, request.stage));
    return { text: lines.join("\n"), gate };
  }
  const detail = [stage.title, stage.detail].filter(Boolean).join(" · ");
  lines.push("Revisão: " + stage.revision + " · origem: " + stage.origin + " · run: " + stage.run,
    stage.build || stage.environment ? "Build: " + (stage.build || "-") + " · ambiente: " + (stage.environment || "-") : "",
    stage.proof ? "Prova: " + stage.proof.label + " (" + stage.proof.status + ")" : "",
    "Handoff: " + detail, "Próximo passo: " + stage.next,
    "Detalhes sob demanda: " + reopen(request.mission, request.stage).slice(19));
  let output = lines.filter(Boolean).join("\n");
  while (Buffer.byteLength(output) > LEAN_BYTES) output = output.slice(0, Math.floor(output.length * 0.9));
  return { text: output, gate };
}

function rotate(db, slug, cwd, sub, args) {
  rotationTable(db);
  const stored = rows(db, slug, "policy").at(-1)?.policy ?? {};
  const policy = rotationPolicy(stored);
  if (sub === "policy") {
    const changes = {};
    if (args.threshold !== undefined) changes.thresholdRatio = ratioValue(args.threshold, "threshold");
    if (args.hard !== undefined) changes.hardRatio = ratioValue(args.hard, "hard");
    if (args.ceiling !== undefined) changes.ceilingTokens = positive(args.ceiling, "ceiling");
    if (args["max-age"] !== undefined) changes.handoffMaxAgeMinutes = positive(args["max-age"], "max-age");
    if (args.ttl !== undefined) changes.requestTtlHours = positive(args.ttl, "ttl");
    if (!Object.keys(changes).length) return { project: slug, policy };
    const next = { ...stored, ...changes };
    insertRow(db, slug, "policy", { policy: next, at: new Date().toISOString() });
    return { project: slug, policy: rotationPolicy(next) };
  }
  if (sub === "status") return {
    project: slug, policy,
    bindings: rows(db, slug, "binding").filter((row) => row.active !== false)
      .map(({ client, mission, stage, session }) => ({ client, mission, stage, claimed: Boolean(session) })),
    pending: ROTATION_CLIENTS.flatMap((client) => pendingRequests(db, slug, client, policy.requestTtlHours)),
  };
  const all = events(db, slug);
  const groups = heads(all);
  const client = rotationClient(args.client);
  const session = sessionHash(client, args.session);
  if (sub === "watch" || sub === "close") {
    const mission = text(args.mission, "mission", 110);
    const stage = key(args.stage, "stage");
    if (sub === "watch") {
      for (const row of rows(db, slug, "binding")) {
        if (row.client === client && (row.session || "") === session && row.active !== false) {
          db.prepare("UPDATE autoclear SET payload=? WHERE seq=?")
            .run(JSON.stringify({ ...row, seq: undefined, active: false }), row.seq);
        }
      }
      insertRow(db, slug, "binding", { client, session, mission, stage, at: new Date().toISOString() });
      return { project: slug, client, mission, stage, claimed: Boolean(session) };
    }
    const head = resumeStage(groups, all, cwd, slug, mission, stage);
    if (head.status === "missing" || head.status === "conflict") fail("Close requires one current checkpoint for this stage.");
    insertRow(db, slug, "stage-closed", { client, mission, stage, revision: head.revision, at: new Date().toISOString() });
    return { project: slug, mission, stage, revision: head.revision, closed: true };
  }
  if (sub === "evaluate") {
    const bound = binding(db, slug, client, session, true);
    if (!bound) return { action: "none", reason: "unbound" };
    const stage = resumeStage(groups, all, cwd, slug, bound.mission, bound.stage);
    const headAt = stage.revision ? stageAt(all, stage.revision) : undefined;
    const newerInScope = Boolean(headAt) && all.some((event) => event.scope === bound.mission &&
      event.revision !== stage.revision && event.at > headAt && !event.checkpoint);
    let context = args.context;
    if (!context && args.transcript) {
      try { context = nativeUsage({ client, session: args.session, transcript: args.transcript })?.context; } catch { context = undefined; }
    }
    const decision = rotationDecision({ policy, stage: { ...stage, at: headAt }, client,
      closed: closedFor(db, slug, stage), context, busy: args.busy, newerInScope });
    if (decision.action === "none" || decision.action === "defer") return decision;
    const notices = rows(db, slug, "notice");
    const noticeKey = [session, decision.action, decision.revision, decision.reason].join("|");
    const first = !notices.some((row) => row.key === noticeKey);
    if (first) insertRow(db, slug, "notice", { key: noticeKey, at: new Date().toISOString() });
    if (decision.action === "rotate") {
      const existing = rows(db, slug, "rotate-requested").find((row) => row.session === session &&
        row.revision === decision.revision && row.reason === decision.reason);
      const event = existing ?? rotationEvent("rotate-requested", { project: slug, client, session,
        mission: decision.mission, stage: decision.stage, revision: decision.revision, reason: decision.reason,
        context: decision.context });
      if (!existing) insertRow(db, slug, "rotate-requested", event);
      return { ...decision, first, event: { ...event, seq: undefined } };
    }
    return { ...decision, first };
  }
  if (sub === "resume") {
    const source = args.source;
    if (client !== "antigravity" && !["clear", "startup"].includes(source)) return "";
    const pending = pendingRequests(db, slug, client, policy.requestTtlHours);
    if (!pending.length) return "";
    const request = pending.at(-1);
    const stage = resumeStage(groups, all, cwd, slug, request.mission, request.stage);
    const lean = leanResume({ slug, stage, request, client, pending: pending.length, requests: pending });
    for (const row of pending) {
      insertRow(db, slug, "rotated", { ...rotationEvent("rotated", { ...row, session,
        previousSession: row.session, gate: lean.gate, at: undefined }), request: row.seq });
    }
    return lean.text;
  }
  fail("Unknown rotate command.");
}

export function runMemory(args, cwd = process.cwd()) {
  const [, command, arg] = args._;
  if (!command || args.help) return (
    "pathos memory init <project> [--attach] | record --file <json|-> | checkpoint --file <json|->\n" +
    "pathos memory resume [--mission <text> [--stage <id>]] | status | show <id>\n" +
    "pathos memory rotate policy [--threshold 0.6 --hard 0.85 --ceiling <tokens> --max-age <min> --ttl <h>] | status\n" +
    "pathos memory rotate watch|close --client <c> --mission <text> --stage <id> [--session <id>]\n" +
    "pathos memory resolve <id> --keep <revision> --origin <client> | export [--out <json> --reviewed] | import --file <json>\n" +
    "pathos usage sample <milestone> [--client codex|claude|antigravity] [--session <id>] | mark <milestone> --file <json|-> | report | dashboard"
  );
  const db = open(command === "init" && args._[0] === "memory");
  try {
    if (command === "init") {
      const slug = key(arg, "project");
      const { root, locator } = location(cwd);
      return atomic(db, () => {
        const current = project(db, cwd);
        const existing = db.prepare("SELECT slug FROM projects WHERE slug=?").get(slug);
        if (current === slug) return { project: slug, existing: true };
        if (!current && existing && args.attach === true) {
          db.prepare("INSERT INTO workspaces VALUES (?, ?)").run(locator, slug);
          return { project: slug, attached: true };
        }
        if (current || existing || args.attach) {
          fail("This project ID or workspace is already registered.");
        }
        db.prepare("INSERT INTO projects VALUES (?, ?)").run(slug, locator);
        const docs = ["PATHOS.md", "docs/PATHOS.md", "docs/internal/PATHOS.md"];
        const original = docs.map((name) => join(root, name)).find((path) => existsSync(path) && statSync(path).isFile());
        if (original) add(db, slug, normalize({
          id: "existing-pathos", kind: "reference", state: "unverified", origin: "pathos",
          title: "Handoff anterior", detail: "Consulte as decisões antigas e confirme o estado atual.",
          evidence: { label: "PATHOS.md existente", path: original },
        }), []);
        return { project: slug, existing: false };
      });
    }
    const slug = project(db, cwd);
    if (!slug) return command === "resume" || (command === "rotate" && args.automatic) || (args._[0] === "usage" && command === "sample" && args.automatic) ? "" :
      fail("Project is not enrolled. Run pathos memory init <project>.");
    if (args._[0] === "usage") {
      if (command === "sample") return markUsage(db, slug, key(arg, "milestone"), nativeUsage(args), true);
      if (command === "mark") return markUsage(db, slug, key(arg, "milestone"), input(args.file));
      if (command === "report") return db.prepare("SELECT mark,payload FROM usage WHERE project=? ORDER BY seq").all(slug)
        .map(({ mark, payload }) => ({ mark, ...JSON.parse(payload) }));
      fail("Unknown usage command.");
    }
    if (command === "record" || command === "checkpoint") {
      const value = input(args.file);
      if (command === "checkpoint" && (!value || typeof value !== "object" || Array.isArray(value))) {
        fail("Provide one checkpoint object.");
      }
      const batch = Array.isArray(value) ? value : [value];
      if (!batch.length || batch.length > 200) fail("Record 1 to 200 events per batch.");
      const records = batch.map((entry) => {
        const record = normalize(command === "checkpoint" ? {
          ...entry, kind: "next", state: "open",
          checkpoint: { version: 1, run: entry.run, next: entry.next, proof: entry.proof, ifUnavailable: entry.ifUnavailable },
        } : entry);
        if (record.evidence.path) record.evidence.path = resolve(cwd, record.evidence.path);
        return record;
      });
      return atomic(db, () => {
        const all = events(db, slug);
        const saved = records.map((record) => add(db, slug, record, all));
        if (command === "checkpoint" && value.stageClosed === true) {
          // Completed-stage signal: ties closure to this exact head revision.
          rotationTable(db);
          insertRow(db, slug, "stage-closed", { client: saved[0].origin, mission: saved[0].scope, stage: saved[0].id,
            revision: saved[0].revision, at: saved[0].at });
          return { ...saved[0], stageClosed: true };
        }
        return Array.isArray(value) ? saved : saved[0];
      });
    }
    if (command === "resolve") return atomic(db, () => {
      const all = events(db, slug);
      const group = heads(all).find((items) => items.some((event) => event.id === arg && event.revision === args.keep));
      if (!group || group.length < 2) fail("Select a current revision of a conflicting record.");
      const selected = group.find((event) => event.revision === args.keep);
      return add(db, slug, normalize({
        ...selected, revision: undefined, at: undefined, origin: args.origin, parents: group.map((event) => event.revision),
      }), all);
    });
    if (command === "import") {
      const bundle = input(args.file);
      if (![VERSION, CHECKPOINT_BUNDLE_VERSION].includes(bundle?.version) || bundle.project !== slug ||
          !Array.isArray(bundle.events) || bundle.events.length > 10000) {
        fail("Bundle schema or project does not match.");
      }
      const incoming = bundle.events.map((event) => {
        if (!event?.revision || !event.at) fail("Bundle events require a revision and timestamp.");
        if (event.checkpoint !== undefined && bundle.version !== CHECKPOINT_BUNDLE_VERSION) {
          fail("A checkpoint requires a version 2 bundle.");
        }
        return normalize(event, true);
      });
      return atomic(db, () => {
        const all = events(db, slug);
        const initial = all.length;
        for (const event of incoming) add(db, slug, event, all, true);
        return { project: slug, added: all.length - initial };
      });
    }

    if (command === "rotate") return atomic(db, () => rotate(db, slug, cwd, arg, args));
    const all = events(db, slug);
    const groups = heads(all);
    if (command === "resume") return args.stage === undefined
      ? resume(groups, slug, cwd, text(args.mission, "mission", 200, true))
      : resumeStage(groups, all, cwd, slug, args.mission, args.stage);
    if (command === "show") return all.filter((event) => event.id === arg).map((event) => ({
      ...event, evidence: { label: event.evidence.label, ...evidenceStatus(event, cwd) },
    }));
    if (command === "status") return {
      project: slug, records: groups.map((group) => ({
        id: group[0].id, scope: group[0].scope, environment: group[0].environment,
        ...(group[0].checkpoint ? { checkpoint: true } : {}),
        conflict: group.length > 1, revisions: group.map(({ revision, state, title }) => ({ revision, state, title })),
      })),
    };
    if (command === "export") {
      const version = all.some((event) => event.checkpoint) ? CHECKPOINT_BUNDLE_VERSION : VERSION;
      const bundle = { version, project: slug, events: all.map(portable) };
      if (args.out) {
        if (args.reviewed !== true || typeof args.out !== "string") fail("Review the export preview before using --out <path> --reviewed.");
        writeFileSync(args.out, JSON.stringify(bundle, null, 2) + "\n", { flag: "wx", mode: 0o600 });
        return { project: slug, exported: bundle.events.length };
      }
      return bundle;
    }
    fail("Unknown memory command.");
  } finally {
    db?.close();
  }
}

// Per-client translation of a rotation decision for Stop/SubagentStop (inventory: autoclear/inventario-hooks.md).
export function rotationHookOutput(client, event, decision, payload = {}) {
  const idle = client === "antigravity" ? { decision: "stop" } : null;
  if (!decision || !["rotate", "handoff"].includes(decision.action)) return idle;
  const where = decision.mission + " / " + decision.stage;
  const percent = decision.context?.ratio == null ? "" : ", contexto " + Math.round(decision.context.ratio * 100) + "%";
  const subagent = event === "SubagentStop";
  const user = decision.action === "rotate"
    ? "PATHOS: a etapa " + where + " pode ser rotacionada (" + decision.reason + percent + "). Handoff gravado em " +
      decision.revision + ". Rode /clear ou abra uma nova conversa; a retomada enxuta entra no início."
    : "PATHOS: rotação pedida (" + decision.reason + percent + "), mas o handoff de " + where +
      " não está pronto (" + decision.problems.join(", ") + ").";
  const agent = subagent
    ? (decision.action === "rotate"
      ? "PATHOS: termine com o relatório final contendo a linha 'rotacionar " + decision.mission + " " + decision.stage +
        " " + decision.revision + "'. O agente pai reabre com pathos memory resume --mission " + decision.mission +
        " --stage " + decision.stage + "."
      : "PATHOS: antes de entregar, grave o checkpoint da etapa " + where + " (pathos memory checkpoint) e inclua no relatório 'rotacionar " +
        decision.mission + " " + decision.stage + "'.")
    : (decision.action === "rotate"
      ? "PATHOS: o handoff de " + where + " está gravado. Não comece trabalho novo; avise o usuário que a sessão pode ser limpa (/clear) e encerre."
      : "PATHOS: grave agora o checkpoint de " + where + " com pathos memory checkpoint (handoff completo, próximo passo e prova) e encerre o turno. Problemas: " +
        decision.problems.join(", ") + ".");
  const nudge = decision.first !== false && payload.stop_hook_active !== true;
  if (client === "claude") {
    if (subagent) return nudge ? { decision: "block", reason: agent } : null;
    return nudge ? { systemMessage: user, hookSpecificOutput: { hookEventName: event, additionalContext: agent } }
      : { systemMessage: user };
  }
  if (client === "codex") {
    return nudge ? { systemMessage: user, decision: "block", reason: agent } : { systemMessage: user };
  }
  return nudge && payload.continuationActive !== true ? { decision: "continue", reason: user + "\n" + agent } : idle;
}

export function activityBusy(client, payload = {}) {
  if (client === "claude") return Array.isArray(payload.background_tasks) ? payload.background_tasks.length > 0 : undefined;
  if (client === "antigravity") {
    if (payload.continuationActive === true || payload.fullyIdle === false) return true;
    return payload.fullyIdle === true ? false : undefined;
  }
  return undefined;
}
