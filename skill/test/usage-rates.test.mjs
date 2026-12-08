import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadRatesCatalog, lookupRate, priceUsageEvent } from "../bin/usage-prices.mjs";
import {
  extractLiteLlmRates,
  findLiteLlmEntry,
  perMillion,
  RATES_UPDATE_SCHEMA,
  updateRates,
} from "../bin/usage-rates.mjs";

const CLI = resolve(fileURLToPath(new URL("../../bin/pathos.mjs", import.meta.url)));
const FIXTURE = resolve(fileURLToPath(new URL("./fixtures/litellm-sample.json", import.meta.url)));

function makeSandbox(t) {
  const memoryHome = mkdtempSync(join(tmpdir(), "pathos-rates-test-"));
  t.after(() => rmSync(memoryHome, { recursive: true, force: true }));
  const env = { ...process.env, PATHOS_MEMORY_HOME: memoryHome, NO_COLOR: "1" };
  delete env.PATHOS_USAGE_RATES;
  const runCli = (args, extraEnv = {}) =>
    spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, ...args], {
      env: { ...env, ...extraEnv },
      encoding: "utf8",
    });
  return { memoryHome, env, runCli };
}

test("per-token conversion and provider prefix mapping handle LiteLLM entries accurately", () => {
  assert.equal(perMillion(0.0000014), 1.4);
  assert.equal(perMillion(1.25e-7), 0.125);
  assert.equal(perMillion(5e-9), 0.005);
  assert.equal(perMillion(undefined), undefined);

  const fixture = JSON.parse(readFileSync(FIXTURE, "utf8"));
  assert.equal(findLiteLlmEntry("claude", "claude-opus-5-5", fixture)?.key, "anthropic/claude-opus-5-5");
  assert.equal(findLiteLlmEntry("antigravity", "gemini-4-hydrogen", fixture)?.key, "gemini/gemini-4-hydrogen");
  assert.equal(findLiteLlmEntry("antigravity", "gemini-3.8-flash", fixture)?.key, "google/gemini-3.8-flash");
  assert.equal(findLiteLlmEntry("codex", "gpt-6.2-sol", fixture)?.key, "openai/gpt-6.2-sol");
  assert.equal(findLiteLlmEntry("claude", "claude-3-7-sonnet", fixture), null);

  const opus = extractLiteLlmRates("claude", {}, fixture["anthropic/claude-opus-5-5"]);
  assert.deepEqual(opus, {
    inputTokens: 3,
    cacheReadTokens: 0.15,
    cacheCreationTokens: 3.75,
    cacheCreation1hTokens: 6,
    outputTokens: 15,
  });

  const haiku = extractLiteLlmRates("claude", { aboveContextTokens: 100000 }, fixture["claude-haiku-5-5"]);
  assert.equal(haiku.aboveRates.inputTokens, 0.6);
});

test("usage rates update --dry-run previews table and missing models without writing override", async (t) => {
  const { memoryHome, env, runCli } = makeSandbox(t);
  const overrideFile = join(memoryHome, "usage-rates.override.json");

  const helpRes = runCli(["usage", "rates", "update", "--help"]);
  assert.equal(helpRes.status, 0, helpRes.stderr);
  assert.match(helpRes.stdout, /^pathos usage rates update/);

  const dryText = runCli(["usage", "rates", "update", "--dry-run", "--source", FIXTURE]);
  assert.equal(dryText.status, 0, dryText.stderr);
  assert.match(dryText.stdout, /claude-opus-5-5/);
  assert.match(dryText.stdout, /yes \(/);
  assert.match(dryText.stdout, /Models not found in LiteLLM/);
  assert.match(dryText.stdout, /Coverage: 6\/80 models/);
  assert.equal(existsSync(overrideFile), false);

  const dryJson = runCli(["usage", "rates", "update", "--dry-run", "--json", "--source", FIXTURE]);
  assert.equal(dryJson.status, 0, dryJson.stderr);
  const parsed = JSON.parse(dryJson.stdout);
  assert.equal(parsed.schema, RATES_UPDATE_SCHEMA);
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.wrote, false);
  assert.deepEqual(parsed.summary, { total: 80, covered: 6, missing: 74, changed: 4 });
  assert.equal(existsSync(overrideFile), false);
});

test("usage rates update writes changed prices only, preserves bestFor/line, and lookupRate reads override with PATHOS_USAGE_RATES priority", (t) => {
  const { memoryHome, env, runCli } = makeSandbox(t);
  const overrideFile = join(memoryHome, "usage-rates.override.json");

  const res = runCli(["usage", "rates", "update", "--json", "--source", FIXTURE]);
  assert.equal(res.status, 0, res.stderr);
  const payload = JSON.parse(res.stdout);
  assert.equal(payload.wrote, true);
  assert.equal(existsSync(overrideFile), true);

  const saved = JSON.parse(readFileSync(overrideFile, "utf8"));
  assert.equal(saved.source, FIXTURE);
  assert.ok(Date.parse(saved.fetchedAt) > 0);
  // Only changed models and changed fields are stored.
  assert.deepEqual(Object.keys(saved.claude).sort(), ["claude-haiku-5-5", "claude-opus-5-5"]);
  assert.deepEqual(saved.claude["claude-opus-5-5"], {
    inputTokens: 3,
    cacheReadTokens: 0.15,
    cacheCreationTokens: 3.75,
    cacheCreation1hTokens: 6,
    outputTokens: 15,
  });
  assert.equal(saved.claude["claude-opus-5-5"].bestFor, undefined);
  assert.equal(saved.claude["claude-opus-5-5"].line, undefined);
  assert.deepEqual(saved.claude["claude-haiku-5-5"], { aboveRates: { inputTokens: 0.6 } });
  assert.deepEqual(Object.keys(saved.antigravity), ["gemini-4-hydrogen"]);
  // Unchanged gpt-5.4 is excluded from override.
  assert.deepEqual(Object.keys(saved.codex), ["gpt-6.2-sol"]);
  // Unchanged cacheReadTokens / cacheCreationTokens on gpt-6.2-sol are omitted from patch.
  assert.deepEqual(saved.codex["gpt-6.2-sol"], {
    standard: { inputTokens: 1.8, outputTokens: 9 },
    fast: { inputTokens: 3.6, outputTokens: 18 },
  });

  // Verify loadRatesCatalog & lookupRate read the default override in PATHOS_MEMORY_HOME.
  const prevHome = process.env.PATHOS_MEMORY_HOME;
  const prevOverride = process.env.PATHOS_USAGE_RATES;
  t.after(() => {
    if (prevHome === undefined) delete process.env.PATHOS_MEMORY_HOME;
    else process.env.PATHOS_MEMORY_HOME = prevHome;
    if (prevOverride === undefined) delete process.env.PATHOS_USAGE_RATES;
    else process.env.PATHOS_USAGE_RATES = prevOverride;
  });
  process.env.PATHOS_MEMORY_HOME = memoryHome;
  delete process.env.PATHOS_USAGE_RATES;

  const catalog = loadRatesCatalog();
  const opus = lookupRate("claude", "claude-opus-5-5", {}, catalog);
  assert.equal(opus.rates.inputTokens, 3);
  assert.equal(opus.rates.outputTokens, 15);
  assert.equal(opus.entry.line, "opus");
  assert.match(opus.entry.bestFor, /Daily engine for agentic software engineering/);

  const sol = lookupRate("codex", "gpt-6.2-sol", { tier: "standard" }, catalog);
  assert.equal(sol.rates.inputTokens, 1.8);
  assert.equal(sol.rates.cacheReadTokens, 0.1);
  assert.equal(sol.rates.outputTokens, 9);
  assert.equal(sol.entry.line, "sol");
  assert.match(sol.entry.bestFor, /Daily driver/);

  // Missing model in LiteLLM retains bundled pricing.
  const opus41 = lookupRate("claude", "claude-opus-4-1", {}, catalog);
  assert.equal(opus41.rates.inputTokens, 15);
  assert.equal(opus41.rates.outputTokens, 75);

  const priced = priceUsageEvent("claude", { model: "claude-opus-5-5", inputTokens: 1_000_000, outputTokens: 1_000_000 }, catalog);
  assert.equal(priced.costUsd, 18);

  // Override cannot overwrite line or bestFor even if tampered with.
  const customOverride = join(memoryHome, "custom-override.json");
  writeFileSync(customOverride, JSON.stringify({
    claude: { "claude-opus-5-5": { line: "hijacked", bestFor: "hijacked", inputTokens: 99 } },
  }));
  const customCatalog = loadRatesCatalog(customOverride);
  const customOpus = lookupRate("claude", "claude-opus-5-5", {}, customCatalog);
  assert.equal(customOpus.rates.inputTokens, 99);
  assert.equal(customOpus.entry.line, "opus");
  assert.match(customOpus.entry.bestFor, /Daily engine/);

  // PATHOS_USAGE_RATES takes priority over usage-rates.override.json.
  process.env.PATHOS_USAGE_RATES = customOverride;
  assert.equal(lookupRate("claude", "claude-opus-5-5").rates.inputTokens, 99);

  // usage models shows updated prices and footer source + date.
  const modelsText = runCli(["usage", "models", "--client", "claude"]);
  assert.equal(modelsText.status, 0, modelsText.stderr);
  assert.match(modelsText.stdout, /claude-opus-5-5\s+opus\s+\$3\s+\$15/);
  assert.ok(modelsText.stdout.includes(`Prices: ${FIXTURE} + bundled fallback (${saved.fetchedAt})`));

  const modelsJson = JSON.parse(runCli(["usage", "models", "--client", "claude", "--json"]).stdout);
  assert.equal(modelsJson.pricingDate, saved.fetchedAt);
  assert.ok(modelsJson.pricingSource.includes(FIXTURE));
});

test("network failure exits non-zero with clear error and preserves existing override", async (t) => {
  const { memoryHome, env, runCli } = makeSandbox(t);
  const overrideFile = join(memoryHome, "usage-rates.override.json");
  const initialContent = JSON.stringify({ id: "prev", source: "prev-source", fetchedAt: "2026-12-07T00:00:00.000Z", claude: { "claude-opus-5-5": { inputTokens: 4.5 } } });
  writeFileSync(overrideFile, initialContent);

  await assert.rejects(
    () => updateRates({
      source: "https://example.invalid/rates.json",
      overridePath: overrideFile,
      fetchFn: async () => { throw new Error("ENOTFOUND example.invalid"); },
    }),
    /Failed to fetch LiteLLM catalog.*ENOTFOUND/,
  );
  assert.equal(readFileSync(overrideFile, "utf8"), initialContent);

  const server = createServer((req, res) => {
    res.writeHead(503, "Service Unavailable");
    res.end("down");
  });
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  t.after(() => server.close());
  const { port } = server.address();

  const failRes = await new Promise((resolveSpawn, rejectSpawn) => {
    const child = spawn(
      process.execPath,
      ["--disable-warning=ExperimentalWarning", CLI, "usage", "rates", "update", "--source", `http://127.0.0.1:${port}/rates.json`],
      { env, encoding: "utf8" },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", rejectSpawn);
    child.on("close", (status) => resolveSpawn({ status, stdout, stderr }));
  });
  assert.notEqual(failRes.status, 0);
  assert.match(failRes.stderr, /Failed to fetch LiteLLM catalog.*HTTP 503/);
  assert.equal(readFileSync(overrideFile, "utf8"), initialContent);
});
