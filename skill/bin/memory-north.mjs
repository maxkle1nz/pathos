export function projectNorth(decisions) {
  return decisions.find(({ id }) => id === "norte") ??
    decisions.find(({ id, scope }) => String(id).startsWith("norte-") || scope === "norte");
}

export function userNorth(decisions) {
  return decisions.find(({ id }) => id === "norte-confianca") ??
    decisions.find(({ id }) => String(id).startsWith("norte-"));
}

export function northText({ id, title, detail, quote }) {
  if (quote !== undefined) return quote;
  const combined = [title, detail].filter(Boolean).join(" ");
  // The legacy decide --id norte command split the sentence across title and detail.
  if (id === "norte") return combined;
  const compact = combined.replace(/\s+/g, " ").trim();
  return compact.match(/'([^']{8,})'/)?.[1] ??
    compact.match(/"([^"]{8,})"/)?.[1] ??
    compact;
}
