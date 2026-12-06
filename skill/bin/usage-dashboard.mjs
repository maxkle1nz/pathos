import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
import { runMemory } from "./memory.mjs";

const CLIENTS = { codex: "Codex", claude: "Claude Code", antigravity: "Antigravity" };
const html = (value) => String(value ?? "—").replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[character]));
const num = (value) => Number.isFinite(value) ? value.toLocaleString("pt-BR") : "—";
const dollars = (value) => Number.isFinite(value) ? "US$ " + value.toLocaleString("pt-BR", { maximumFractionDigits: 4, minimumFractionDigits: 2 }) : "—";

function card(entry) {
  const context = entry.context ?? {};
  const meter = (Number.isFinite(context.inputTokens) && context.windowTokens)
    ? Math.min(100, context.inputTokens / context.windowTokens * 100) : undefined;
  const quotas = Object.values(entry.quota ?? {}).map((limit) => num(limit.usedPercent) + "% usados" +
    (limit.windowMinutes ? " em " + num(limit.windowMinutes / 60) + " h" : ""));
  const date = new Date(entry.measuredAt ?? NaN);
  const sampledAt = Number.isFinite(date.getTime()) ? date.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "";
  return '<article><header><h3>' + html(entry.currentModel ?? CLIENTS[entry.client] ?? entry.client) +
    '</h3><small>' + html(entry.session?.slice(0, 8)) + ' · ' + html(entry.mark) + (sampledAt ? ' · ' + html(sampledAt) : '') +
    '</small></header><dl><dt>Contexto da última requisição</dt><dd>' + num(context.inputTokens) + ' / ' + num(context.windowTokens) +
    (meter === undefined ? '' : '<progress max="100" value="' + meter + '"></progress>') +
    '</dd><dt>Cota oficial da conta</dt><dd>' + html(quotas.length ? quotas.join(" · ") : "—") +
    '</dd><dt>Total da sessão</dt><dd>' + num(entry.totalTokens) +
    '</dd><dt>Entrada nova</dt><dd>' + num(entry.inputTokens) +
    '</dd><dt>Cache lido · gravado</dt><dd>' + num(entry.cacheReadTokens) + ' · ' + num(entry.cacheCreationTokens) +
    '</dd><dt>Saída · raciocínio</dt><dd>' + num(entry.outputTokens) + ' · ' + num(entry.reasoningOutputTokens) +
    '</dd><dt>Custo estimado</dt><dd>' + dollars(entry.estimatedUsd) +
    '</dd></dl><small>Fonte · ' + html(entry.source) + '</small></article>';
}

export function renderDashboard(project, entries, refresh = false) {
  const latest = new Map();
  for (const entry of entries) {
    const previous = latest.get(entry.session);
    if (!previous?.source?.startsWith("native-") || entry.source?.startsWith("native-")) {
      latest.delete(entry.session);
      latest.set(entry.session, entry);
    }
  }
  const sources = new Map(Object.entries(CLIENTS));
  for (const entry of latest.values()) if (!sources.has(entry.client)) sources.set(entry.client, entry.client);
  const sections = [...sources].map(([client, name]) => {
    const rows = [...latest.values()].filter((entry) => entry.client === client).reverse();
    return '<section><div class="heading"><h2>' + html(name) + '</h2><span>' + rows.length +
      (rows.length === 1 ? ' sessão' : ' sessões') + '</span></div><div class="grid">' +
      (rows.length ? rows.map(card).join("") : '<p>Sem amostras neste projeto.</p>') + '</div></section>';
  });
  return '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    (refresh ? '<meta http-equiv="refresh" content="12">' : '') +
    '<title>PATHOS · Uso</title><style>' +
    'html{color-scheme:dark;background:#111412;color:#eef1e6;font:16px system-ui,sans-serif}body{max-width:1020px;margin:auto;padding:38px 20px}h1{font-size:2.6rem;line-height:1;letter-spacing:-.06em;margin:0 0 10px}h2,h3{margin:0}small,dt,.heading span,p{color:#afb9a9}section{margin-top:28px}.heading{display:flex;align-items:baseline;gap:12px;margin-bottom:8px;border-bottom:1px solid #424d41;padding-bottom:8px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:12px}article{background:#1a201b;border:1px solid #3c493e;padding:14px;border-radius:7px}dl{display:grid;grid-template-columns:1fr 1fr;gap:8px 12px;font-size:.85rem}dd{margin:0;text-align:right;font-variant-numeric:tabular-nums}progress{display:block;width:100%;height:6px;margin:3px 0 0;accent-color:#cde989}article h3{font-family:ui-monospace,monospace;font-size:1rem;color:#d6efaf}a{color:#d6efaf}' +
    '</style><main><h1>PATHOS</h1><p>Uso por sessão · ' + html(project) +
    '</p><p>Contexto e cota são métricas diferentes. O traço indica dados indisponíveis.</p>' +
    sections.join("") + '</main></html>';
}

export function usageDashboard(args, cwd) {
  const read = () => ({
    project: runMemory({ _: ["memory", "status"] }, cwd).project,
    entries: runMemory({ _: ["usage", "report"] }, cwd),
  });
  if (args.serve === true) {
    const port = args.port === undefined ? 7815 : Number(args.port);
    if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) throw new Error("Informe uma porta local válida.");
    read();
    const server = createServer((req, res) => {
      if (req.method !== "GET" || req.url !== "/" || req.headers.host !== "127.0.0.1:" + port) {
        res.writeHead(404).end();
        return;
      }
      try {
        const data = read();
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
          "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" });
        res.end(renderDashboard(data.project, data.entries, true));
      } catch {
        res.writeHead(503).end("PATHOS indisponível.");
      }
    });
    server.on("error", () => { console.error("PATHOS: painel indisponível na porta selecionada."); process.exitCode = 1; });
    server.listen(port, "127.0.0.1", () => console.log("PATHOS http://127.0.0.1:" + port + "/"));
    return;
  }
  if (typeof args.out !== "string") throw new Error("Use --serve ou --out <arquivo.html>.");
  const data = read();
  writeFileSync(args.out, renderDashboard(data.project, data.entries), { flag: "wx", mode: 0o600 });
  console.log(args.out);
}
