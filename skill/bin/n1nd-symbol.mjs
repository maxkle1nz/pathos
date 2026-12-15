import { createHash } from "node:crypto";
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { composeBrief, LIMITS } from "./n1nd-brief.mjs";

const pathSegment = String.raw`[A-Za-z0-9_-](?:[\w.-]*[\w-])?`;
const pythonPath = String.raw`(?:${pathSegment}/)*${pathSegment}\.py`;
const filePattern = new RegExp(`^${pythonPath}$`);
const locate = "(?:onde fica|localize|encontre) (?:a )?fun(?:ção|cao)|(?:where is|locate|find) (?:the )?function";
const show = "mostre (?:o trecho da|a) fun(?:ção|cao)|show (?:the )?function";
const symbolPattern = new RegExp(
  String.raw`^(?:(${locate})|${show}) (\x60?)([A-Za-z_]\w*)\2(?: (?:em|in) (\x60?)(${pythonPath})\4)?[?.]?$`,
  "i",
);
const maxExcerptBytes = 1800;

export function symbolRequest(request) {
  if (typeof request !== "string" || request.length > 512 || /[\r\n]/.test(request)) return;
  const match = symbolPattern.exec(request.trim());
  if (!match) return;
  const [, locationOnly, , name, , file] = match;
  if (file && (file.length > LIMITS.maxPathChars || !filePattern.test(file))) return;
  return { name, file, excerpt: !locationOnly };
}

function sourceSnapshot(root, explicitFile) {
  const files = explicitFile ? [explicitFile] : readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.name.endsWith(".py") && !entry.isDirectory())
    .map(entry => entry.name)
    .sort();
  if (!files.length || files.length > LIMITS.maxRefs) throw Error("Symbol search outside file limits");
  let bytes = 0n;
  const snapshot = files.map(file => {
    if (!filePattern.test(file) || file.length > LIMITS.maxPathChars) throw Error("Unsupported symbol source path");
    let current = root;
    const segments = file.split("/");
    for (const segment of segments.slice(0, -1)) {
      current = join(current, segment);
      if (!lstatSync(current).isDirectory()) throw Error("Symbol source parent must be a directory");
    }
    const stat = lstatSync(join(current, segments.at(-1)), { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n) throw Error("Symbol source must be a regular, unlinked file");
    bytes += stat.size;
    if (bytes > LIMITS.maxFileBytes) throw Error("Symbol search outside byte limits");
    return [file, ...[stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String)];
  });
  return { files, signature: JSON.stringify(snapshot) };
}

// composeBrief emits exactly one checked, numbered fence for this request.
function numberedExcerpt(prompt, ref) {
  const lines = prompt.split("\n");
  const header = lines.indexOf(`### ${ref.path}:${ref.start}-${ref.end} (sha256 ${ref.sha256})`);
  if (header < 0) return;
  const fence = lines[header + 1];
  const first = header + 2;
  const end = first + ref.lines;
  if (!/^`{3,}$/.test(fence) || lines[end] !== fence) return;
  const excerpt = lines.slice(first, end).join("\n");
  if (Buffer.byteLength(excerpt) <= maxExcerptBytes) return excerpt;
}

export function symbolLocation(cwd, request) {
  const query = symbolRequest(request);
  if (!query) return;
  try {
    if (!lstatSync(cwd).isDirectory()) return;
    const root = realpathSync(cwd);
    const source = sourceSnapshot(root, query.file);
    const { prompt, receipt } = composeBrief(root, {
      goal: `Locate \`${query.name}\``, files: source.files, accept: "location",
    });
    if (source.signature !== sourceSnapshot(root, query.file).signature || receipt.refs.length !== 1) return;

    const [ref] = receipt.refs;
    const { path, start, end, sha256 } = ref;
    const answer = { name: query.name, path, start, end, sha256, scope: query.file ? "file" : "cwd" };
    if (query.excerpt) {
      const excerpt = numberedExcerpt(prompt, ref);
      if (!excerpt) return;
      answer.excerpt = excerpt;
    }
    const answerSha256 = createHash("sha256").update(JSON.stringify(answer)).digest("hex");
    return { answer, receipt: { operation: "symbol-location/v1", route: "local", refs: receipt.refs, answerSha256 } };
  } catch {
    return;
  }
}
