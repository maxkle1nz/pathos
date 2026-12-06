import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const documents = [
  ["README.md", ["Quickstart", "Install", "What PATHOS Captures", "Usage and PATHOS PANNEL",
    "Known Limits", "Security", "Repository and contributing"]],
  ["README.pt-BR.md", ["Primeiros passos", "Instalação", "O que o PATHOS registra", "Telemetria e PATHOS PANNEL",
    "Limites conhecidos", "Segurança", "Repositório e contribuição"]],
];
const scripts = [];
for (const [file, headings] of documents) {
  const url = new URL("../" + file, import.meta.url);
  const readme = readFileSync(url, "utf8");
  for (const heading of ["# PATHOS", ...headings.map((title) => "## " + title)]) {
    if (!readme.split(/\r?\n/).includes(heading)) throw new Error(file + " is missing " + heading);
  }
  for (const link of ["[English](README.md)", "[Português (Brasil)](README.pt-BR.md)"]) {
    if (!readme.split(/\r?\n/)[0].includes(link)) throw new Error(file + " is missing the language switch");
  }
  for (const [, target] of readme.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^(?:https?:|#)/.test(target)) continue;
    if (!existsSync(fileURLToPath(new URL(target, url)))) throw new Error(file + " has a broken link to " + target);
  }
  scripts.push([...readme.replaceAll("\r\n", "\n").matchAll(/```(?:sh|powershell)\n([\s\S]*?)```/g)]
    .map((block) => block[1]));
}
if (JSON.stringify(scripts[0]) !== JSON.stringify(scripts[1])) throw new Error("README command examples drifted");
console.log("Both PATHOS READMEs contain matching command examples, sections and valid local links.");
