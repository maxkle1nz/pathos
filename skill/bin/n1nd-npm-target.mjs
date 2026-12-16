// Extrai o nome literal de um script npm pedido de forma expressa em uma
// pergunta de descoberta de comando. Sem inferência: qualquer dúvida devolve null.

const ID = "[A-Za-z][A-Za-z0-9_-]*";
const NAME = `(?:test|build|lint|check|verify):${ID}(?::${ID})?`;
const END = "[ \\t]*[?.]?[ \\t]*$";
const PATTERNS = [
  new RegExp(`^qual[ \\t]+(?:é[ \\t]+)?o[ \\t]+comando[ \\t]+npm[ \\t]+(?:para|pra)[ \\t]+(?:rodar[ \\t]+|executar[ \\t]+)?(${NAME})${END}`, "iu"),
  new RegExp(`^what[ \\t]+is[ \\t]+the[ \\t]+npm[ \\t]+command[ \\t]+(?:for|to[ \\t]+run)[ \\t]+(${NAME})${END}`, "i"),
  new RegExp(`^como[ \\t]+(?:rodar|executar)[ \\t]+(${NAME})${END}`, "iu"),
];

const EXACT = new RegExp("^"+NAME+"$");
export function npmScriptName(name) {
  return typeof name==="string" && name.length<=64 && EXACT.test(name);
}

export function npmNamedTarget(request) {
  if (typeof request !== "string" || request.length > 180 || /[\r\n]/.test(request)) return null;
  const text = request.trim();
  for (const re of PATTERNS) {
    const m = re.exec(text);
    // A caixa do nome é preservada: o grupo vem do texto original.
    if (m && npmScriptName(m[1])) return m[1];
  }
  return null;
}
