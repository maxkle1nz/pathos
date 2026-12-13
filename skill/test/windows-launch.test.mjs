import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));

test("status hides each Git launch, including calls through the generic runner", () => {
  // Capture the actual options before Node starts Git. A throw in run() is
  // swallowed, so inspect the observations independently of the CLI exit code.
  const probe = `
    import child from "node:child_process";
    import { syncBuiltinESMExports } from "node:module";
    const calls = [];
    child.execFileSync = (command, args, options) => {
      calls.push([command, args[0], options?.windowsHide]);
      return args[0] === "rev-parse" ? "true" : "";
    };
    syncBuiltinESMExports();
    process.argv = [process.execPath, "pathos", "status", "--json"];
    process.on("exit", () => console.error("LAUNCHES=" + JSON.stringify(calls)));
    await import("./bin/pathos.mjs");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", probe], {
    cwd: root, windowsHide: true, encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  const calls = JSON.parse(run.stderr.match(/LAUNCHES=(.+)/)[1]);
  assert.ok(calls.some(([, arg]) => arg === "status"));
  assert.ok(calls.every(([command, , hidden]) => command === "git" && hidden === true));
});

test("direct console calls in the runtime, setup and validation scripts request hidden windows", () => {
  for (const dir of ["skill/bin", "scripts", "integrations/codex", "bin"]) {
    const folder = new URL("../../" + dir + "/", import.meta.url);
    for (const name of readdirSync(folder).filter(name => name.endsWith(".mjs"))) {
      const source = readFileSync(new URL(name, folder), "utf8");
      if (!source.includes("node:child_process")) continue;
      for (const match of source.matchAll(/\b(?:execFileSync|execFile|spawnSync|spawn|spawnImpl|spawnFn)\s*\((?!env\))/g)) {
        const call = source.slice(match.index).split(/;\s*(?:\r?\n|$)/, 1)[0];
        assert.match(call, /\bwindowsHide\s*:\s*true\b/, dir + "/" + name + " line " +
          source.slice(0, match.index).split("\n").length);
      }
    }
  }
});
