// Only an explicit local enable may grant write access. A checked-in manifest
// alone must never authorize a hook to write to a checkout.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { setTimeout as pause } from "node:timers/promises";
import { dirname, isAbsolute, join, parse, resolve, sep } from "node:path";
import { worktreeFamily } from "./janitor-worktree.mjs";
import { decide, usage as decisionUsage } from "./janitor-decision.mjs";

const usage = "pathos janitor [check|enable|status|apply|auto|watch|restore|disable|index|catalog <enable|status|refresh|watch|disable>] [--json]";
const hash = data => createHash("sha256").update(data).digest("hex");
const stat = path => lstatSync(path, { throwIfNoEntry: false });
const manifest = ".pathos/janitor.json";
const maxBytes = 8 * 1024 * 1024;

function regular(path, limit) {
  const s = stat(path);
  if (!s?.isFile() || s.nlink !== 1 || s.size > limit) throw Error("Unsafe, missing or oversized file: " + path);
  return s;
}

function safeDir(dir, create = false) {
  let cursor = parse(dir).root;
  for (const part of dir.slice(cursor.length).split(sep).filter(Boolean)) {
    cursor = join(cursor, part);
    if (create && !stat(cursor)) {
      try { mkdirSync(cursor, { mode: 0o700 }); }
      catch (err) { if (err.code !== "EEXIST") throw err; }
    }
    if (!stat(cursor)?.isDirectory()) throw Error("Unsafe directory: " + cursor);
  }
  return dir;
}

function home(root) {
  const base = process.env.PATHOS_JANITOR_HOME || join(homedir(), ".pathos", "janitor");
  if (!isAbsolute(base)) throw Error("PATHOS_JANITOR_HOME must be absolute");
  return join(resolve(base), hash(root));
}

function localFile(root, name, limit = maxBytes) {
  if (typeof name !== "string" || isAbsolute(name) || name.includes(":") ||
      name.split(/[\\/]/).some(p => !p || p === "." || p === ".." || /[ .]$/.test(p))) {
    throw Error("Unsafe Janitor path");
  }
  const path = join(root, name);
  safeDir(dirname(path));
  regular(path, limit);
  return path;
}

function readConfig(root) {
  return readFileSync(localFile(root, manifest, 256 * 1024));
}

function loadState(root, dir) {
  const path = join(dir, "state.json");
  if (!stat(path)) return null;
  safeDir(dir);
  regular(path, maxBytes);
  const state = JSON.parse(readFileSync(path, "utf8"));
  if (state.root !== root || state.version !== 1) throw Error("Wrong Janitor root or state version");
  return state;
}

// Local opt-outs and explicit grants always win. Never follow a chain of grants.
// A receiver remembers its grantor, not an independent copy of the permission.
function effectiveState(root, dir) {
  const saved = loadState(root, dir);
  if (saved && (!saved.enabled || !saved.inheritedFrom)) return saved;
  if (!stat(join(root, ".git"))?.isFile() || !stat(join(root, manifest))) return null;
  const family = worktreeFamily(root);
  if (!family || family.main === root) return null;
  const digest = hash(readConfig(root));
  if (saved && saved.digest !== digest) return null;
  for (const candidate of family.members) {
    if (candidate === root || (saved && saved.inheritedFrom !== candidate)) continue;
    let source;
    try { source = loadState(candidate, home(candidate)); }
    catch { continue; }
    if (!source?.enabled || source.inheritedFrom || source.digest !== digest) continue;
    try { if (hash(readConfig(candidate)) !== digest) continue; }
    catch { continue; }
    const state = saved ?? { version: 1, root, digest, enabled: true, inheritedFrom: candidate,
      blocks: source.blocks, review: source.review, semantic: source.semantic, hooks: [],
      systemMap: source.systemMap, initial: true };
    return { ...state, quotaKey: source.quotaKey, allowCerebras: source.allowCerebras === true,
      diffReview: source.diffReview?.enabled ? (state.diffReview ?? {
        enabled: true, base: source.diffReview.base, signature: source.diffReview.signature,
      }) : undefined };
  }
  return null;
}

export function inheritedReceiptValid(root, source) {
  const current = effectiveState(root, home(root));
  return Boolean(current?.enabled && current.inheritedFrom === source);
}

function guardGrant(root, state) {
  assertAuthorized(root, state.digest);
  if (!state.inheritedFrom) return;
  const now = effectiveState(root, home(root));
  if (!now?.enabled || now.inheritedFrom !== state.inheritedFrom || now.digest !== state.digest ||
      now.allowCerebras !== state.allowCerebras || now.quotaKey !== state.quotaKey ||
      Boolean(now.diffReview?.enabled) !== Boolean(state.diffReview?.enabled)) {
    throw Error("JANITOR worktree authorization changed");
  }
}

// The generated map varies by branch. Accept a different starting region only
// when it matches the committed version in this checkout, never a dirty edit.
async function branchBaseline(root, state, config) {
  if (!state?.initial) return state;
  const { git } = await import("./janitor-map-git.mjs");
  if (config.systemMap && state.systemMap) {
    const { fingerprint } = await import("./janitor-map.mjs");
    const target = config.systemMap.target;
    const text = readFileSync(localFile(root, target), "utf8");
    const actual = fingerprint(text);
    if (actual !== state.systemMap.fingerprint) {
      const committed = git(root, ["cat-file", "blob", "HEAD:" + target]);
      if (fingerprint(text.replace(/\r\n/g, "\n")) !== fingerprint(committed.replace(/\r\n/g, "\n"))) throw Error("Manual change in managed System Map units");
    }
    state.systemMap = { fingerprint: actual };
  }
  if (state.diffReview?.base) {
    const base = state.diffReview.base;
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(base)) throw Error("Invalid inherited Git base");
    state.diffReview.base = git(root, ["merge-base", base, "HEAD"]).trim();
  }
  return state;
}

function publish(path, bytes, mode = 0o600) {
  const temp = path + "." + randomUUID() + ".tmp";
  writeFileSync(temp, bytes, { mode, flag: "wx", flush: true });
  try { renameSync(temp, path); }
  catch (error) { unlinkSync(temp); throw error; }
}

function save(dir, state) {
  publish(join(safeDir(dir), "state.json"), JSON.stringify(state));
}

// Keep only the latest successful event per pair in the existing private state.
// Never serialize an event payload, a filename, a session id or a profile name.
const hookPairs = [
  ["pathos", "MissionDone"], ["pathos", "PoolDone"],
  ["codex", "SubagentStop"], ["claude", "SubagentStop"],
  ["codex", "Stop"], ["codex", "UserPromptSubmit"], ["claude", "Stop"],
  ["antigravity", "Stop"], ["hermes", "pre_llm_call"],
];

function hookReceipts(rows) {
  if (!Array.isArray(rows)) return [];
  const receipts = [];
  for (const [client, event] of hookPairs) {
    const row = rows.findLast(r => r?.client === client && r.event === event);
    if (typeof row?.at !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(row.at) ||
        !Number.isSafeInteger(row.changed) || row.changed < 0 || typeof row.lab !== "boolean") continue;
    receipts.push({ client, event, at: row.at, changed: row.changed, lab: row.lab });
  }
  return receipts;
}

function recordHook(root, dir, { client, event }, changed) {
  const state = loadState(root, dir);
  if (!state?.enabled || !hookPairs.some(([c, e]) => client === c && event === e)) return;
  guardGrant(root, state);
  const row = { client, event, at: new Date().toISOString(), changed, lab: process.env.PATHOS_N1ND_ORIGIN === "lab" };
  save(dir, { ...state, hooks: hookReceipts([...hookReceipts(state.hooks), row]) });
}

// Only fingerprint managed regions. Manual text around them is allowed to change.
function fingerprints(root, config, { makeFenceTracker, proseValue, isProseKind }, plans = []) {
  const rendered = new Map(plans.map(p => [p.target, p.after]));
  const lines = new Map();
  const result = {};
  for (const block of config.blocks ?? []) {
    const { target, id } = block;
    if (!lines.has(target)) {
      const bytes = rendered.get(target) ?? readFileSync(localFile(root, target));
      const rows = bytes.toString("utf8").replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);
      // Match the engine's Markdown parser, including examples that contain
      // an identically named marker inside a fenced code block.
      const fence = makeFenceTracker();
      const markers = new Map();
      for (const [i, row] of rows.entries()) {
        if (!fence.step(row) && row.startsWith("<!-- ")) markers.set(row, i);
      }
      lines.set(target, { rows, markers, text: bytes.toString("utf8").replace(/^\uFEFF/, "") });
    }
    const { rows, markers } = lines.get(target);
    if (isProseKind(block.kind)) {
      result[JSON.stringify([target, id])] = hash(proseValue(lines.get(target).text, block));
      continue;
    }
    const start = markers.get("<!-- janitor:" + id + " -->");
    const end = markers.get("<!-- /janitor:" + id + " -->");
    if (!(end > start)) throw Error("Missing markers: " + target + " / " + id);
    result[JSON.stringify([target, id])] = hash(rows.slice(start + 1, end).join("\n"));
  }
  return result;
}

function verifyBase(state, current) {
  if (!state?.enabled) return;
  for (const [key, digest] of Object.entries(current)) {
    if (Object.hasOwn(state.blocks, key) && state.blocks[key] !== digest) {
      throw Error("Manual change in managed block " + key + ". Review before disabling and re-enabling.");
    }
  }
}

function assertAuthorized(root, digest) {
  if (hash(readConfig(root)) !== digest) throw Error("Janitor manifest changed. Review and run pathos janitor enable.");
}

function restore(root, dir, config, state) {
  if (!state?.backup || !/^[0-9a-f-]{36}$/.test(state.backup)) throw Error("No Janitor backup available");
  assertAuthorized(root, state.digest);
  const record = JSON.parse(readFileSync(localFile(dir, state.backup + ".json", 128 * 1024 * 1024), "utf8"));
  if (record.digest !== state.digest || record.root !== root) throw Error("Backup does not match this project");
  const targets = new Set([...(config.blocks ?? []), ...(config.documents ?? [])].map(b => b.target));
  if (config.systemMap) targets.add(config.systemMap.target);
  if (config.diffReview) targets.add(config.diffReview.target);
  const plans = record.files.map(file => {
    if (!targets.has(file.target)) throw Error("Unapproved backup target");
    const path = localFile(root, file.target);
    const current = readFileSync(path);
    const before = Buffer.from(file.bytes, "base64");
    if (hash(current) !== file.after || hash(before) !== file.before) throw Error("Restore conflict: " + file.target);
    return { ...file, current, path, bytes: before };
  });
  const done = [];
  try {
    for (const plan of plans) {
      assertAuthorized(root, state.digest);
      if (hash(readFileSync(localFile(root, plan.target))) !== plan.after) throw Error("Restore conflict: " + plan.target);
      publish(plan.path, plan.bytes, stat(plan.path).mode);
      done.push(plan);
    }
    // Restoring pauses automatic updates, otherwise the next hook would redo the change.
    save(dir, { ...state, backup: null, enabled: false, restored: state.backup, at: new Date().toISOString() });
  } catch (error) {
    for (const plan of done.reverse()) {
      if (hash(readFileSync(localFile(root, plan.target))) === plan.before) publish(plan.path, plan.current, stat(plan.path).mode);
    }
    throw error;
  }
  return { enabled: false, restored: state.backup, changed: plans.map(p => p.target) };
}

function readLedger(dir) {
  if (!stat(join(dir, "semantic.json"))) return null;
  return JSON.parse(readFileSync(localFile(dir, "semantic.json", 4096), "utf8"));
}

async function diffPlan(root, dir, config, digest, previous, action, enabled, budget, quotaKey, guard) {
  const { prepareDiff } = await import("./janitor-diff.mjs");
  const read = () => new TextDecoder("utf-8", { fatal: true }).decode(
    readFileSync(localFile(root, config.diffReview.target, 1024 * 1024)));
  return prepareDiff(root, config.diffReview, {
    previous, read, enabled, preview: action === "check", enrolling: action === "enable", retry: action === "apply",
    guard: guard ?? (() => assertAuthorized(root, digest)),
    reserve: hour => budget.reserveCall(dirname(dir), quotaKey, hour.slice(0, 10), hour),
  });
}

async function update(root, dir, action, engine, { allowCerebras, allowDiffs, infer, project, refreshMap, hook }) {
  const explicit = ["enable", "disable", "restore"].includes(action);
  const state = explicit ? loadState(root, dir) : effectiveState(root, dir);
  if (action === "disable") {
    save(dir, { version: 1, root, ...state, enabled: false });
    return { enabled: false, changed: [] };
  }
  if (action !== "enable" && !state?.enabled && action !== "restore") {
    if (action === "auto") return { enabled: false, changed: [] };
    throw Error("Run pathos janitor enable in the project root first");
  }
  const bytes = readConfig(root);
  const digest = hash(bytes);
  if (action !== "enable" && state?.digest !== digest) throw Error("Manifest changed. Review and run pathos janitor enable.");
  const config = JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""));
  if (action === "restore") return restore(root, dir, config, state);
  if (!explicit && state.initial) {
    await branchBaseline(root, state, config);
    // A sibling may already have newer generated content. Accept it only
    // when the engine would leave that target untouched. Never use a
    // pending overwrite as evidence that a manual edit was authorized.
    const current = fingerprints(root, config, engine);
    if (Object.keys(current).some(key => current[key] !== state.blocks[key])) {
      const preview = engine.runJanitor(root, config, { apply: false, review: { previous: state.review } });
      for (const [key, value] of Object.entries(current)) {
        if (!preview.changed.includes(JSON.parse(key)[0])) state.blocks[key] = value;
      }
    }
  }
  const authorize = () => explicit ? assertAuthorized(root, digest) : guardGrant(root, state);
  const input = engine.semanticInput(root, config);
  if (allowCerebras && !input) throw Error("No semantic rule to authorize");
  const remote = action === "enable" ? allowCerebras : state?.allowCerebras === true;
  if (allowDiffs && !config.diffReview) throw Error("No diffReview rule to authorize");
  const diffs = action === "enable" ? allowDiffs : state?.diffReview?.enabled === true;
  const budget = (remote && input) || diffs ? await import("./janitor-budget.mjs") : null;
  const quotaKey = budget && (action === "enable" ? budget.projectKey(root, project) : state.quotaKey);
  const systemMap = config.systemMap && refreshMap ? {
    plan: (await import("./janitor-map.mjs")).planSystemMap,
    previous: state?.enabled && state.digest === digest ? state.systemMap : undefined,
    guard: () => authorize(),
  } : undefined;
  let decision;
  if (input) {
    // Validate the entire batch and any manual edits before spending tokens.
    engine.runJanitor(root, config, { systemMap });
    verifyBase(state, fingerprints(root, config, engine));
    const guard = () => {
      authorize();
      if (JSON.stringify(engine.semanticInput(root, config)) !== JSON.stringify(input)) {
        throw Error("Semantic input changed during selection");
      }
    };
    decision = await decide(input, {
      digest, previous: readLedger(dir), infer, retry: action === "apply", allowCerebras: remote,
      reserve(day, hour) {
        guard();
        return budget.reserveCall(dirname(dir), quotaKey, day, hour);
      },
      save(row) {
        guard();
        publish(join(safeDir(dir), "semantic.json"), JSON.stringify(row));
      },
    });
    guard();
  }
  let diff;
  if (config.diffReview && refreshMap && diffs && infer) {
    authorize();
    if (!input) engine.runJanitor(root, config, { systemMap });
    verifyBase(state, fingerprints(root, config, engine));
    diff = await diffPlan(root, dir, config, digest, action === "enable" ? null : state.diffReview,
      action, true, budget, quotaKey, authorize);
  }
  let backup = null;
  let blocks;
  const review = { infer, retry: action === "apply", previous: action === "enable" ? undefined : state.review };
  if (config.documents?.length && action !== "enable" && !review.previous) throw Error("Review document configuration and enable again");
  const result = engine.runJanitor(root, config, {
    apply: true,
    review,
    systemMap,
    diff,
    semantic: decision?.semantic,
    guardWrite: authorize,
    beforeWrite(plans) {
      authorize();
      verifyBase(state, fingerprints(root, config, engine));
      blocks = fingerprints(root, config, engine, plans);
      if (!plans.length) return;
      const files = plans.map(({ target, before, after }) => ({
        target, before: hash(before), after: hash(after), bytes: before.toString("base64"),
      }));
      backup = randomUUID();
      const receipt = { root, digest, at: new Date().toISOString(), files };
      writeFileSync(join(safeDir(dir), backup + ".json"), JSON.stringify(receipt), { flag: "wx", mode: 0o600, flush: true });
      authorize();
    },
  });
  if (result.changed.length && !backup) throw Error("Engine failed to record a backup");
  const current = fingerprints(root, config, engine);
  if (!blocks) verifyBase(state, current);
  else if (JSON.stringify(current) !== JSON.stringify(blocks)) throw Error("Post-write verification failed");
  if (state?.initial || action === "enable" || backup || diff || result.systemMap || JSON.stringify(review.next) !== JSON.stringify(state?.review)) {
    authorize();
    const previous = state?.digest === digest ? state.backup : null;
    // Publish map and successful hook receipt together under the same grant and lock.
    const hooks=action==="enable"?[]:hookReceipts(state.hooks);
    if(action==="auto" && result.systemMap && hook && hookPairs.some(([c,e])=>c===hook.client && e===hook.event))
      hooks.push({client:hook.client,event:hook.event,at:new Date().toISOString(),
        changed:result.changed.length,lab:process.env.PATHOS_N1ND_ORIGIN==="lab"});
    save(dir, { version: 1, root, enabled: true, digest, blocks: current,
      inheritedFrom: explicit ? undefined : state.inheritedFrom,
      review: review.next,
      diffReview: diff?.state ?? (diffs ? state?.diffReview : undefined),
      systemMap: result.systemMap ?? (config.systemMap ? state?.systemMap : undefined),
      semantic: Boolean(input), allowCerebras: Boolean(input && remote), quotaKey,
      hooks: hookReceipts(hooks),
      backup: backup || previous || null, at: new Date().toISOString() });
  }
  return { enabled: true, inheritedFrom: explicit ? undefined : state.inheritedFrom, changed: result.changed, checked: result.checked, backup,
    semantic: decision?.summary, documents: result.documents, systemMap: result.systemMap, diffReview: diff?.report };
}

async function dispatch(action, cwd, hook, allowCerebras = false, infer = true, project, refreshMap = true, allowDiffs = false) {
  if (action === "auto") {
    if (!isAbsolute(cwd) || /^[\\/]{2}/.test(cwd)) throw Error("Unsafe Janitor workspace");
    safeDir(resolve(cwd));
  }
  let root = realpathSync(cwd);
  if (action === "auto") {
    while (!stat(join(home(root), "state.json"))) {
      if (stat(join(root, ".git")) || stat(join(root, manifest))) break;
      if (root === dirname(root)) return { enabled: false, changed: [] };
      root = dirname(root);
    }
  }
  const dir = home(root);
  const activeState = ["restore", "enable", "disable"].includes(action) ? loadState(root, dir) : effectiveState(root, dir);
  if (action === "status") {
    const state = activeState;
    let matches = false;
    if (state) {
      try { matches = hash(readConfig(root)) === state.digest; }
      catch { /* a missing/unsafe manifest suspends writes */ }
    }
    let semantic;
    if (state?.enabled && matches && state.semantic) {
      const ledger = readLedger(dir);
      semantic = { ...decisionUsage(ledger, state.allowCerebras === true),
        last: ledger && { status: ledger.status, model: ledger.model, at: ledger.at } };
      if (state.allowCerebras) {
        const { callsUsed } = await import("./janitor-budget.mjs");
        semantic.projectCalls = callsUsed(dirname(dir), state.quotaKey, semantic.day);
        semantic.projectHourCalls = callsUsed(dirname(dir), state.quotaKey, semantic.day, semantic.hour);
      }
    }
    let diffReview;
    if (state?.enabled && matches && state.diffReview?.enabled) {
      const { callsUsed } = await import("./janitor-budget.mjs");
      const hour = new Date().toISOString().slice(0, 13), day = hour.slice(0, 10);
      diffReview = { enabled: true, ...state.diffReview.report, hour, projectHourCalls: callsUsed(dirname(dir), state.quotaKey, day, hour),
        projectCalls: callsUsed(dirname(dir), state.quotaKey, day) };
    }
    return { root, inheritedFrom: state?.inheritedFrom, enabled: Boolean(state?.enabled && matches), authorized: Boolean(state?.enabled), semantic, diffReview,
      documents: !state?.initial && state?.enabled && matches && state.review ? Object.values(state.review).map(v => v.report) : undefined,
      overlook: !state?.initial && state?.enabled && matches && state.systemMap?.project
        ? (await import("./map.mjs")).overlookIndex(root,state.systemMap.project) : undefined,
      systemMap: !state?.initial && state?.enabled && matches ? state.systemMap : undefined,
      hooks: state?.enabled && matches ? hookReceipts(state.hooks) : [],
      manifestMatches: matches, backup: state?.backup || null, at: state?.at || null };
  }
  if (["auto", "apply"].includes(action) && !activeState?.enabled) {
    if (action === "apply") throw Error("Run pathos janitor enable in the project root first");
    return { enabled: false, changed: [] };
  }
  if (action === "auto" && refreshMap === "background") {
    if (activeState.systemMap) {
      // The app may kill its hook at eight seconds. Do not acquire a write lock
      // in that process. The worker independently checks the root and grant.
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--native-map", hook.client, hook.event], {
        cwd: root, windowsHide: true, detached: true, shell: false, stdio: "ignore",
      });
      await new Promise((ok, fail) => { child.once("error", fail); child.once("spawn", ok); });
      child.unref();
      return { queued: true, changed: [] };
    }
    refreshMap = false;
  }
  const engine = await import("./janitor-engine.mjs");
  if (action === "check") {
    const bytes = readConfig(root);
    const config = JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""));
    const input = engine.semanticInput(root, config);
    const state = await branchBaseline(root, activeState, config);
    const digest = hash(bytes);
    const active = state?.enabled && state.digest === digest;
    const decision = input && await decide(input, { digest, previous: active ? readLedger(dir) : null,
      allowCerebras: Boolean(active && state.allowCerebras) });
    const { changed, checked, documents, systemMap } = engine.runJanitor(root, config, { apply: false, semantic: decision?.semantic,
      systemMap: config.systemMap && { plan: (await import("./janitor-map.mjs")).planSystemMap,
        previous: active ? state.systemMap : undefined },
      review: { previous: active ? state.review : undefined } });
    const prior = active ? state.diffReview : null;
    const diff = config.diffReview && await diffPlan(root, dir, config, digest, prior, "check", Boolean(prior?.enabled));
    const overlook = active && config.systemMap?.project ? (await import("./map.mjs")).overlookIndex(root,config.systemMap.project) : undefined;
    return { changed, checked: checked + Number(Boolean(diff)), documents, systemMap, overlook, semantic: decision?.summary, diffReview: diff?.report };
  }
  if (action === "disable" && !activeState && !stat(join(root, ".git"))?.isFile()) return { enabled: false, changed: [] };
  safeDir(dir, action === "enable" || action === "disable" || Boolean(activeState?.inheritedFrom));
  const lock = join(dir, "lock");
  try { writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 }); }
  catch (error) {
    if (error.code === "EEXIST") throw Error("Janitor is locked. Check the process recorded in " + lock);
    throw error;
  }
  try {
    const result = await update(root, dir, action, engine, { allowCerebras, allowDiffs, infer, project, refreshMap, hook });
    if (hook && action === "auto" && result.enabled && !result.systemMap) {
      // Still under the per-root lock. A failed receipt must not fail a client hook.
      try { recordHook(root, dir, hook, result.changed.length); } catch { /* best effort */ }
    }
    return result;
  }
  finally { unlinkSync(lock); }
}

// Hooks must not change the command's stdout or cause an unrelated command to fail.
export async function autoJanitor(cwd = process.cwd(), hook, { watch = false, delivery = false } = {}) {
  const done = delivery && hook?.client === "pathos" && ["MissionDone", "PoolDone"].includes(hook.event);
  // Native hooks have a short deadline. Never start a paid or long inference from one.
  // The enclosing pool mission owns its full review and map update.
  const nativeMap = !process.env.PATHOS_MISSION && ["codex", "claude", "antigravity"].includes(hook?.client) &&
    ["SubagentStop", "Stop"].includes(hook.event);
  for (let attempts = 0; ; attempts++) {
    try { return await dispatch("auto", cwd, hook, false, (watch && !hook) || done, undefined, nativeMap ? "background" : done); }
    catch (error) {
      if (!done || attempts >= 120 || !error.message.startsWith("Janitor is locked.")) return { error: error.message, changed: [] };
      await pause(500);
    }
  }
}

// A private receipt survives the next hook and re-enrollment. Record only hashes,
// never the prompt, workspace path, file contents, mission ID or error text.
export async function poolDelivery(cwd, event, stderr, id) {
  try {
    if (!["MissionDone", "PoolDone"].includes(event)) return;
    const result = await autoJanitor(cwd, { client: "pathos", event }, { delivery: true });
    const at = new Date().toISOString();
    const status = result.error ? "incomplete" : !result.enabled ? "unauthorized" :
      result.changed.length ? "updated" : "checked";
    const receipt = { at, event, status, changed: result.changed.length,
      inherited: Boolean(result.inheritedFrom), map: Boolean(result.systemMap?.builtAt),
      workspace: hash(resolve(cwd)), mission: id ? hash(id) : undefined, lab: process.env.PATHOS_N1ND_ORIGIN === "lab" };
    const folder = safeDir(join(dirname(home(cwd)), "deliveries"), true);
    const log = join(folder, at.slice(0, 10) + ".jsonl");
    if (stat(log)) regular(log, maxBytes);
    appendFileSync(log, JSON.stringify(receipt) + "\n", { mode: 0o600 });
    if (result.error) throw Error();
    return receipt;
  } catch {
    stderr?.write?.("PATHOS warning: JANITOR delivery review incomplete.\n");
  }
}

export async function handleJanitor(args = []) {
  const allowCerebras = args.includes("--allow-cerebras");
  const allowDiffs = args.includes("--allow-diffs");
  const positional = args.filter(arg => !["--json", "--allow-cerebras", "--allow-diffs"].includes(arg));
  const [action = "check"] = positional;
  try {
    if (allowCerebras && action !== "enable") throw Error("--allow-cerebras is valid only with janitor enable");
    let project;
    if (allowDiffs && (action !== "enable" || positional.length !== 3 || positional[1] !== "--project")) {
      throw Error("Use janitor enable --allow-diffs --project SLUG");
    }
    if ((allowCerebras || allowDiffs) && positional.length === 3 && positional[1] === "--project") {
      project = positional.pop();
      positional.pop();
      if (!/^[a-z0-9][a-z0-9._-]{0,95}$/.test(project)) throw Error("Invalid Cerebras project");
    }
    if (["--help", "-h", "help"].includes(action)) {
      console.log(JSON.stringify({ usage, manifest, check: "Exit 1 when stale or unresolved",
        worktrees: "Registered linked Git worktrees inherit a matching explicit grant. Check inheritedFrom. Local disable overrides it.",
        documents: "Local whole-document review against approved sources. Use enable after reviewing targets and sources.",
        diffReview: "enable --allow-diffs --project SLUG authorizes a filtered numeric Git change and public excerpts on delivery.",
        systemMap: "Approved YAML units and local catalog refresh on enable, apply, explicit auto and successful mission delivery.",
        semantic: "Local by default. Only enable --allow-cerebras permits paid fallback on abstention.",
        watch: "Foreground, checks enabled project every 5s", restore: "Restores last batch and pauses auto" }));
      return 0;
    }
    if (action === "index" && positional.length === 1) {
      const { indexRoot } = await import("./janitor-index.mjs");
      console.log(JSON.stringify(indexRoot(process.cwd(), { apply: true })));
      return 0;
    }
    if (action === "catalog" && positional.length <= 2) {
      const { catalogCommand } = await import("./janitor-catalog.mjs");
      return await catalogCommand(positional[1] ?? "status");
    }
    if (positional.length > 1 || !["enable", "disable", "status", "check", "apply", "restore", "auto"].includes(action)) throw Error(usage);
    const result = await dispatch(action, process.cwd(), null, allowCerebras, true, project, true, allowDiffs);
    console.log(JSON.stringify({ action, ...result }));
    return action === "check" && (result.changed.length || result.semantic?.pending || result.diffReview?.pending || result.documents?.some(d => d.pending)) ? 1 : 0;
  } catch (error) {
    console.log(JSON.stringify({ action, error: error.message }));
    return 2;
  }
}

// Only an installed native event can request local, cache-only maintenance.
// No inference, paid fallback or path argument. Recheck authorization after
// any overlapping delivery releases the per-worktree lock.
if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === "--native-map") {
  const [, , , client, event] = process.argv;
  if (["Stop", "SubagentStop"].includes(event) && hookPairs.some(([c, e]) => c === client && e === event)) {
    for (let attempt = 0; ; attempt++) {
      try {
        await dispatch("auto", process.cwd(), { client, event }, false, false, undefined, true);
        break;
      } catch (error) {
        if (attempt >= 120 || !error.message.startsWith("Janitor is locked.")) { process.exitCode = 1; break; }
        await pause(500);
      }
    }
  }
}
