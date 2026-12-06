[English](README.md) · [Português (Brasil)](README.pt-BR.md)

# PATHOS

Continuidade local de projetos no Codex, Claude Code e Antigravity. Leve decisões aprovadas, resultados de testes e próximos passos para o próximo chat, com a evidência que permite retomar o trabalho.

No exemplo abaixo, um chat aprova gravações atômicas de checkpoints, verifica a recuperação após uma interrupção e deixa pendente o teste de reinício pelo atalho. O chat seguinte recupera os três registros e abre a prova do teste de interrupção. O teste pendente continua pendente.

## Primeiros passos

Use Node.js 24 e Git. O exemplo usa um banco local separado dentro do checkout. Os registros e a evidência do exemplo são sintéticos.

### Shells POSIX

```sh
git clone https://github.com/maxkle1nz/pathos.git
cd pathos
export PATHOS_MEMORY_HOME="$PWD/.pathos/lighthouse-demo"
cd docs/examples
node ../../bin/pathos.mjs memory init lighthouse-demo
node ../../bin/pathos.mjs memory record --file lighthouse-events.json
node ../../bin/pathos.mjs memory resume
node ../../bin/pathos.mjs memory show checkpoint-interruption
```

### PowerShell

```powershell
git clone https://github.com/maxkle1nz/pathos.git
Set-Location pathos
$env:PATHOS_MEMORY_HOME = Join-Path $PWD '.pathos/lighthouse-demo'
Set-Location docs/examples
node ../../bin/pathos.mjs memory init lighthouse-demo
node ../../bin/pathos.mjs memory record --file lighthouse-events.json
node ../../bin/pathos.mjs memory resume
node ../../bin/pathos.mjs memory show checkpoint-interruption
```

O comando `resume` retorna um resumo curto. O `show` abre o histórico de revisões e indica se a evidência está disponível. Experimente rodar o comando de retomada em outro chat, no mesmo checkout e ambiente. Use `memory status` para conferir conflitos antes de seguir.

## Instalação

O comando de entrada do repositório é `node bin/pathos.mjs`. Rode `npm run pathos -- status` no checkout ou instale a skill copiando o conteúdo de `skill/` para o diretório de skills do cliente com o nome `pathos`. Para Codex e Claude Code, esses diretórios normalmente são `~/.codex/skills/pathos` e `~/.claude/skills/pathos`. Invoque `$pathos` no cliente que carrega a skill ou execute o CLI diretamente.

Num projeto de trabalho, comece com `memory init <project>`. Depois, rode a prévia dos hooks no checkout do PATHOS, confira as mudanças e aplique se quiser.

```sh
node skill/bin/memory-install.mjs codex --preview
node skill/bin/memory-install.mjs codex --apply
```

O instalador também aceita `claude` e `antigravity`. Siga o fluxo de confiança do cliente. Instale a partir de um local estável, pois o hook aponta para o script ali. Para reverter, remova as entradas do PATHOS ou restaure o backup do instalador se o arquivo não tiver mudado desde então. Num cliente sem hooks automáticos, rode `memory resume` na abertura e `memory record` nos marcos. Veja a [implementação dos hooks](skill/bin/memory-hook.mjs) e o [guia de configuração](skill/references/continuous-memory.md).

## O que o PATHOS registra

```mermaid
flowchart LR
    Guide["PATHOS.md"] --> Chat["Agent / Agente"]
    Chat -->|"record"| CLI["PATHOS CLI"]
    CLI --> DB[("Local SQLite / SQLite local")]
    DB -->|"resume"| CLI
    CLI --> Hooks["Hooks"]
    Hooks --> Chat
    CLI -->|"reviewed export / exportação revisada"| Transfer["JSON"]
```

- **Guia do projeto.** Guarde objetivos, preferências de trabalho e padrão de prova em `PATHOS.md`. No cadastro, o arquivo pode entrar como referência ainda sem verificação. Comece pelo [modelo de handoff](skill/references/pathos-handoff-template.md).
- **Registros de trabalho.** Decisões aprovadas, testes observados, pendências e próximos passos ficam no SQLite local. Um teste pode ter branch ou escopo, ambiente, build, resultado observado e evidência. A retomada padrão tem cerca de 8 KB, para o próximo chat se orientar e abrir os registros relevantes.
- **Revisões e trabalho paralelo.** Reimportar um evento é idempotente. Um pai explícito cria uma revisão. Duas revisões incompatíveis do mesmo pai ficam visíveis até a resolução com `memory resolve`. Worktrees compartilham o projeto pelo diretório comum do Git. Testes em ambientes diferentes mantêm resultados próprios.
- **Provas e transferência.** `memory show <id>` indica se a prova local está disponível. A exportação JSON revisada leva os registros portáteis. No destino, cadastre o mesmo ID de projeto antes de importar. Se a evidência existir apenas na máquina de origem, aparece como indisponível.

No diretório do exemplo, gere a prévia, revise o conteúdo e só então grave um novo arquivo de exportação:

```sh
node ../../bin/pathos.mjs memory export
node ../../bin/pathos.mjs memory export --out ../../.pathos/lighthouse-transfer.json --reviewed
```

Use `memory import --file <bundle>` no projeto de destino. Veja os [comandos e contratos da memória](skill/references/continuous-memory.md) e a [implementação em SQLite](skill/bin/memory.mjs).

## Telemetria e PATHOS PANNEL

`pathos usage sample opening` lê a telemetria nativa do cliente em um marco. O Codex pode identificar o chat atual por `CODEX_THREAD_ID`. Para um registro específico, use `--client` e `--session`. Compare deltas dentro da mesma sessão. Entrada, cache lido, cache gravado e saída ficam separados. Raciocínio faz parte da saída. Contexto mede a ocupação da janela, e a cota vem do limite de conta informado pelo cliente.

No Codex, a estimativa segue o modelo, a modalidade de serviço e a faixa de contexto de cada requisição. Eventos separados de compactação são ligados pelo ID da resposta e cobrados uma vez na estimativa. O contador nativo fica disponível junto da divisão por modelo. O USD usa as [tarifas públicas da API](skill/references/openai-rates.json) e informa cobertura e premissas. Standard é a referência quando a modalidade está ausente. Se a cobertura for parcial, a leitura informa o valor coberto. Estimativa de API e cota da conta ficam em campos próprios. Veja o [cálculo do Codex](skill/bin/usage-codex.mjs) e o [formato da amostra](skill/references/continuous-memory.md).

O painel no navegador mostra os marcos salvos. O **PATHOS PANNEL** é o navegador de sessões e rodadas no Windows x64. Na raiz do repositório, com Tkinter disponível:

```powershell
Set-Location windows
npm ci
python -m pip install -r requirements.txt
python painel.pyw
```

Selecione Codex, uma sessão e uma rodada. A conferência mostra o relatório histórico, os tokens nativos, os tokens separados de compactação e o saldo daquela rodada.

![PATHOS PANNEL com sessão sintética do Codex e conciliação por rodada](docs/pathos-pannel-example.png)

## Limites conhecidos

| Cliente | Integração verificada |
| --- | --- |
| Codex Desktop no Windows | Abertura real, retomada após compactação e amostra nativa. Conciliação de sessão e rodada verificada no painel Windows. |
| Claude Code | Contratos dos hooks de abertura e pré-compactação testados com dados sintéticos. Validação ao vivo de ponta a ponta pendente. |
| Antigravity | Checkpoint de abertura recebido numa execução real. Resposta completa e leitura de uso na mesma rodada ainda pendentes. Contratos de saída dos hooks testados com dados sintéticos. |
| macOS | O CLI portátil e o fluxo manual estão disponíveis. Transferência do PATHOS e ensaio dos hooks num Mac ainda pendentes. |

O painel Windows lista Codex e Claude Code. A conciliação por rodada acima se aplica ao Codex. O CLI também lê a telemetria compatível do Antigravity. Os esquemas e hooks dos clientes podem mudar. Confirme a retomada num chat novo antes de depender de um hook automático. Se um hook falhar, o último checkpoint válido continua acessível pelo CLI.

## Segurança

Registros e amostras de uso ficam armazenados localmente. Exportações revisadas levam registros estruturados e omitem logs nativos de consumo e caminhos locais de evidência. Revise a prévia para encontrar informações privadas específicas do projeto antes de transferir. Mantenha segredos e transcrições completas fora dos registros. O painel no navegador escuta apenas no endereço local de loopback.

O extrator opcional de propostas funciona com dados sintéticos offline. Uma chamada à Cerebras exige aprovação pelo hash do trecho revisado, tarifa explícita e limite de gasto. As sugestões ficam como propostas até revisão. Veja o [guia de exportação e extração](skill/references/continuous-memory.md) e a [política de segurança](SECURITY.md).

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
