import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const installer = fileURLToPath(new URL("../bin/memory-install.mjs", import.meta.url));
const node = process.execPath;

function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-np-install-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const claudeDir = join(base, "claude-home");
  const codexDir = join(base, "codex-home");
  mkdirSync(claudeDir, { recursive: true });
  mkdirSync(codexDir, { recursive: true });
  return { base, claudeDir, codexDir };
}

test("memory-install keeps proximo integrations off by default", (t) => {
  const box = sandbox(t);
  const claudeSettings = join(box.claudeDir, "settings.json");
  const codexHooks = join(box.codexDir, "hooks.json");

  const cRes = spawnSync(node, [installer, "claude", "--apply", claudeSettings], { encoding: "utf8" });
  assert.equal(cRes.status, 0, cRes.stderr);
  const cJson = JSON.parse(cRes.stdout);
  assert.equal(cJson.proximo, undefined);
  assert.equal(existsSync(join(box.claudeDir, "skills", "pathos-proximo")), false);

  const xRes = spawnSync(node, [installer, "codex", "--apply", codexHooks], { encoding: "utf8" });
  assert.equal(xRes.status, 0, xRes.stderr);
  const xJson = JSON.parse(xRes.stdout);
  assert.equal(xJson.proximo, undefined);
  assert.equal(existsSync(join(box.codexDir, "bin")), false);
});

test("memory-install --with-proximo previews without touching disk and installs on --apply", (t) => {
  const box = sandbox(t);
  const claudeSettings = join(box.claudeDir, "settings.json");
  const codexHooks = join(box.codexDir, "hooks.json");

  const cPrev = spawnSync(node, [installer, "claude", "--preview", claudeSettings, "--with-proximo"], { encoding: "utf8" });
  assert.equal(cPrev.status, 0, cPrev.stderr);
  assert.equal(existsSync(claudeSettings), false);
  assert.equal(existsSync(join(box.claudeDir, "skills", "pathos-proximo")), false);
  assert.equal(JSON.parse(cPrev.stdout).proximo.applied, false);

  const cApp = spawnSync(node, [installer, "claude", "--apply", claudeSettings, "--with-proximo"], { encoding: "utf8" });
  assert.equal(cApp.status, 0, cApp.stderr);
  const cAppJson = JSON.parse(cApp.stdout);
  assert.equal(cAppJson.proximo.applied, true);
  assert.ok(existsSync(join(box.claudeDir, "skills", "pathos-proximo", ".claude-plugin", "plugin.json")));
  assert.ok(existsSync(join(box.claudeDir, "skills", "pathos-proximo", "hooks", "register.js")));
  assert.equal(existsSync(join(box.claudeDir, "skills", "pathos-proximo", "tests")), false);
  const writtenSettings = JSON.parse(readFileSync(claudeSettings, "utf8"));
  assert.match(writtenSettings.env.PATHOS_CLI, /bin[\\/]pathos\.mjs$/);

  const xPrev = spawnSync(node, [installer, "codex", "--preview", codexHooks, "--with-proximo"], { encoding: "utf8" });
  assert.equal(xPrev.status, 0, xPrev.stderr);
  assert.equal(existsSync(codexHooks), false);
  assert.equal(JSON.parse(xPrev.stdout).proximo.applied, false);

  const xApp = spawnSync(node, [installer, "codex", "--apply", codexHooks, "--with-proximo"], { encoding: "utf8" });
  assert.equal(xApp.status, 0, xApp.stderr);
  const xAppJson = JSON.parse(xApp.stdout);
  assert.equal(xAppJson.proximo.applied, true);
  assert.ok(existsSync(xAppJson.proximo.target));
  assert.match(readFileSync(xAppJson.proximo.target, "utf8"), /pathos-proximo-editor\.mjs/);

  const aRes = spawnSync(node, [installer, "antigravity", "--preview", "--with-proximo"], { encoding: "utf8" });
  assert.equal(aRes.status, 2);
});
