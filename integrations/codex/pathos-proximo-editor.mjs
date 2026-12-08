#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const DEFAULT_CLI = fileURLToPath(new URL("../../bin/pathos.mjs", import.meta.url));
const SELF_NAME = "pathos-proximo-editor";

function splitCommand(raw) {
  const parts = [];
  let current = "";
  let quote = null;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === "\\" && quote === '"' && i + 1 < raw.length && (raw[i + 1] === '"' || raw[i + 1] === "\\")) {
        i += 1;
        current += raw[i];
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        parts.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current) parts.push(current);
  return parts;
}

function quoteWinArg(arg) {
  if (!/[\s"&|<>^()]/.test(arg)) return arg;
  return `"${arg.replaceAll('"', '\\"')}"`;
}

function createPromptReader() {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const iterator = rl[Symbol.asyncIterator]();
  return {
    async ask(question) {
      process.stdout.write(question);
      const next = await iterator.next();
      return next.done ? "" : String(next.value ?? "");
    },
    close() {
      rl.close();
    },
  };
}

function runCli(cliPath, args, { cwd, stdin } = {}) {
  const res = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", cliPath, ...args], {
    cwd,
    input: stdin,
    encoding: "utf8",
    stdio: [stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout || `exit ${res.status}`).trim();
    throw new Error(detail);
  }
  return JSON.parse(res.stdout.trim());
}

function launchRealEditor(rawEditor, filePath) {
  const parts = splitCommand(String(rawEditor || "").trim());
  if (!parts.length) return { ok: false, reason: "PATHOS_REAL_EDITOR is empty." };
  const [cmd, ...args] = parts;
  if (basename(cmd).toLowerCase().startsWith(SELF_NAME)) {
    return { ok: false, reason: "PATHOS_REAL_EDITOR points to pathos-proximo-editor itself." };
  }
  const fullArgs = [...args, filePath];
  const needsShellOnWin = process.platform === "win32" && /\.(cmd|bat)$/i.test(cmd);
  let res = needsShellOnWin
    ? spawnSync([cmd, ...fullArgs].map(quoteWinArg).join(" "), { stdio: "inherit", shell: true })
    : spawnSync(cmd, fullArgs, { stdio: "inherit", shell: false });

  if (process.platform === "win32" && !needsShellOnWin && res.error && ["ENOENT", "EINVAL"].includes(res.error.code)) {
    res = spawnSync([cmd, ...fullArgs].map(quoteWinArg).join(" "), { stdio: "inherit", shell: true });
  }
  if (res.error) return { ok: false, reason: res.error.message };
  if (res.status !== 0) return { ok: false, reason: `editor exited with status ${res.status}` };
  return { ok: true };
}

async function main() {
  const filePath = process.argv[2] ? resolve(process.argv[2]) : "";
  if (!filePath || !existsSync(filePath)) {
    process.stderr.write("PATHOS: temporary editor file missing.\n");
    process.exitCode = 0;
    return;
  }

  const original = readFileSync(filePath, "utf8");
  const cwd = process.cwd();
  const cliPath = process.env.PATHOS_CLI || DEFAULT_CLI;
  const prompt = createPromptReader();

  try {
    if (original.trim().length > 0) {
      const choice = (await prompt.ask(
        "\nA caixa já contém texto.\n" +
        "  [1] Rascunho do PATHOS\n" +
        "  [2] Abrir meu editor real\n" +
        "Escolha [1/2] (padrão 2): ",
      )).trim().toLowerCase();

      if (!["1", "p", "pathos"].includes(choice)) {
        prompt.close();
        const realEditor = process.env.PATHOS_REAL_EDITOR || "";
        if (!realEditor.trim()) {
          process.stderr.write("PATHOS: PATHOS_REAL_EDITOR não definido; mantendo texto original.\n");
          return;
        }
        const launched = launchRealEditor(realEditor, filePath);
        if (!launched.ok) {
          writeFileSync(filePath, original, "utf8");
          process.stderr.write(`PATHOS: falha ao abrir editor real (${launched.reason}); mantendo texto original.\n`);
        }
        return;
      }
    }

    const prepared = runCli(cliPath, ["next-prompt", "prepare", "--client", "codex", "--json"], { cwd });
    const inputJson = JSON.stringify(prepared.input);
    const scopeArgs = prepared.mission && Array.isArray(prepared.memoryIds) && prepared.memoryIds.length
      ? ["--mission", prepared.mission, "--memory-ids", prepared.memoryIds.join(",")]
      : [];

    const preview = runCli(cliPath, ["next-prompt", "--file", "-", ...scopeArgs, "--json"], {
      cwd,
      stdin: inputJson,
    });
    if (typeof preview?.hash !== "string" || !preview.payload) {
      throw new Error("Prévia inválida do PATHOS.");
    }

    process.stdout.write(
      `\n=== PATHOS · Prévia para Cerebras ===\n` +
      `Hash (sha256): ${preview.hash}\n` +
      `${JSON.stringify(preview.payload, null, 2)}\n` +
      `======================================\n`,
    );

    const confirm = (await prompt.ask("Enviar este contexto para a Cerebras? [s/n]: ")).trim().toLowerCase();
    if (!["s", "sim"].includes(confirm)) {
      process.stdout.write("PATHOS: envio cancelado; mantendo texto original.\n");
      return;
    }

    const generated = runCli(
      cliPath,
      ["next-prompt", "--file", "-", ...scopeArgs, "--send-reviewed", preview.hash, "--json"],
      { cwd, stdin: inputJson },
    );

    if (typeof generated?.draft !== "string" || !generated.draft.trim()) {
      process.stdout.write("PATHOS: motor se absteve; mantendo texto original.\n");
      return;
    }

    writeFileSync(filePath, generated.draft, "utf8");
  } catch (error) {
    try {
      writeFileSync(filePath, original, "utf8");
    } catch {
      // Best-effort restore.
    }
    const message = String(error?.message || error || "erro desconhecido").split(/\r?\n/)[0].slice(0, 200);
    process.stderr.write(`PATHOS: ${message}; mantendo texto original.\n`);
  } finally {
    prompt.close();
  }
}

await main();
