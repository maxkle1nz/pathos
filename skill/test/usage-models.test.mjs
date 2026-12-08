import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { listModels, MODELS_SCHEMA } from "../bin/usage-models.mjs";
import { loadRatesCatalog, lookupRate, priceUsageEvent } from "../bin/usage-prices.mjs";

const CLI = resolve(fileURLToPath(new URL("../../bin/pathos.mjs", import.meta.url)));
const run = (...args) => execFileSync(process.execPath, [CLI, "usage", "models", ...args], { encoding: "utf8" });

test("usage models sorts from cheapest to most expensive and hides legacy by default", () => {
  const { models } = listModels({ client: "codex" });
  assert.deepEqual(models.map((m) => m.model).slice(0, 3), ["gpt-6-luna", "gpt-5.6-luna", "gpt-6.1-terra"]);
  assert.equal(models.at(-1).model, "gpt-6-astra");
  for (let i = 1; i < models.length; i += 1) {
    assert.ok(models[i - 1].inputUsd + models[i - 1].outputUsd <= models[i].inputUsd + models[i].outputUsd);
  }
  assert.ok(models.every((m) => m.bestFor && m.line));
  assert.ok(!models.some((m) => m.model === "gpt-5.4"));
  assert.ok(listModels({ client: "codex", all: true }).models.some((m) => m.model === "gpt-5.4"));
  const clients = new Set(listModels().models.map((m) => m.client));
  assert.deepEqual([...clients].sort(), ["antigravity", "claude", "codex"]);
});

test("usage models --task filters by a word in bestFor", () => {
  const code = listModels({ task: "code" }).models.map((m) => m.model);
  assert.ok(code.includes("gemini-4-hydrogen"));
  assert.ok(code.includes("gpt-6.2-sol"));
  assert.ok(!code.includes("claude-haiku-5-5"));
  const summary = listModels({ task: "SUMMARY" }).models.map((m) => m.model);
  assert.deepEqual(summary, ["gpt-6-luna", "gpt-5.6-luna", "gemini-3.1-flash-lite", "claude-sonnet-5-5"]);
  assert.throws(() => listModels({ client: "nope" }), /Unknown client/);
});

test("usage models CLI prints JSON, a table and its own help", () => {
  const json = JSON.parse(run("--client", "claude", "--json"));
  assert.equal(json.schema, MODELS_SCHEMA);
  assert.equal(json.schema, "pathos-usage-models-v1");
  assert.deepEqual(json.models.map((m) => m.line), ["haiku", "sonnet", "opus", "fable"]);
  assert.equal(json.models[0].inputUsd, lookupRate("claude", "claude-haiku-5-5").rates.inputTokens);
  assert.match(run("--task", "askgod"), /gemini-4-carbon/);
  assert.match(run("--help"), /^pathos usage models/);
});

test("bestFor and line fields do not change any price", () => {
  const catalog = loadRatesCatalog();
  const strip = (entry) => JSON.parse(JSON.stringify(entry, (key, value) => (key === "bestFor" || key === "line" ? undefined : value)));
  const stripped = {
    ...catalog,
    clients: Object.fromEntries(Object.entries(catalog.clients).map(([c, t]) => [c, Object.fromEntries(Object.entries(t).map(([m, e]) => [m, strip(e)]))])),
  };
  const event = { inputTokens: 300_000, cacheReadTokens: 50_000, cacheCreationTokens: 10_000, outputTokens: 40_000, reasoningOutputTokens: 5_000 };
  for (const [client, table] of Object.entries(catalog.clients)) {
    for (const model of Object.keys(table)) {
      for (const tier of ["standard", "fast"]) {
        const rates = lookupRate(client, model, { tier }, catalog)?.rates;
        assert.deepEqual(rates && strip(rates), lookupRate(client, model, { tier }, stripped)?.rates);
        assert.deepEqual(priceUsageEvent(client, { ...event, model, tier }, catalog), priceUsageEvent(client, { ...event, model, tier }, stripped));
      }
    }
  }
  // Pinned prices stay as published.
  assert.equal(lookupRate("codex", "gpt-6.2-sol").rates.inputTokens, 2);
  assert.equal(lookupRate("claude", "claude-opus-5-5").rates.outputTokens, 20);
  const raw = JSON.parse(readFileSync(new URL("../references/openai-rates.json", import.meta.url), "utf8"));
  assert.equal(raw.models["gpt-6-luna"].bestFor.length > 0, true);
});
