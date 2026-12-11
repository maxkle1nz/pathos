import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildModel } from "../bin/panorama-model.mjs";
import { formatPanoramaSummary, SUMMARY_MAX_BYTES } from "../bin/panorama.mjs";

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

const CLI = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const quotaHelpers = {
  quotaEntries: (q) => Object.entries(q ?? {}),
  windowLabel: (e, name) => (e?.windowMinutes === 300 ? "5h" : e?.windowMinutes === 10080 ? "sem" : name),
  resetLabel: () => "",
};

const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/;
const EMOJI_RE = /[\p{Extended_Pictographic}\uFE0F]/u;

test("formatPanoramaSummary stays <= 1200 bytes without colors or emojis and filters quotas", () => {
  const now = Date.parse("2026-12-07T19:45:00.000Z");
  const model = buildModel(
    {
      status: {
        project: "demo-proj",
        records: [
          { id: "etapa-2", scope: "m1", checkpoint: true, revisions: [{ revision: "r2", state: "open" }] },
          { id: "t1", scope: "m1", environment: "local", revisions: [{ revision: "rt1", state: "pass" }] },
          { id: "t2", scope: "m1", environment: "local", revisions: [{ revision: "rt2", state: "pass" }] },
          { id: "t3", scope: "m1", environment: "local", revisions: [{ revision: "rt3", state: "pass" }] },
          { id: "t4", scope: "m1", environment: "local", revisions: [{ revision: "rt4", state: "pass" }] },
        ],
      },
      decisions: {
        decisions: [
          { id: "dec-1", project: "demo-proj", title: "Aprovar desenho ✨", state: "proposed", at: "2026-12-07T19:44:00Z" },
        ],
      },
      showsById: {
        "etapa-2": [{ id: "etapa-2", kind: "next", state: "open", scope: "m1", origin: "codex", title: "Fechar entrega", evidence: { status: "unavailable" }, checkpoint: { version: 1, run: "r", next: "x" }, revision: "r2", at: "2026-12-07T19:40:00Z" }],
        t1: [{ id: "t1", kind: "test", state: "pass", scope: "m1", origin: "codex", title: "Prova 1", environment: "local", evidence: { status: "available" }, revision: "rt1", at: "2026-12-07T19:43:00Z" }],
        t2: [{ id: "t2", kind: "test", state: "pass", scope: "m1", origin: "codex", title: "Prova 2", environment: "local", evidence: { status: "available" }, revision: "rt2", at: "2026-12-07T19:42:00Z" }],
        t3: [{ id: "t3", kind: "test", state: "pass", scope: "m1", origin: "codex", title: "Prova 3", environment: "local", evidence: { status: "available" }, revision: "rt3", at: "2026-12-07T19:41:00Z" }],
        t4: [{ id: "t4", kind: "test", state: "pass", scope: "m1", origin: "codex", title: "Prova 4", environment: "local", evidence: { status: "available" }, revision: "rt4", at: "2026-12-07T19:39:00Z" }],
      },
      claudeProbe: {
        failed: false,
        sessions: [{ id: "c1", project: "demo-proj", model: "claude-opus-5-5", at: now - 15000, state: "working" }],
      },
      codexProbe: {
        failed: false,
        sessions: [{ id: "x1", project: "other-proj", model: "gpt-6.2-sol", at: now - 5000, state: "working" }],
      },
      quotas: {
        claude: {
          five_hour: { usedPercent: 30, windowMinutes: 300, observedAt: Math.floor(now / 1000) },
          seven_day: { usedPercent: 92, windowMinutes: 10080, observedAt: Math.floor(now / 1000) },
        },
        codex: {
          five_hour: { usedPercent: 45, windowMinutes: 300, observedAt: Math.floor(now / 1000) },
        },
      },
    },
    { now, ...quotaHelpers }
  );

  const summary = formatPanoramaSummary(model);
  assert.ok(Buffer.byteLength(summary, "utf8") <= SUMMARY_MAX_BYTES);
  assert.doesNotMatch(summary, ANSI_RE);
  assert.doesNotMatch(summary, EMOJI_RE);
  assert.match(summary, /demo-proj/);
  assert.match(summary, /missao: m1/);
  assert.match(summary, /etapa: etapa-2/);
  assert.match(summary, /Decisao sua \(1\): Aprovar desenho/);
  assert.match(summary, /Claude: demo-proj \(há 15 s\)/);
  assert.match(summary, /Codex: other-proj \(há 5 s\)/);
  assert.match(summary, /Prova 1/);
  assert.match(summary, /Prova 2/);
  assert.match(summary, /Prova 3/);
  assert.doesNotMatch(summary, /Prova 4/); // max 3 changes shown
  assert.match(summary, /Claude · semana usada: 92%/);
  assert.match(summary, /Gemini \(Antigravity\) · cota: sem leitura/);
  assert.doesNotMatch(summary, /Claude · 5 h usadas: 30%/);
  assert.doesNotMatch(summary, /Codex · 5 h usadas: 45%/);
});

test("formatPanoramaSummary enforces <= 1200 UTF-8 bytes even with huge multi-byte inputs", () => {
  const now = Date.parse("2026-12-07T19:45:00.000Z");
  const bigTitle = "Decisão muito longa com acentuação çãõéêíóú 🚀 " + "palavra ".repeat(40);
  const records = Array.from({ length: 10 }, (_, i) => ({
    id: `rec-${i}`,
    scope: "missao-muito-extensa-com-nome-comprido",
    revisions: [{ revision: `rev-${i}`, state: "pass" }],
  }));
  const showsById = Object.fromEntries(
    records.map((r, i) => [
      r.id,
      [{ id: r.id, kind: "test", state: "pass", scope: r.scope, origin: "codex", title: bigTitle + i, environment: "local", evidence: { status: "available" }, revision: `rev-${i}`, at: new Date(now - i * 1000).toISOString() }],
    ])
  );
  const model = buildModel(
    {
      status: { project: "projeto-com-nome-bem-comprido-para-testar-limite", records },
      decisions: {
        decisions: Array.from({ length: 5 }, (_, i) => ({
          id: `d-${i}`,
          project: "p",
          title: bigTitle,
          state: "proposed",
          at: new Date(now).toISOString(),
        })),
      },
      showsById,
      claudeProbe: {
        failed: false,
        sessions: Array.from({ length: 3 }, (_, i) => ({
          id: `c-${i}`,
          project: `projeto-claude-extenso-${i}-com-nome-longo`,
          model: "claude-opus-5-5",
          at: now - i * 1000,
          state: "working",
        })),
      },
      codexProbe: {
        failed: false,
        sessions: Array.from({ length: 3 }, (_, i) => ({
          id: `x-${i}`,
          project: `projeto-codex-extenso-${i}-com-nome-longo`,
          model: "gpt-6.2-sol",
          at: now - i * 1000,
          state: "working",
        })),
      },
      quotas: {
        claude: { seven_day: { usedPercent: 99, windowMinutes: 10080, observedAt: Math.floor(now / 1000) } },
        codex: { seven_day: { usedPercent: 95, windowMinutes: 10080, observedAt: Math.floor(now / 1000) } },
      },
    },
    { now, ...quotaHelpers }
  );

  const summary = formatPanoramaSummary(model);
  const bytes = Buffer.byteLength(summary, "utf8");
  assert.ok(bytes <= SUMMARY_MAX_BYTES, `expected <= ${SUMMARY_MAX_BYTES} bytes, got ${bytes}`);
  assert.doesNotMatch(summary, ANSI_RE);
  assert.doesNotMatch(summary, EMOJI_RE);
});

test("CLI pathos panorama, --json, and --html --out work read-only in an isolated store", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pathos-panorama-cli-"));
  const home = join(root, "mem");
  const repo = join(root, "repo");
  const claudeDir = join(root, "claude");
  const codexDir = join(root, "codex");
  mkdirSync(home, { recursive: true });
  mkdirSync(repo, { recursive: true });
  mkdirSync(claudeDir, { recursive: true });
  mkdirSync(codexDir, { recursive: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const env = {
    ...process.env,
    PATHOS_MEMORY_HOME: home,
    CLAUDE_CONFIG_DIR: claudeDir,
    CODEX_HOME: codexDir,
    PATHOS_PYTHON: "nonexistent-python-for-isolated-test",
  };
  const runCli = (args) =>
    execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, ...args], {
      cwd: repo,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });

  // Enroll and record one item so state.sqlite exists (without autoclear table)
  runCli(["memory", "init", "cli-test"]);
  runCli(["memory", "decide", "Usar tema claro", "--id", "tema-claro", "--client", "codex"]);
  const dbPath = join(home, "state.sqlite");
  const beforeMtime = statSync(dbPath).mtimeMs;

  const textOut = runCli(["panorama"]);
  assert.ok(Buffer.byteLength(textOut.trimEnd(), "utf8") <= SUMMARY_MAX_BYTES);
  assert.doesNotMatch(textOut, ANSI_RE);
  assert.doesNotMatch(textOut, EMOJI_RE);
  assert.match(textOut, /cli-test/);

  const jsonOut = JSON.parse(runCli(["panorama", "--json"]));
  assert.equal(jsonOut.schema, "pathos-panorama-v1");
  assert.equal(jsonOut.project, "cli-test");
  assert.equal(jsonOut.enrolled, true);
  assert.equal(jsonOut.decisionsAll.length, 1);

  const htmlFile = join(root, "out", "panorama.html");
  const htmlPathOut = runCli(["panorama", "--html", "--out", htmlFile]).trim();
  assert.equal(htmlPathOut, htmlFile);
  assert.ok(existsSync(htmlFile));
  const html = readFileSync(htmlFile, "utf8");
  assert.match(html, /PATHOS · Panorama \(cli-test\)/);

  // Read-only: DB was not modified by panorama commands
  assert.equal(statSync(dbPath).mtimeMs, beforeMtime);
});

test("CLI pathos panorama serve binds 127.0.0.1 and serves /data.json", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "pathos-panorama-srv-"));
  const home = join(root, "mem");
  mkdirSync(home, { recursive: true });

  const port = await getFreePort();
  const child = spawn(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", CLI, "panorama", "serve", "--port", String(port)],
    {
      cwd: root,
      env: {
        ...process.env,
        PATHOS_MEMORY_HOME: home,
        CLAUDE_CONFIG_DIR: join(root, "claude"),
        CODEX_HOME: join(root, "codex"),
        PATHOS_POOL_CONFIG: join(root, "no-pool.json"),
        PATHOS_PYTHON: "nonexistent-python-for-isolated-test",
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    }
  );
  t.after(async () => {
    if (child.exitCode === null) {
      try { child.kill(); } catch {}
      await Promise.race([
        once(child, "exit").catch(() => {}),
        new Promise((r) => setTimeout(r, 2000)),
      ]);
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("server start timeout")), 8000);
    let buf = "";
    let errBuf = "";
    child.stderr.on("data", (chunk) => { errBuf += String(chunk); });
    child.stdout.on("data", (chunk) => {
      buf += String(chunk);
      if (buf.includes(`http://127.0.0.1:${port}/`)) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited early with ${code}: ${errBuf}`));
    });
  });

  const res = await fetch(`http://127.0.0.1:${port}/data.json`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.schema, "pathos-panorama-v1");
});
