// The System Map manifest uses a small YAML subset. Leaves are strings.
function scan(text, visit) {
  const stack = [];
  let quote = "";
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quote) {
      if (quote === '"' && char === "\\") i += 1;
      else if (quote === "'" && char === "'" && text[i + 1] === "'") i += 1;
      else if (char === quote) quote = "";
      continue;
    }
    if (!stack.length && visit(char, i)) return i;
    if ((char === '"' || char === "'") && (!i || /[\s:[{,]/.test(text[i - 1]))) quote = char;
    else if (char === "[" || char === "{") stack.push(char === "[" ? "]" : "}");
    else if (char === "]" || char === "}") {
      if (stack.pop() !== char) throw new Error("delimitador inesperado");
    }
  }
  if (quote || stack.length) throw new Error("aspas ou delimitador sem fechamento");
  return -1;
}

function splitFlow(text, map) {
  const parts = [];
  let start = 0;
  scan(text, (char, i) => {
    // The pilot manifest has plain descriptions with commas in inline maps.
    if (char === "," && (!map || /^\s*(?:[\w./-]+|"[^"]+"|'[^']+')\s*:/.test(text.slice(i + 1)))) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  });
  if (text.trim()) parts.push(text.slice(start));
  return parts;
}

function pair(text) {
  const at = scan(text, (char) => char === ":");
  if (at < 1) throw new Error("esperado campo: valor");
  const key = value(text.slice(0, at));
  if (typeof key !== "string" || !key) throw new Error("chave inválida");
  return [key, text.slice(at + 1).trim()];
}

function value(raw) {
  const text = raw.trim();
  if (text.startsWith("{") && text.endsWith("}")) {
    const fields = Object.create(null);
    for (const part of splitFlow(text.slice(1, -1), true)) {
      const [key, val] = pair(part);
      put(fields, key, value(val));
    }
    return fields;
  }
  if (text.startsWith("[") && text.endsWith("]")) return splitFlow(text.slice(1, -1), false).map(value);
  if (text.startsWith('"')) return JSON.parse(text);
  if (text.startsWith("'")) return text.slice(1, -1).replaceAll("''", "'");
  return text;
}

function put(object, key, entry) {
  if (Object.hasOwn(object, key)) throw new Error(`campo duplicado: ${key}`);
  object[key] = entry;
}

export function parseManifest(text) {
  const manifest = Object.create(null);
  const stack = [{ indent: -1, container: manifest }];
  const problems = [];
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    try {
      const raw = lines[i];
      const comment = scan(raw, (char, at) => char === "#" && (at === 0 || /\s/.test(raw[at - 1])));
      const line = (comment < 0 ? raw : raw.slice(0, comment)).trimEnd();
      if (!line) continue;
      if (/^\s*\t/.test(line)) throw new Error("use espaços na indentação");
      const indent = line.length - line.trimStart().length;
      const content = line.trimStart();
      while (stack.at(-1).indent >= indent) stack.pop();
      const { container } = stack.at(-1);
      if (content.startsWith("- ")) {
        if (!Array.isArray(container)) throw new Error("lista fora de um campo");
        const item = content.slice(2);
        if (/^[\w.-]+\s*:/.test(item)) {
          const fields = Object.create(null);
          const [key, val] = pair(item);
          put(fields, key, value(val));
          container.push(fields);
          stack.push({ indent, container: fields });
        } else {
          container.push(value(item));
        }
        continue;
      }
      if (Array.isArray(container)) throw new Error("esperado item de lista");
      const [key, val] = pair(content);
      if (val) {
        put(container, key, value(val));
        continue;
      }
      const next = lines.slice(i + 1).find((item) => item.trim() && !item.trimStart().startsWith("#"));
      const fields = next?.trimStart().startsWith("- ") ? [] : Object.create(null);
      put(container, key, fields);
      stack.push({ indent, container: fields });
    } catch (error) {
      problems.push(`linha ${i + 1}: ${error.message}`);
    }
  }
  return { manifest, problems };
}

const SLUG = /^[a-z0-9][a-z0-9._-]*$/;
const MAP = (value) => value && typeof value === "object" && !Array.isArray(value);
const TEXT = (value) => typeof value === "string" && Boolean(value.trim()) && value !== "?";
export const manifestPath = (value) => TEXT(value) && value.split("/").every((part) =>
  part && part !== "." && part !== ".." && !/[\\:\0]/.test(part));

export function validateManifest(raw, problems) {
  function fields(input, spec, label) {
    const output = Object.create(null);
    if (input === undefined) return output;
    if (!MAP(input)) {
      problems.push(`${label}: esperado mapa`);
      return output;
    }
    for (const [key, field] of Object.entries(input)) {
      if (Object.hasOwn(spec, key) && spec[key](field)) output[key] = field;
      else problems.push(`${label}.${key}: campo desconhecido ou valor inválido`);
    }
    return output;
  }
  function entries(input, spec, label, validKey = manifestPath) {
    const output = Object.create(null);
    if (input === undefined) return output;
    if (!MAP(input)) {
      problems.push(`${label}: esperado mapa`);
      return output;
    }
    for (const [path, item] of Object.entries(input)) {
      if (!validKey(path)) problems.push(`${label}.${path}: caminho inválido`);
      else output[path] = fields(item, spec, `${label}.${path}`);
    }
    return output;
  }
  const root = fields(raw, {
    versao: (v) => v === "1",
    projeto: (v) => TEXT(v) && SLUG.test(v),
    raiz: (v) => typeof v === "string" && /^[0-9a-f]{4,64}$/i.test(v),
    privacidade: (v) => ["privado", "publico", "público"].includes(v),
    upstream: MAP, linhas: MAP, fora_do_git: MAP, unidades: MAP, produtos: Array.isArray,
  }, "manifesto");
  return {
    ...root,
    // Keep private output on ambiguous privacy declarations.
    privado: Object.hasOwn(raw, "privacidade") && !["publico", "público"].includes(root.privacidade),
    upstream: fields(root.upstream, { nome: TEXT, repo: TEXT, ref: TEXT }, "upstream"),
    linhas: entries(root.linhas, { ramo: TEXT, estado: TEXT, papel: TEXT, destino: TEXT }, "linhas",
      (key) => key === "." || manifestPath(key)),
    fora_do_git: entries(root.fora_do_git, { papel: TEXT, acao: TEXT }, "fora_do_git"),
    unidades: entries(root.unidades, { papel: TEXT }, "unidades"),
    produtos: (root.produtos ?? []).map((item, i) => fields(item, {
      nome: TEXT,
      de: (v) => Array.isArray(v) && v.length > 0 && v.every(manifestPath),
    }, `produtos.${i + 1}`)),
  };
}
