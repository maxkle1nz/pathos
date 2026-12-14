function term(request) {
  if (typeof request !== "string") return null;
  const match=/^(?:localize|busque|procure|encontre|find|locate|search for) +"([^"\x00-\x1f\x7f]{1,160})"[.?]?$/i.exec(request);
  return match?.[1].trim() ? match[1] : null;
}

// Lexical check only. The reader still checks the actual root, links and bytes.
function relativeFile(file) {
  return typeof file==="string" && file.length<=512 && file.split("/").every(part=>
    /^[a-z0-9_-][a-z0-9_.-]{0,254}$/i.test(part) && !part.endsWith(".") &&
    !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part));
}

// Input is trusted, verified literal-read history. Never interpret commands.
export function learnReads(examples,query) {
  const project=query?.project;
  const literal=term(query?.request);
  if (!literal || !Array.isArray(examples) || typeof project!=="string" ||
      !/^[a-z0-9][a-z0-9_-]{0,95}$/i.test(project)) return null;
  const evidence=new Set();
  let file;
  for (const row of examples) {
    if (row?.project!==project || row.verified!==true) continue;
    const value=term(row.request);
    if (!value) continue;
    if (value!==row.query || !relativeFile(row.file) || (file && file!==row.file)) return null;
    file=row.file;
    evidence.add(value);
  }
  return evidence.size>=2 ? {file,query:literal} : null;
}
