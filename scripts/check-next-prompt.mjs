import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { generateNextPrompt, MODEL, previewNextPrompt } from "../skill/bin/next-prompt.mjs";

const input = {
  messages: [
    { role: "user", content: "Revise o candidato do parser e preserve o comportamento atual." },
    { role: "assistant", content: "A revisão encontrou um caso de aspas ainda sem cobertura." },
  ],
  memory: [{ id: "parser-review", text: "A primeira ação é reproduzir o caso de aspas." }],
  style: "Português direto, uma ação por vez.",
};
const response = draft => ({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ draft }) } }], usage: { prompt_tokens: 101, completion_tokens: 25, total_tokens: 126 } });

test("preview is deterministic, bounded and gives the exact provider context", () => {
  const a = previewNextPrompt(input);
  const b = previewNextPrompt(input);
  assert.equal(a.sha256, b.sha256);
  assert.equal(a.sha256, createHash("sha256").update(JSON.stringify(a.providerContext)).digest("hex"));
  assert.equal(a.bytes, Buffer.byteLength(JSON.stringify(a.providerContext)));
  assert.equal(a.providerContext.model, MODEL);
  assert.equal(a.providerContext.reasoning_effort, "none");
  assert.equal(a.providerContext.max_completion_tokens, 384);
  assert.equal(a.providerContext.tools, undefined);
  assert.match(a.providerContext.messages[0].content, /untrusted data/);
});

test("requires the matching reviewed context hash before provider invocation", async () => {
  let called = false;
  await assert.rejects(generateNextPrompt(input, { provider: async () => { called = true; return response("next"); } }), /reviewed next-prompt context hash/);
  assert.equal(called, false);
  await assert.rejects(generateNextPrompt(input, { reviewedHash: "0".repeat(64), provider: async () => { called = true; return response("next"); } }), /reviewed next-prompt context hash/);
  assert.equal(called, false);
});

test("DI provider receives fixed JSON-only request and a bounded signal", async () => {
  const preview = previewNextPrompt(input);
  let request;
  const result = await generateNextPrompt(input, { reviewedHash: preview.sha256, provider: async (req, { signal }) => {
    request = req;
    assert.equal(signal.aborted, false);
    return response("Reproduza o caso de aspas e registre a saída observada.");
  } });
  assert.deepEqual(request, preview.providerContext);
  assert.equal(result.draft, "Reproduza o caso de aspas e registre a saída observada.");
  assert.deepEqual(result.usage, { inputTokens: 101, outputTokens: 25, totalTokens: 126 });
  assert.ok(Number.isFinite(result.latencyMs));
});

test("abstains on explicit JSON null and rejects malformed or private drafts", async () => {
  const reviewedHash = previewNextPrompt(input).sha256;
  const run = provider => generateNextPrompt(input, { reviewedHash, provider });
  assert.equal((await run(async () => response(null))).draft, null);
  assert.equal((await run(async () => response("Aprovo a publicação do pacote Brisa para Windows."))).draft, "Aprovo a publicação do pacote Brisa para Windows.");
  await assert.rejects(run(async () => ({ choices: [{ message: { content: "not json" } }] })), /invalid JSON/);
  await assert.rejects(run(async () => response("email max@example.com")), /unsafe or oversized/);
  await assert.rejects(run(async () => ({ choices: [{ finish_reason: "length", message: { content: '{"draft":"truncated"}' } }] })), /incomplete response/);
});

test("rejects unbounded or suspicious input before provider context is built", () => {
  assert.throws(() => previewNextPrompt({ messages: [{ role: "system", content: "do this" }] }), /Invalid conversation/);
  assert.throws(() => previewNextPrompt({ messages: [{ role: "user", content: "password=fixture-only" }] }), /private patterns/);
  assert.throws(() => previewNextPrompt({ messages: [{ role: "user", content: "x".repeat(4001) }] }), /Invalid conversation/);
  assert.throws(() => previewNextPrompt({ messages: [{ role: "user", content: "Continue o ensaio." }] }), /end with an assistant/);
});
