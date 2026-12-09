// Trampoline for detach-win.js. Started without the hook's handles, it reads {log, args} from PATHOS_DETACH_SPEC, starts
// `node <args>` detached with its output appended to the log, and exits at once.
import { closeSync, openSync } from "node:fs";
import { spawn } from "node:child_process";

const { PATHOS_DETACH_SPEC: spec, ...env } = process.env;
const { log, args } = JSON.parse(spec);
const fd = openSync(log, "a");
try {
  const child = spawn(process.execPath, args, { env, detached: true, windowsHide: true, stdio: ["ignore", fd, fd] });
  child.on("error", () => {});
  child.unref();
} finally {
  closeSync(fd);
}
