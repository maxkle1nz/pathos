import { existsSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildModel, readEthosFichas, resolveEthosProjectsRoot } from "../bin/panorama-model.mjs";
import { renderPanelHtml } from "../bin/panorama-page.mjs";


// Ported from the private panel. Needs modules from mission A; skipped until they land.
const missingA = ["panorama-i18n.mjs"].filter((name) => !existsSync(new URL(`../bin/${name}`, import.meta.url)));
const skipA = missingA.length ? `aguarda ${missingA.join(", ")} (integração A)` : false;
test("Ethos lê fichas .agent/FICHA-AGENTE-*.md e marca certo/errado", { skip: skipA }, () => {
  const root = mkdtempSync(join(tmpdir(), "ethos-"));
  mkdirSync(join(root, "proj-a", ".agent"), { recursive: true });
  mkdirSync(join(root, "proj-b"), { recursive: true });
  writeFileSync(join(root, "proj-a", ".agent", "FICHA-AGENTE-20261207.md"),
    "Ficha do agente: sessão X\r\n- Afirmou A. Errado: viu B.\n- Conferiu C. Certo: pegou D.\n- Nota neutra.\n");
  const fichas = readEthosFichas({ projectsRoot: root });
  assert.equal(fichas.length, 1);
  assert.equal(fichas[0].project, "proj-a");
  assert.equal(fichas[0].title, "Ficha do agente: sessão X");
  assert.deepEqual(fichas[0].items.map((i) => i.verdict), ["errado", "certo", ""]);
  rmSync(root, { recursive: true, force: true });
});

test("Ethos sem fichas devolve lista vazia, sem erro", { skip: skipA }, () => {
  const root = mkdtempSync(join(tmpdir(), "ethos-vazio-"));
  assert.deepEqual(readEthosFichas({ projectsRoot: root }), []);
  assert.deepEqual(readEthosFichas({ projectsRoot: join(root, "nao-existe") }), []);
  rmSync(root, { recursive: true, force: true });
});

test("Ethos configura raiz por env/config.json, resolve worktree pelo repo principal e marca outro projeto", { skip: skipA }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "ethos-cfg-"));
  try {
    const projectsRoot = join(tmp, "Projects");
    const mainRepo = join(projectsRoot, "PATHOS-PANORAMA");
    const wtGitDir = join(mainRepo, ".git", "worktrees", "wt-x");
    const isolatedWt = join(tmp, "Worktrees", "wt-x");
    mkdirSync(wtGitDir, { recursive: true });
    mkdirSync(isolatedWt, { recursive: true });
    writeFileSync(join(wtGitDir, "commondir"), "../..\n");
    writeFileSync(join(isolatedWt, ".git"), `gitdir: ${wtGitDir}\n`);

    // Worktree fora de Projects ainda resolve a raiz a partir do repo principal
    assert.equal(
      resolveEthosProjectsRoot({ env: {}, repoDir: isolatedWt }),
      projectsRoot
    );

    // config.json projectsRoot sobrescreve o padrão quando PANORAMA_PROJECTS_ROOT não está definida
    const cfgDir = join(tmp, "AppData", "pathos-panorama");
    const cfgProjects = join(tmp, "CustomConfigProjects");
    mkdirSync(cfgDir, { recursive: true });
    const cfgPath = join(cfgDir, "config.json");
    writeFileSync(cfgPath, JSON.stringify({ projectsRoot: cfgProjects }));
    assert.equal(
      resolveEthosProjectsRoot({ env: {}, configPath: cfgPath, repoDir: isolatedWt }),
      cfgProjects
    );

    // PANORAMA_PROJECTS_ROOT tem precedência sobre config.json
    const envProjects = join(tmp, "EnvProjects");
    assert.equal(
      resolveEthosProjectsRoot({
        env: { PANORAMA_PROJECTS_ROOT: envProjects },
        configPath: cfgPath,
        repoDir: isolatedWt,
      }),
      envProjects
    );

    // Fichas: projeto atual vs outro projeto, e ausência da nota cravada em model.mjs
    mkdirSync(join(projectsRoot, "PATHOS-PANORAMA", ".agent"), { recursive: true });
    mkdirSync(join(projectsRoot, "outro-app", ".agent"), { recursive: true });
    writeFileSync(
      join(projectsRoot, "PATHOS-PANORAMA", ".agent", "FICHA-AGENTE-1.md"),
      "Ficha local\n- Afirmou X. Certo: confirmou.\n"
    );
    writeFileSync(
      join(projectsRoot, "outro-app", ".agent", "FICHA-AGENTE-2.md"),
      "Ficha externa\n- Afirmou Y. Errado: falhou.\n"
    );

    const model = buildModel(
      { status: { enrolled: true, project: "pathos-panorama", records: [] }, decisions: { decisions: [] } },
      { projectsRoot, now: Date.parse("2026-12-07T19:00:00.000Z") }
    );
    assert.equal("note" in model.ethos, false, "nota cravada deve ser removida de model.ethos");
    assert.equal(model.ethos.items.length, 2);

    const html = renderPanelHtml(model);
    assert.doesNotMatch(html, /decisão de 07\/12/);
    assert.match(html, /data-ethos-project="PATHOS-PANORAMA" data-ethos-other="false"/);
    assert.match(html, /data-ethos-project="outro-app" data-ethos-other="true"/);
    assert.match(html, />outro projeto</);
    assert.match(html, /<details class="box-details" id="ethos-other-projects" data-details-key="ethos-other-projects">/);
    assert.match(html, /Outros projetos \(1\)/);
    assert.doesNotMatch(html, /id="ethos-other-projects"[^>]*open/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("Ethos junta catálogo do PATHOS e .md, sem duplicar, mais novas primeiro, com limite", { skip: skipA }, async () => {
  const { utimesSync } = await import("node:fs");
  const root = mkdtempSync(join(tmpdir(), "ethos-cat-"));
  try {
    mkdirSync(join(root, "PATHOS-PANORAMA", ".agent"), { recursive: true });
    const old = join(root, "PATHOS-PANORAMA", ".agent", "FICHA-AGENTE-1.md");
    writeFileSync(old, "Ficha antiga\n- Afirmou X. Certo: ok.\n");
    utimesSync(old, new Date("2026-12-01T00:00:00Z"), new Date("2026-12-01T00:00:00Z"));
    // mesma ficha no .md e no catálogo: entra uma vez só (a do catálogo)
    writeFileSync(join(root, "PATHOS-PANORAMA", ".agent", "FICHA-AGENTE-2.md"), "Duplicada\n- linha\n");
    const catalogFichas = [
      { id: "ficha-a", project: "pathos-panorama", title: "Duplicada", at: "2026-12-08T06:00:00Z",
        lines: [{ text: "Certo: provei.", verdict: "right" }, { text: "Errado: esqueci.", verdict: "wrong" }, { text: "Pendente: falta.", verdict: "" }] },
      { id: "ficha-b", project: "mindblower", title: "IntegraÃ§Ã£o Windows", at: "2026-12-08T07:00:00Z",
        lines: [{ text: "Certo â€” builds concluÃ­ram.", verdict: "right" }] },
    ];
    const fichas = readEthosFichas({ projectsRoot: root, currentProject: "pathos-panorama", catalogFichas });
    assert.deepEqual(fichas.map((f) => f.title), ["Integração Windows", "Duplicada", "Ficha antiga"]);
    assert.equal(fichas[0].isOtherProject, true);
    assert.equal(fichas[0].items[0].text, "Certo — builds concluíram.");
    assert.equal(fichas[1].source, "catalog");
    assert.equal(fichas[1].isOtherProject, false);
    assert.deepEqual(fichas[1].items.map((i) => i.verdict), ["certo", "errado", ""]);
    assert.equal(readEthosFichas({ projectsRoot: root, catalogFichas, limit: 2 }).length, 2);
    const html = renderPanelHtml(buildModel({ ethosCatalog: catalogFichas }, { now: Date.now() }));
    assert.match(html, /ficha-b/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Ethos com CLI falhando mostra só os .md e não quebra", { skip: skipA }, async () => {
  const { probeEthosCatalog, resetEthosCatalogCache } = await import("../bin/panorama-model.mjs");
  resetEthosCatalogCache();
  const failing = await probeEthosCatalog({ pathosCli: "x.mjs", run: async () => { throw new Error("boom"); } });
  assert.equal(failing, null);
  const garbage = await probeEthosCatalog({ pathosCli: "x.mjs", run: async () => ({ stdout: Buffer.from("não é json") }) });
  assert.equal(garbage, null);
  const ok = await probeEthosCatalog({
    pathosCli: "x.mjs",
    run: async () => ({ stdout: Buffer.from(JSON.stringify({ schema: "pathos-ficha-v1", fichas: [{ id: "f1", project: "p", title: "Ação", lines: [] }] }), "utf8") }),
  });
  assert.equal(ok[0].title, "Ação");
  resetEthosCatalogCache();
  const root = mkdtempSync(join(tmpdir(), "ethos-falha-"));
  try {
    mkdirSync(join(root, "proj", ".agent"), { recursive: true });
    writeFileSync(join(root, "proj", ".agent", "FICHA-AGENTE-1.md"), "Só md\n- Certo: ok.\n");
    const fichas = readEthosFichas({ projectsRoot: root, catalogFichas: failing });
    assert.deepEqual(fichas.map((f) => f.title), ["Só md"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Ethos aplica o limite por grupo: o projeto atual não some atrás de outros", { skip: skipA }, () => {
  const root = mkdtempSync(join(tmpdir(), "ethos-lim-"));
  try {
    const catalogFichas = [
      { id: "atual", project: "pathos-panorama", title: "Atual", at: "2026-12-01T00:00:00Z", lines: [] },
      ...[1, 2, 3].map((n) => ({ id: `o${n}`, project: "mindblower", title: `Outra ${n}`, at: `2026-12-0${n + 2}T00:00:00Z`, lines: [] })),
    ];
    const fichas = readEthosFichas({ projectsRoot: root, currentProject: "pathos-panorama", catalogFichas, limit: 2 });
    assert.deepEqual(fichas.map((f) => f.id), ["o3", "o2", "atual"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
