// Reconhece um prompt que apenas manda ler um arquivo de briefing e extrai o texto útil.
// Funções puras: sem E/S. Quem chama cuida de ler o arquivo com segurança.

const VERBS = [
  "leia e execute",
  "siga as instruções de",
  "siga as instrucoes de",
  "execute o briefing em",
  "execute o brief em",
  "read and follow",
];
const SEGMENT = /^\.?[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const SECRET = /(^|[._-])(env|auth|credentials?|secrets?|tokens?|passwords?|passwd|cookies?|vault|cofre|keys?|pem|id_rsa|npmrc|netrc)([._-]|$)/i;
const MAX_PATH = 200;
const MAX_BODY = 65536;

export function briefFileRequest(prompt) {
  if (typeof prompt !== "string") return null;
  const text = prompt.trim();
  if (!text || /[\r\n\0]/.test(text)) return null;
  const low = text.toLowerCase();
  const verb = VERBS.find((v) => low.startsWith(v + " "));
  if (!verb) return null;
  let rest = text.slice(verb.length + 1);
  if (rest.endsWith(".")) rest = rest.slice(0, -1);
  if (!rest || rest.length > MAX_PATH || rest.includes("..")) return null;
  if (!/^[A-Za-z0-9._\/-]+$/.test(rest)) return null;
  if (!/\.(md|txt)$/i.test(rest)) return null;
  const parts = rest.split("/");
  for (const p of parts) {
    if ((p.startsWith(".") && !(p === ".agent" && parts.indexOf(p) === 0)) || !SEGMENT.test(p) || SECRET.test(p)) return null;
  }
  return rest;
}

const TITLE = /^#[ \t]+(Briefing|Miss(?:ão|ao))[ \t]*$/i;
const ITEM = /^(?:[-*][ \t]+|\d{1,3}[.)][ \t]+)\S/;

export function briefBody(text) {
  if (typeof text !== "string") return null;
  let t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (!t.trim() || t.length > MAX_BODY) return null;
  if (t.includes("\0") || t.includes("�")) return null;
  if (/^[ \t]*(```|~~~)/m.test(t)) return null;
  const lines = t.replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  if (i < lines.length && TITLE.test(lines[i])) i++;
  const out = [];
  let items = 0;
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) {
      if (out.length) out.push("");
      continue;
    }
    if (ITEM.test(line)) {
      items++;
      out.push(line.replace(/\s+$/, ""));
    } else if (items && /^[ \t]+\S/.test(line)) {
      out.push(line.replace(/\s+$/, ""));
    } else {
      return null;
    }
  }
  if (!items) return null;
  const body = out.join("\n").trim();
  return body || null;
}

export async function readBrief(cwd, prompt) {
  const file = briefFileRequest(prompt);
  if (!file) return null;
  const { compareLocal } = await import("./n1nd.mjs");
  const chunks = [];
  try {
    compareLocal(cwd, [file], 1, chunks, 65536n, true);
    return briefBody(new TextDecoder("utf-8", {fatal:true}).decode(Buffer.concat(chunks)));
  } catch { return null; }
}

export const reportInstruction = "\n\nPATHOS grava sua resposta final como relatório. Use três linhas com conteúdo: Entrega: ... / Evidência: ... / Pendências: ... . Respeite o formato pedido na missão se houver conflito.";
export function finalReport(message) {
  if (typeof message !== "string" || message.length > 32768 || /[\0\x1b]/.test(message)) return null;
  const text = message.trim().replace(/\r\n/g,"\n");
  const fields = text.split("\n").filter(line => line.trim());
  if (fields.length !== 3 || !["Entrega","Evidência","Pendências"].every((name,i) =>
    fields[i].startsWith(name + ":") && /[\p{L}\d]{2}/u.test(fields[i].slice(name.length + 1)))) return null;
  return text + "\n";
}
