// Reconhece perguntas de análise de integração entre dois arquivos, sem tocar em disco.
const segment = String.raw`[A-Za-z0-9_-](?:[\w.-]*[\w-])?`;
const extensions = "mjs|cjs|js|jsx|ts|tsx|py|go|rs|java|cs|rb|php|c|h|cpp|hpp|md|txt|rst";
const file = String.raw`((?:${segment}/)*${segment}\.(?:${extensions}))`;
const secretName = /(?:^|[/._-])(?:env|secrets?|credentials?|tokens?|auth|passwords?|keys?|id_rsa)(?:[/._-]|$)/i;

const forms = [
  String.raw`(?:avalie|analise) (?:os )?riscos de integra(?:ção|cao) entre ${file} e ${file}`,
  String.raw`(?:revise|avalie|analise) a integra(?:ção|cao) (?:de|entre) ${file} (?:com|e) ${file}`,
  String.raw`explique como ${file} se integra (?:com|ao?) ${file}`,
  String.raw`(?:assess|analy[sz]e|review) (?:the )?integration risks? between ${file} and ${file}`,
  String.raw`(?:assess|analy[sz]e|review) (?:the )?integration (?:of|between) ${file} (?:with|and) ${file}`,
  String.raw`explain how ${file} integrates with ${file}`,
].map(form => new RegExp(`^${form}[?.]?$`, "i"));

const prefixPattern = /^(?:revisão de integração|revisao de integracao|integration review)\s*:\s+|^(?:para a integração|para a integracao|for the integration)\s*,\s+/i;

function safePath(path) {
  return !path.split("/").some(s=>s.startsWith("-")) && path.length <= 128 && !path.split("/").includes("..") && !path.includes("..") && !secretName.test(path);
}

export function integrationQuestion(q) {
  if (typeof q !== "string" || q.length > 512 || /[\r\n\0]/.test(q)) return false;
  const text = q.trim();
  for (const form of forms) {
    const match = form.exec(text);
    if (!match) continue;
    const [, a, b] = match;
    return a.toLowerCase() !== b.toLowerCase() && safePath(a) && safePath(b);
  }
  return false;
}

export function integrationBody(input) {
  if (typeof input !== "string") return input;
  const match = prefixPattern.exec(input);
  if (!match) return input;
  const rest = input.slice(match[0].length);
  return rest.trim() ? rest : input;
}
