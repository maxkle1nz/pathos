[English](README.md) · [Português (Brasil)](README.pt-BR.md)

# PATHOS

O PATHOS dá ao próximo agente um ponto de partida quando o trabalho passa por chats, worktrees ou clientes diferentes. Decisões, resultados de testes e checkpoints ficam num catálogo SQLite local. Abra o próximo chat com a etapa em andamento, a prova e a primeira ação a tomar.

Use o CLI diretamente ou carregue a skill e os hooks opcionais de abertura no Codex ou no Claude Code. O fluxo principal roda localmente com Node.js e Git.

## Primeiros passos

Use Node.js 24 e Git. O exemplo usa dados sintéticos num banco local separado. Um teste comprova que o checkpoint foi recuperado após uma interrupção no build de bancada. O próximo chat ainda precisa verificar o reinício pelo atalho.

### Shells POSIX

```sh
git clone https://github.com/maxkle1nz/pathos.git
cd pathos
export PATHOS_MEMORY_HOME="$PWD/.pathos/lighthouse-checkpoint-demo"
cd docs/examples
node ../../bin/pathos.mjs memory init lighthouse-demo
node ../../bin/pathos.mjs memory record --file lighthouse-events.json
node ../../bin/pathos.mjs memory checkpoint --file lighthouse-checkpoint.json
node ../../bin/pathos.mjs memory resume
node ../../bin/pathos.mjs memory resume --mission main --stage restart-check
node ../../bin/pathos.mjs memory show checkpoint-interruption
```

### PowerShell

```powershell
git clone https://github.com/maxkle1nz/pathos.git
Set-Location pathos
$env:PATHOS_MEMORY_HOME = Join-Path $PWD '.pathos/lighthouse-checkpoint-demo'
Set-Location docs/examples
node ../../bin/pathos.mjs memory init lighthouse-demo
node ../../bin/pathos.mjs memory record --file lighthouse-events.json
node ../../bin/pathos.mjs memory checkpoint --file lighthouse-checkpoint.json
node ../../bin/pathos.mjs memory resume
node ../../bin/pathos.mjs memory resume --mission main --stage restart-check
node ../../bin/pathos.mjs memory show checkpoint-interruption
```

O `resume` retorna a visão do projeto. Com `--mission` e `--stage`, ele devolve a etapa exata, sua revisão vigente, o teste vinculado e uma proposta de próxima ação. Experimente rodar a retomada em outro chat. Abra a prova e confira o build antes de aplicar o resultado.

## Instalação

O CLI funciona direto com Node.js. Na pasta do projeto, use `node /caminho/absoluto/pathos/bin/pathos.mjs` e cadastre o projeto com `memory init <project>`. Em outro terminal, deixe `PATHOS_MEMORY_HOME` sem o valor usado na demonstração para trabalhar com o catálogo local padrão.

Para ensinar o fluxo ao cliente, copie o conteúdo de `skill/` para `~/.codex/skills/pathos` no Codex ou `~/.claude/skills/pathos` no Claude Code. Depois, confira a prévia e aplique o hook do cliente que você usa. Rode o instalador a partir da cópia instalada: o hook chama o `memory-hook.mjs` da pasta de onde o instalador rodou, então um instalador rodado no checkout prende todas as sessões ao checkout, e não à cópia que você atualiza.

```sh
node ~/.codex/skills/pathos/bin/memory-install.mjs codex --preview
node ~/.codex/skills/pathos/bin/memory-install.mjs codex --apply
node ~/.codex/skills/pathos/bin/memory-install.mjs claude --preview
node ~/.codex/skills/pathos/bin/memory-install.mjs claude --apply
```

Para chamar `pathos` direto no cmd, no PowerShell, no Git Bash e nos shells de agentes, acrescente `--shim-dir <pasta>` a uma execução com `--apply`. O instalador grava nessa pasta o `pathos.cmd` e um script POSIX `pathos` sem extensão, os dois apontando para o `pathos.mjs` instalado. Coloque essa pasta no `PATH` do usuário (o Git Bash e os subagentes herdam); sem isso, o shell responde `command not found` e a saída é `node <caminho>/bin/pathos.mjs`.

```sh
node ~/.codex/skills/pathos/bin/memory-install.mjs codex --apply --shim-dir ~/bin
```

Para atualizar, faça `git pull` no checkout e copie `skill/` de novo sobre as pastas instaladas. Os hooks usam a versão nova a partir da próxima sessão.

Habilite o hook pelo fluxo de confiança do cliente e confirme que o próximo chat recebe o checkpoint. O instalador também aceita `antigravity`. Para reverter, remova as entradas do PATHOS ou restaure o backup do instalador se a configuração não tiver mudado desde então. Os comandos manuais funcionam com os hooks desligados. [Guia de configuração e comandos](skill/references/continuous-memory.md)

## No dia a dia

1. **Comece ou retome.** Leia `memory resume`. Quando houver um handoff, consulte a missão e a etapa específicas.
2. **Registre o marco.** Grave o resultado do teste com `memory record`. Inclua escopo, ambiente, build e artefato. Guarde os acordos de trabalho e critérios de aceite em `PATHOS.md`.
3. **Deixe a primeira ação.** Use `memory checkpoint` quando houver mudança relevante, na passagem de trabalho ou antes de compactar uma sessão longa. O checkpoint pode apontar para a revisão de um teste e indicar o que fazer se a prova estiver indisponível.
4. **Continue em outro cliente.** Dê um ID próprio para cada etapa que possa avançar de forma independente. Ao atualizar a mesma etapa, use a revisão que você leu. Um conflito nessa revisão ainda permite consultar outras etapas.

O próximo agente precisa abrir a prova antes de se apoiar nela. Um arquivo presente pode estar desatualizado ou ter mudado no mesmo caminho. Um resultado de teste ou próximo passo vale dentro do escopo registrado. A autorização para publicar ou implantar precisa vir do responsável pela ação.

## O que o PATHOS registra

```mermaid
flowchart LR
    Guide["PATHOS.md"] --> Chat["Agent / Agente"]
    Chat -->|"record / checkpoint"| CLI["PATHOS CLI"]
    CLI --> DB[("Local SQLite / SQLite local")]
    DB -->|"resume"| CLI
    CLI --> Hooks["Hooks"]
    Hooks --> Chat
    CLI -->|"reviewed export / exportação revisada"| Transfer["JSON"]
```

- **Guia do projeto.** Guarde objetivos, preferências de trabalho e padrão de prova em `PATHOS.md`. No cadastro, o arquivo pode entrar como referência ainda sem verificação. Comece pelo [modelo de handoff](skill/references/pathos-handoff-template.md).
- **Registros de trabalho.** Decisões, resultados de testes, pendências e próximos passos ficam no SQLite local. O checkpoint de uma etapa pode apontar para a revisão de um teste. A visão geral tem limite de cerca de 8 KB.
- **Revisões e trabalho paralelo.** Reimportar um evento é idempotente. Um pai explícito cria uma revisão. Duas revisões incompatíveis do mesmo pai ficam visíveis até a resolução com `memory resolve`. Worktrees compartilham o projeto pelo diretório comum do Git. Testes em ambientes diferentes mantêm resultados próprios.
- **Provas e transferência.** A exportação JSON revisada leva os registros portáteis. No destino, cadastre o mesmo ID de projeto antes de importar. A prova armazenada só na origem aparece como indisponível. Pacotes com checkpoints usam a versão 2 e exigem o CLI atualizado.

No diretório do exemplo, gere a prévia, revise o conteúdo e só então grave um novo arquivo de exportação:

```sh
node ../../bin/pathos.mjs memory export
node ../../bin/pathos.mjs memory export --out ../../.pathos/lighthouse-transfer.json --reviewed
```

Use `memory import --file <bundle>` no projeto de destino. Veja os [comandos e contratos da memória](skill/references/continuous-memory.md) e a [implementação em SQLite](skill/bin/memory.mjs).

## Telemetria e PATHOS PANNEL

`pathos usage sample opening` lê a telemetria nativa do cliente em um marco. O Codex pode identificar o chat atual por `CODEX_THREAD_ID`. Para um registro específico, use `--client` e `--session`. Compare deltas dentro da mesma sessão. Entrada, cache lido, cache gravado e saída ficam separados. Raciocínio faz parte da saída. Contexto mede a ocupação da janela, e a cota vem do limite de conta informado pelo cliente.

Para relatórios consolidados de tokens e custo equivalente em API entre Claude Code, Codex e Antigravity, passe um modo (`--daily`, `--weekly`, `--monthly`, `--session` ou `--blocks`) com `--since`, `--until`, `--client` e `--json` opcionais (`schema: "pathos-usage-report-v1"`). As estimativas em dólar usam o [catálogo multi-cliente de tarifas](skill/references/usage-rates.json) e o [catálogo da API OpenAI](skill/references/openai-rates.json) (sobrescrevíveis via `PATHOS_USAGE_RATES`), enquanto `pathos usage report` sem flags continua listando os marcos salvos no SQLite. Modelos sem tarifa aparecem explicitamente como `"sem tarifa"`. No Codex, o cálculo considera modelo, modalidade e faixa de contexto, associando compactações uma única vez pelo ID de resposta. Veja o [cálculo do Codex](skill/bin/usage-codex.mjs), o [motor de relatórios](skill/bin/usage-report.mjs) e o [formato da amostra](skill/references/continuous-memory.md).

Para escolher um modelo pelo custo e pela tarefa, rode `pathos usage models [--client claude|codex|antigravity] [--task <palavra>] [--all] [--json]` (`schema: "pathos-usage-models-v1"`). Ele lista cada modelo atual com sua linha, o preço padrão por 1M de tokens de entrada e saída e a função indicada, do mais barato ao mais caro.

```sh
pathos usage report --daily --since 20261201
pathos usage report --session --last 10 --json
pathos usage report --blocks --active
```

O painel no navegador mostra os marcos salvos. O **PATHOS PANNEL** é o navegador de sessões e rodadas no Windows x64. Na raiz do repositório, com Tkinter disponível:

```powershell
Set-Location windows
python -m pip install -r requirements.txt
python painel.pyw
```

Selecione Codex, uma sessão e uma rodada. A conferência mostra o relatório histórico, os tokens nativos, os tokens separados de compactação e o saldo daquela rodada.

![PATHOS PANNEL com sessão sintética do Codex e conciliação por rodada](docs/pathos-pannel-example.png)

### Panorama

`pathos panorama` imprime um resumo enxuto e somente leitura (<= 1.200 bytes, texto puro) com a etapa da missão, decisões pendentes do usuário, sessões ativas (Claude, Codex e Antigravity), últimas entregas e alertas de cota (`> 80%` ou sem leitura). Use `--json` para o modelo estruturado, `serve [--port 4317]` para o painel local em loopback (`/`, `/data.json`, `/trilho`) ou `--html --out <arquivo>` para gerar um HTML estático. O Panorama nunca altera o SQLite nem o estado da memória.

```sh
pathos panorama
pathos panorama --json
pathos panorama serve --port 4317
pathos panorama --html --out .pathos/panorama.html
```

## Limites conhecidos

| Cliente | Integração verificada |
| --- | --- |
| Codex Desktop no Windows | Abertura real, retomada após compactação e amostra nativa. Conciliação de sessão e rodada verificada no painel Windows. |
| Claude Code no Windows | Checkpoint de abertura verificado ao vivo numa configuração de teste separada. Saída de pré-compactação testada com dados sintéticos. |
| Antigravity | Checkpoint de abertura recebido numa execução real. Resposta completa e leitura de uso na mesma rodada ainda pendentes. Contratos de saída dos hooks testados com dados sintéticos. |
| macOS | O CLI portátil e o fluxo manual estão disponíveis. Transferência do PATHOS e ensaio dos hooks num Mac ainda pendentes. |

O painel Windows lista Codex e Claude Code. A conciliação por rodada acima se aplica ao Codex. O CLI também lê a telemetria compatível do Antigravity. Os esquemas e hooks dos clientes podem mudar. Confirme a retomada num chat novo antes de depender de um hook automático. Se um hook falhar, o último checkpoint válido continua acessível pelo CLI.

## Segurança

Registros e amostras de uso ficam armazenados localmente. Exportações revisadas levam registros estruturados e omitem logs nativos de consumo e caminhos locais de evidência. Revise a prévia para encontrar informações privadas específicas do projeto antes de transferir. Mantenha segredos e transcrições completas fora dos registros. O painel no navegador escuta apenas no endereço local de loopback.

O extrator opcional funciona com dados sintéticos offline. Uma chamada ao Cerebras exige o hash do trecho revisado, tarifa explícita e limite de gasto. As sugestões precisam de revisão. No Windows, `pathos credentials set cerebras --clipboard` guarda a chave com proteção DPAPI por usuário. A credencial fica fora do catálogo do projeto e é lida quando a inferência é solicitada. [Configuração da credencial e do extrator](skill/references/continuous-memory.md) · [Política de segurança](SECURITY.md)

O Custodian começa pelo inventário. A aplicação explícita move artefatos elegíveis para um arquivo local e grava um recibo. Rode `custodian scan --dry-run` antes de qualquer alteração e confira os caminhos. Veja o [procedimento do Custodian](skill/SKILL.md).

## Repositório e contribuição

| Local | Responsabilidade |
| --- | --- |
| [`skill/`](skill/) | Skill, runtime, instalador de hooks, referências e testes |
| [`bin/`](bin/) | Comando de entrada público do CLI |
| [`windows/`](windows/) | Painel Windows e comparação por rodada |
| [`docs/examples/`](docs/examples/) | Registros e prova sintéticos do início rápido |
| [`src/`](src/) | Site público |

Rode `node --test skill/test/*.test.mjs`, `npm run test:cli` e `npm run lint:docs` antes de abrir um PR. Registre o ambiente e o resultado observado em mudanças que afetem provas ou atribuição de consumo. Veja o [guia de contribuição](CONTRIBUTING.md), o [site do projeto](https://maxkle1nz.github.io/pathos/) e a [licença MIT](LICENSE).
