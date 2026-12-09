// PATHOS detached launcher for Windows (JScript, run by wscript.exe //B //E:JScript): wscript detach-win.js <node> <detach.mjs>.
// WScript.Shell.Run starts the command without inheriting this process's handles, so a long background job never holds
// the hook client's stdout pipe open. The job's own arguments travel in PATHOS_DETACH_SPEC, never on this command line:
// WScript.Arguments drops double quotes and Run expands %VARS%. Window style 0 keeps it hidden.
var args = WScript.Arguments, parts = [];
for (var i = 0; i < args.length; i++) parts.push('"' + args(i) + '"');
new ActiveXObject("WScript.Shell").Run(parts.join(" "), 0, false);
