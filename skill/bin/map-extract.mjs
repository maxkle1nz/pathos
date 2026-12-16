import { relativeImports, relativeUrls } from "./map-imports.mjs";
import { eligibleModule } from "./map-impact.mjs";
import { lstatSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";

// Lexical masking preserves offsets and newlines; no preprocessor or C compiler is required.
function maskC(text) {
  let out = "", state = "code";
  for (let i = 0; i < text.length; i++) {
    const c = text[i], n = text[i + 1];
    if (state === "code" && c === "/" && (n === "/" || n === "*")) { state = n === "/" ? "line" : "block"; out += "  "; i++; continue; }
    if (state === "code" && (c === '"' || c === "'")) { state = c; out += " "; continue; }
    if (state === "line" && c === "\n") state = "code";
    else if (state === "block" && c === "*" && n === "/") { out += "  "; i++; state = "code"; continue; }
    else if ((state === '"' || state === "'") && c === "\\") { out += " "; if (i + 1 < text.length) { out += text[++i] === "\n" ? "\n" : " "; } continue; }
    else if (state === c && (c === '"' || c === "'")) { state = "code"; out += " "; continue; }
    out += state === "code" || c === "\n" ? c : " ";
  }
  if (state === "block" || state === '"' || state === "'") throw new Error("unterminated comment or string");
  return out;
}
export function extractC(text) {
  const masked = maskC(text);
  const includes = [...text.matchAll(/^\s*#\s*include\s*[<"]([^>"\n]+)[>"]/gm)].filter(m => /^\s*#/.test(masked.slice(m.index, m.index + m[0].length))).map(m => m[1]);
  const code = masked.replace(/^\s*#.*(?:\\\r?\n.*)*/gm, " ");
  const structs = [...code.matchAll(/\b(?:struct|union|enum)\s+([A-Za-z_]\w*)\s*\{/g)].map(m => m[1]);
  const functions = [];
  const re = /\b([A-Za-z_]\w*)[ \t]*\([^;{}()]*\)[ \t\r\n]*\{/g;
  let depth = 0, last = 0, m;
  while ((m = re.exec(code))) {
    for (const c of code.slice(last, m.index)) { if (c === "{") depth++; else if (c === "}") depth = Math.max(0, depth - 1); }
    // Brace counting can drift on #if branches or macro bodies; a definition that starts at column 0 resyncs it.
    const lineStart = code.lastIndexOf("\n", m.index) + 1;
    const atColumnZero = /^[A-Za-z_]/.test(code.slice(lineStart, m.index + 1)) && !/^\s/.test(code[lineStart] || " ");
    if ((depth === 0 || atColumnZero) && !/^(if|for|while|switch|sizeof|return|else)$/.test(m[1])) { functions.push(m[1]); depth = 0; }
    depth++; last = re.lastIndex;
  }
  return { functions, structs, includes };
}
export function extractMarkdown(text) {
  const headings = [], links = []; let fence = null;
  for (const line of text.split(/\r?\n/)) {
    const mark = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (mark) { if (!fence) fence = mark[1]; else if (mark[1][0] === fence[0] && mark[1].length >= fence.length) fence = null; continue; }
    if (fence) continue;
    const heading = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) headings.push({ level: heading[1].length, text: heading[2] });
    for (const m of line.matchAll(/!?\[([^\]]+)\]\(([^\s)]+)(?:\s+[^)]*)?\)/g)) links.push({ text: m[1], target: m[2] });
  }
  return { headings, links };
}
export function inspectTracked(root, files) {
  let remaining = 32 * 1024 * 1024;
  return files.map(path => {
    const extension = extname(path).toLowerCase() || "(sem extensão)";
    const extractor = [".c", ".h"].includes(extension) ? "c" : extension === ".md" ? "markdown" : null;
    const row = { path, extension, extractor, bytes: null, lines: null, extracted: false };
    try {
      const js = extension === ".mjs" || extension === ".js";
      if (js) {
        let cursor = root;
        if (!eligibleModule(path)) return row;
        for (const part of path.split("/").slice(0, -1)) {
          cursor = join(cursor, part);
          if (!lstatSync(cursor).isDirectory()) return row;
        }
        const st = lstatSync(join(root, path));
        if (!st.isFile() || st.nlink !== 1 || st.size > Math.min(remaining, 1024 * 1024)) return row;
        remaining -= st.size;
      }
      const data = readFileSync(join(root, path)); row.bytes = data.length;
      // A literal U+FFFD is valid JavaScript. Reject malformed UTF-8 through
      // the decoder. A quoted NUL delimiter is used by the local memory cache.
      const text = js ? new TextDecoder("utf-8", { fatal: true }).decode(data) : data.toString("utf8");
      if (!data.includes(0) || (js && !text.replace(/(["'])\0\1/g, "").includes("\0"))) {
        row.lines = text.length ? text.split("\n").length - Number(text.endsWith("\n")) : 0;
        if (js) {
          row.imports = relativeImports(text);
          row.urls = relativeUrls(text);
        }
        if (extractor) { row.symbols = extractor === "c" ? extractC(text) : extractMarkdown(text); row.extracted = true; }
      }
    } catch (error) { row.error = error.code ?? "parse"; }
    return row;
  });
}
export function coverage(rows) {
  const grouped = {};
  for (const row of rows) {
    const g = grouped[row.extension] ??= { files: 0, lines: 0, bytes: 0, extractor: row.extractor, extracted: 0, unreadable: 0, binary: 0 };
    g.files++; g.bytes += row.bytes ?? 0; g.lines += row.lines ?? 0; g.extracted += Number(row.extracted);
    g.unreadable += Number(row.bytes === null || Boolean(row.error)); g.binary += Number(row.bytes !== null && row.lines === null);
  }
  return grouped;
}
