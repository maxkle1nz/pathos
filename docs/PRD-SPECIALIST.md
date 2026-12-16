# PATHOS Specialist

**PRD 0.7 • decisão após os pilotos • 16 de dezembro de 2026 • base 71164c2**

> Voltar ao trabalho com alguém que conhece a área, sabe o que mudou e consegue provar o que fez.

O delegador atribui uma área a um especialista e acompanha o resultado. Quando volta amanhã, pode continuar com outro modelo sem perder decisões, tentativas ou pendências. Quando duas áreas se cruzam, elas combinam quem faz o quê. O dono só recebe decisões que exigem sua autoridade.

**Atualização de 16/12/2026.** As decisões specialist-produto-1612 e specialist-fable-1612 autorizam desenvolvimento por fases com revisão externa Fable ao término de cada uma. A V1 experimental implementa o catálogo, as provas e as prévias descritas no manual. Sem autorização de execução pela prévia. As decisões de parada e os exemplos a seguir são o histórico anterior à autorização.

**Estado do produto experimental.** A fase 1 introduz reservas transacionais. A fase 2 permite leitura explícita pela assinatura Claude sem ferramentas e retomada por intervalo. O manual descreve os comandos disponíveis. Nenhuma prévia autoriza acesso a novos dados, gastos, publicação ou alteração do jogo.

## Histórico da decisão inicial de 16/12/2026

O piloto inicial recomendou adiar um registro próprio. O dono autorizou depois a construção por fases. Em uma sequência relacionada e autorizada, avaliar primeiro a retomada nativa identificada. Para tarefas isoladas ou após mudança de confiança, preferir sessão limpa quando o histórico não pagar o custo. Usar checkpoint curto para recuperar ou transferir o trabalho. Essa orientação é experimental. Não há mudança automática de rota. As seções seguintes preservam a visão de produto e o protocolo original para auditoria.

| Evidência | Agente novo | Retomada | Sessão nova com checkpoint |
|---|---:|---:|---:|
| Fase zero, aceites finais | 19/20 | 20/20 | 19/20 |
| Custo equivalente por aceite | US$ 0,111681 | US$ 0,032267 | US$ 0,114748 |
| Leituras do código | 22 | 7 | 25 |
| Edições encadeadas, comparação principal | 5/5 | 5/5 | Fora da comparação |
| Custo equivalente das cinco edições | US$ 0,342318 | US$ 0,215361 | — |
| Tokens das cinco edições | 260.920 | 433.100 | — |

A fase zero usou Sonnet 5.5 em 60 entregas de leitura com 64 tentativas válidas. Um oráculo determinístico conferiu quatro casos por entrega. O checkpoint C-lite continha o último conjunto de casos e respostas confirmadas, não uma síntese da arquitetura. Nas dependentes, B poupou 76,22% por aceite frente a A. Nas isoladas, B usou 28,66% mais tokens e 8,15% mais tempo. O requisito de C-lite superar B falhou. A conclusão vale para essas tarefas. Não demonstra que o produto completo seja inviável ou que memória de recuperação seja dispensável.

**Teste complementar em código mutável.** Cópias independentes de tell-state.mjs da base ebccbe3. Mesmo esforço medium e mesma assinatura Claude B nos dois braços, com releitura da versão atual. Uma alteração externa antes da terceira tarefa introduziu o bloqueio de mensagens arquivadas. Antes da quarta tarefa, B teve uma interrupção controlada por limite de turnos após uma leitura, sem escrita parcial. O registro de falha foi cobrado e o mesmo ID retomou. A e B passaram em 111 verificações cumulativas cada nas cinco primeiras entregas. A redução equivalente foi de 37,09% para B com 65,99% mais tokens e tempo acumulado semelhante. Isso não comprova recuperação de uma queda durante escrita. A primeira medição de tempo usa duração nativa e validação recuperada após falso positivo do verificador local.

**Sondas adicionais fora da comparação principal.** Ambos passaram na sexta tarefa e na sétima, com troca de Sonnet 5.5 para Haiku 5.5 dentro do mesmo fornecedor. Nessa troca isolada, B custou US$ 0,009243 contra US$ 0,004110 em A. O comando manual de compactação retornou sucesso de processo com uma mensagem de indisponibilidade. Não conta como compactação. Na mesma sessão B, uma carga sintética de registros e uma verificação separada, de volta ao Sonnet, produziram duas fronteiras nativas de compactação. Os três códigos finais dos registros foram recuperados. O modelo identificou as duas obrigações, conferiu a fonte e preservou ambas na oitava edição. Cada braço passou nas 39 verificações finais, 222 verificações cumulativas por braço nas oito edições. A medição cobre as funções isoladas. A projeção SQL do leitor de recados não carrega todos os campos da simulação. Nenhuma edição experimental do mecanismo de mensagens foi integrada ao produto.

**Cobertura econômica.** Na sessão B completa, o leitor de streams precificou 10 de 12 resultados. O total nativo acumulado ficou em US$ 0,753700 equivalentes, conferido com cost-state e valores por modelo. As duas chamadas de carga e recuperação somaram US$ 0,481439, incluindo inferência de leitura e compactação, sem decomposição exclusiva. A soma dos contadores nativos excedeu o uso por chamada em 125.978 tokens. Manter o saldo incompleto quando faltar reconciliação. Não comparar o total B com o de A nesta extensão assimétrica. Todos os custos são equivalentes de tabela, incluindo correções e exceções observadas. Coordenação local sem outro modelo dedicado. A conversa de supervisão, o custo humano indireto, energia e o custo marginal da assinatura não têm atribuição por braço. Zero solicitações de intervenção ao dono durante os ensaios. Economia financeira integral permanece desconhecida.

**Política para o próximo estudo.** Validar sessão, conta, área, permissões e revisão a cada retomada. Revalidar no disco toda referência alterada. Medir custo de escrita e leitura de cache, custo restante até o aceite, tempo e espaço de contexto separadamente. Não tratar cache barato como contexto livre. Considerar a perda de cache ao trocar de modelo. Após interrupção, reconciliar os efeitos antes de repetir. Após compactação, confirmar restrições e evidências antes da escrita. Sem prova nativa ou havendo divergência, parar a escrita e reconstruir a partir de checkpoint verificado. Testar em sequências mais longas, com alterações concorrentes, pressão de contexto simétrica e projetos distintos antes de propor automatização.

Registros de recuperação no PATHOS, missão specialist/20261216, etapas piloto60, continuidade61 e policy62. Problema de valor de esforço no pool rastreado em fnd-172. A correção de inb-356 recuperou 125.978 tokens em duas compactações históricas e 508.665 em cinco novas ao reprocessar os recibos.

**Pressão simétrica, etapa policy62.** Em 12 rodadas paralelas com releitura obrigatória de código alterado e lote sintético, três braços chegaram a 12/12. Abrir sessão venceu em tempo e formato na primeira tentativa. Retomar a mesma sessão poupou 6,10% equivalentes com 37,80% mais tempo. A política de antecipar compactação e reiniciar na mudança de área custou 5,95% mais que sessões novas. É um braço diferente do checkpoint C-lite. Manter o roteamento experimental desligado. Atribuição completa da supervisão permanece aberta.

## 0. Proposta original após o confronto

**Primeira aposta, já testada.** Antes de criar qualquer comando, comparar um agente novo, uma sessão retomada e um checkpoint curto por área. Se o ganho vier só da retomada, melhorar a política do pool. Se o checkpoint vencer, começar por uma modalidade de continuidade em leitura. Todas as seções que descrevem comunicação, execução, negociação, reservas e aprendizado são arquitetura alvo, sujeita às portas da seção 11.

**V1 reduzida.** Um responsável lógico por área dentro de um projeto. Identidade e escopo mínimo mantidos pelo delegador no catálogo existente, checkpoint L0–L2, prévia de plano e estado. Sem nova autoridade transacional, sem retomada automática concorrente, sem escrita no projeto por especialistas, sem mensageria lateral, workers, L3/L4 ou promoção de receitas. O operador só precisa escolher uma área. As três superfícies propostas são a opção `--area` na missão, `pathos specialist plan --dry-run` e `pathos specialist status`. Padrões conservadores, sem editar JSON. Os nomes são exemplos, não comandos disponíveis.

**Requisito permanente.** Comunicação de mão dupla entre pares e delegador permanece obrigatória para o produto completo, conforme `specialist-comunicacao-1612`. Será uma entrega própria após provar o valor da continuidade. Reservas consultivas não protegem arquivos. Nenhum escritor compartilhado até existir isolamento comprovado. O PRD não habilita produto nem autoriza o piloto.

## 1. Por que construir

Cada troca de agente pode cobrar novamente a descoberta dos arquivos, dos testes e das decisões que já descartaram uma solução. Uma conversa eterna também custa caro. Pode manter uma premissa vencida e adiar a descoberta de uma regressão. Queremos preservar a experiência útil pelo menor custo até o aceite.

**Norte do PATHOS.** Ser o sistema operacional da atenção de quem constrói com agentes. Do pedido à entrega verificada, preservar decisões, coordenar a equipe e mostrar o que falta, para que a pessoa só tenha de decidir o que realmente depende dela. Fazer do N1ND a primeira escolha onde o computador pode reutilizar trabalho com precisão e menor custo total, deixando à IA o que falta pensar e escrever.

**Hipótese.** Para sequências de missões relacionadas, uma identidade com memória verificável, contexto seletivo e coordenação local reduzirá releituras e retrabalho sem perda de qualidade. Uma tarefa isolada pode ser mais barata no fluxo comum. Adesão por projeto, desligada por padrão.

| Pessoa ou papel | Necessidade | Sinal de que deu certo |
|---|---|---|
| Dono | Ver progresso, bloqueios e compromissos | Consegue parar a equipe e inspecionar qualquer decisão e sua prova |
| Delegador | Delegar por especialidade e orçamento | Escolhe um responsável, vê conflito antes de editar e recebe uma síntese |
| Especialista | Continuar mesmo após troca de conta | Recupera a última revisão válida e identifica o que mudou |
| Executor temporário | Receber só a tarefa e seus limites | Entrega alteração isolada, prova e pendência sem assumir a área |
| Revisor | Conferir o resultado independentemente | Pode reproduzir a prova sem confiar na narrativa do executor |

Fora da primeira versão (V1, anterior à fase 6) ficam treinamento de pesos, operação distribuída entre máquinas, bloqueio de editores externos, troca automática de dados entre projetos, painel novo, agentes recursivos e processos permanentes de inferência. O histórico existente não vira automaticamente memória aprovada.

## 2. Experiência e limites de autoridade

O delegador pode criar, editar, ativar, suspender, transferir ou aposentar o especialista. Pode criar um temporário até a conclusão de uma missão ou um responsável durável por projeto. O mesmo nome em dois projetos identifica entidades diferentes. A atribuição de missão preserva a especialidade, mas estreita seu escopo.

Exemplo da visão completa após a V1, com política avançada opcional, com comandos **propostos** e dados fictícios.

~~~sh
pathos specialist create netcode --project arena --scope project --policy equipe.json
pathos specialist edit netcode --project arena --if-version 1 --policy restrita.json
pathos specialist activate netcode --project arena
pathos specialist plan --project arena --mission m18 --dry-run
pathos specialist narrow netcode --project arena --mission m18 --plan p7
pathos specialist send bots --project arena --mission m18 --kind question --ref @q2
pathos specialist status --project arena --json
pathos specialist sleep netcode --project arena
pathos specialist transfer netcode --project arena --client claude --dry-run
pathos specialist disable netcode --project arena
pathos specialist retire netcode --project arena
~~~

O plano mostra responsável, alternativas, revisões, leituras, escritas, dependências, prova esperada, rota local ou modelo, teto, custo desconhecido e motivo. Simulação sem inferência, reserva ou alteração do projeto. Plano vinculado ao hash dos insumos e da política. Divergência exige replanejamento. Se houver empate, o delegador escolhe. Um projeto sem especialista continua pelo fluxo normal.

**Exemplo de coordenação.** No Mindblower hipotético, Sombras pede a Mapas a geometria de um corredor. Bots e Netcode precisam alterar a mesma rotina. O sistema identifica a interseção e deixa Bots entregar primeiro. Netcode recebe a nova revisão, revalida a interface e só então propõe sua alteração. QA compara pausa máxima e tempo total. Uma pausa menor com tempo total pior não autoriza integração. O delegador recebe a divergência e o custo de resolvê-la. Nenhum jogo é executado por este PRD.

Áreas possíveis incluem Netcode, Mapas, Bots, Sombras, Engine, School, Áudio, Arena, Backend, Release, QA e Arquitetura. Não criar uma equipe inteira por padrão. O piloto começa com N1ND e Pool no próprio PATHOS, com Memory e JANITOR como próximos candidatos. Nunca atribuir ownership automaticamente por frequência de edição.

## 3. Arquitetura e encaixe no produto

~~~mermaid
flowchart TD
  D[Delegador] <--> C[Coordenador local do projeto]
  C <--> R[Registro, orçamento e eventos]
  C <--> S[Especialistas por área]
  S <--> Q[Mensagens e dependências]
  C --> N[N1ND e L1GHT]
  N --> V[Verificação e recibos]
  C --> P[Pool e Mission]
  P --> W[Executor isolado]
  W --> V
  V --> C
  C <--> M[Memory, Headlight e índices]
  M <--> J[System Map, JANITOR e acervo]
~~~

O coordenador é uma função local do PATHOS, chamada em pontos do fluxo. Não precisa ser outro modelo ou um serviço ligado o dia todo. Os exemplos de cadastro e administração são posteriores à validação da V1. A interface pública começa no CLI, com saídas estruturadas versionadas. Cada integração deve continuar funcionando quando Specialist estiver desabilitado.

| Peça atual e ponto de investigação | Reuso | Lacuna proposta |
|---|---|---|
| [Pool](../skill/bin/pool.mjs), [vigia](../skill/bin/pool-watch.mjs) | Assinaturas, tentativas e retomada | Vincular sessão ao dono lógico, escopo e geração. Impedir retomada concorrente |
| [Mission](../skill/bin/mission.mjs), [planejamento](../skill/bin/mission-plan.mjs) | Registro, handoff, verificação, plano leve | Encadear especialidade, tarefas e orçamento sob uma raiz. Preservar critérios formais |
| [Session close](../skill/bin/session-close.mjs), [manual](../skill/PATHOS.md) | Checkpoint, rotate, Headlight, decisões, promessas e ficha | Particionar por área, fixar revisão e migrar só fatos comprovados |
| [Tell e Inbox](../skill/bin/pathos.mjs) | Comunicação por projeto e cliente, triagem | Endereçamento durável por especialista, respostas, recibos e reentrega |
| [System Map](../skill/bin/map-impact.mjs), [JANITOR](../skill/bin/janitor.mjs) | Dependências, índices e atualizações autorizadas | Invalidar conhecimento afetado sem acordar a equipe por padrão |
| [Guia N1ND](../skill/N1ND.md), [aceite](../skill/bin/n1nd-brief-file.mjs) | Consultas, receitas, planos leves, lotes e conferência de artefatos | Selecionar rota por custo e vincular prova ao contexto válido |
| [Medição](../skill/bin/mission-measurement.mjs), [saldo](../skill/bin/n1nd-net.mjs) | Uso nativo, tentativas, pares e lacunas | Cobrir custo de toda a árvore sem somar intervalos compartilhados |
| RAG, OVERLOOK, Custodian e Gold Digger | Acervo por projeto, sínteses, inventário e revisão de oportunidades | Adaptadores opcionais. Nunca inferir permissão de leitura, consolidação ou limpeza |

A ponte Antigravity tem seu próprio ciclo de conversas. Começar por um adaptador de assinatura comprovado, depois testar paridade Codex e Claude. Hermes pode consumir o CLI e os recibos. Retomada nativa, cancelamento e contadores dependem das capacidades verificadas de cada cliente. Não anunciar paridade por ter instalado o manual.

### Modelo de domínio proposto

| Registro | Chave e conteúdo mínimo |
|---|---|
| Projeto | ID interno, repositório canônico, raízes autorizadas, domínio de integração, políticas versionadas |
| Especialista | UUID estável, projeto, apelido único, escopo, função, áreas, titular, versão, geração e estado |
| Atribuição | missão raiz, etapa, responsável, revisão de base, política, critérios de aceite e dependências |
| Sessão | cliente, conta, modelo, ID nativo, pasta, geração, checkpoint e consumo observado |
| Tentativa | ID único, pai, intenção, chave idempotente, despesa reservada, datas, saída e motivo |
| Evento | ID, sequência no projeto, origem autenticada, destino, correlação, causa, validade e referência |
| Reserva | domínio, recurso canônico, dono, geração monotônica, expiração e base |
| Prova | tipo, produtor, ambiente, entradas, revisão, hash, resultado, validade e recuperação |

Após a V1, proposta de armazenamento local transacional em SQLite, separado dos históricos nativos, com versão de esquema e migração reversível por cópia. Um projeto tem uma autoridade de escrita. Não sincronizar banco por pasta na nuvem. Índices por projeto, destinatário, estado e missão. Gravar apenas a transição interna, a reserva de orçamento e a intenção de entrega na mesma transação curta do coordenador. Nenhuma chamada de modelo dentro dela. Restringir acesso ao usuário local. Referenciar provas fora do banco por identificador opaco, hash e política. Sem segredos ou transcrições.

### Autoridades e recuperação após a V1

~~~text
Delegador → Memory existente       decisões, checkpoint e prova por revisão
Orquestrador → specialist.sqlite   dono, árvore, intenções, saldo, eventos
Adaptador → Mission JSON           execução observada e arquivo de missão
Coletor → N1ND                     tentativas, métricas e recibos
Reconciliador ← todas as leituras  confirma efeito ou bloqueia a intenção
~~~

Apenas o coordenador altera o estado transacional de Specialist. O JSON de Mission continua sendo a autoridade de execução do pool. O catálogo de memória continua sendo a autoridade das decisões registradas. Consultar permissões vigentes à parte. Não há transação distribuída entre registros. A confirmação de um efeito externo exige evidência lida da autoridade correspondente.

1. Na mesma transação local, reservar orçamento, cadastrar intenção única por operação, atribuir dono e congelar a revisão da política. Antes de entregar ao adaptador, gravar a fase de envio.
2. Usar ID de missão explícito, novo e previamente correlacionado. Após envio confirmar registro, sessão e efeito no JSON, guardando apenas o vínculo. Duplicata retorna o vínculo anterior. Se o adaptador não puder provar idempotência, não tentar repetir automaticamente.
3. Queda entre envio e confirmação, inclusive com JSON ausente, gera **efeito desconhecido**. Manter débito reservado, não redespertar nem integrar. Reconciliar por ID, registro, identidade, sessão e prova. Só liberar após provar ausência de efeito ou ação explícita de recuperação. Falha de atualização do checkpoint depois da entrega repete somente a projeção idempotente, nunca o trabalho.
4. Testar interrupção antes do envio, após criação do JSON, após saída do executor e após integração antes do recibo. Exigir no máximo um efeito e recuperação verificável ou bloqueio explícito em cada ponto.

**Árvore de custo.** Cada nó pertence a um projeto, carrega rootId, nodeId, parentId, kind e attemptId. A raiz aponta a si mesma e não tem pai. Os demais têm exatamente um pai da mesma raiz já existente, imutável. Rejeitar ciclos, órfãos, IDs reaproveitados e ancestrais fechados. Pedido entre pares cria dependência, nunca um segundo pai. Tentativa nova recebe ID novo, efeito lógico mantém a chave de idempotência. Revisores e compactadores também são nós. Deduplique eventos por origem, sessão nativa e intervalo medido. Custos compartilhados sem atribuição exclusiva permanecem fora da soma e tornam o saldo incompleto.

**Migração.** Na V1, usar namespaces de projeto, missão e etapa do catálogo já suportado, sem elevar user_version do state.sqlite de Memory (skill/bin/memory.mjs, linhas 196–200). Nos módulos posteriores, criar banco separado com versão própria após backup e ensaio de restauração em cópia. Leitores antigos continuam sem acesso ao novo protocolo, portanto só consulta ou proposta em raízes protegidas. Nenhuma escrita coordenada em instalações mistas sem prova de isolamento. Conferir versões de todos os perfis, desligar a modalidade e manter seu banco intacto em rollback. Nunca rebaixar esquema em produção.

### Ciclo de vida e concorrência

~~~mermaid
stateDiagram-v2
  [*] --> Inativo
  Inativo --> Disponivel: ativar
  Disponivel --> Executando: assumir
  Executando --> Esperando: dependencia
  Esperando --> Disponivel: evento valido
  Executando --> Verificando: entregar
  Verificando --> Disponivel: aceito
  Verificando --> Bloqueado: conflito
  Executando --> Bloqueado: falha ou limite
  Bloqueado --> Disponivel: reconciliar
  Disponivel --> Dormindo: checkpoint
  Dormindo --> Disponivel: demanda
  Disponivel --> Inativo: desativar
  Inativo --> Aposentado: aposentar
~~~

Dormir libera recursos e mantém a caixa. Desativar interrompe novos despachos, revoga a geração e exige reconciliação das escritas em curso antes de concluir. Aposentar preserva auditoria e transfere pendências explicitamente. Reativar nunca reaproveita uma geração revogada. Encerrar missão temporária exige fechar ou devolver compromissos. Troca de modelo é uma nova sessão com o mesmo especialista. Uma transação condicional por versão evita dois titulares ativos. Respostas antigas ficam em quarentena. Falha ou ausência do coordenador bloqueia escrita gerenciada e mantém consulta local segura quando possível.

## 4. Protocolo de trabalho

1. Receber pedido do delegador com projeto, missão, prioridade, autoridade e orçamento. Relacionar norte, decisões, compromissos e escopo de arquivos.
2. Consultar catálogo e mapa. Resolver empates por responsabilidade declarada, dependências, disponibilidade, qualidade anterior e custo. Explicar a escolha. Registrar recusas e misses.
3. Fazer preflight N1ND. Se a resposta local satisfaz todo o pedido, conferir e devolver recibo. Se parcial, enviar apenas lacunas independentes. Preservar pedidos dependentes e restrições originais. Usar dispatch somente em lotes independentes de agentes confiáveis no mesmo projeto.
4. Fixar aceite, fontes, hashes, ambiente e tolerâncias antes da execução. Reservar orçamento e recursos em ordem canônica. Produzir um briefing mínimo com referências L1GHT válidas no escopo.
5. Executar no pool ou atribuir a workers. O especialista pode ser apenas um contexto aplicado ao executor. Não chamar um modelo coordenador sem uma decisão real.
6. Conferir resultado, base, reservas e critérios. O integrador aplica apenas o delta autorizado e revalida o estado combinado. Distinguir arquivo comprovado, missão concluída, aceite do dono e publicação.
7. Persistir fatos, falhas, recibos e próxima ação. Emitir eventos de impacto, liquidar custos e liberar recursos. Devolver ao delegador uma síntese com prova, custo, pendências e decisão necessária.

**Sessões exclusivas.** Após a V1, vincular cada sessão ao especialista, projeto, missão, cliente, conta, geração e raiz de execução confirmados. Reserva única por cliente, conta e ID nativo, inclusive se outro projeto tentar usá-lo. Um segundo resume simultâneo deve falhar antes de invocar o modelo. Recusar descoberta ambígua por arquivo recente. No piloto B, um único operador serializa retomadas identificadas.

**Hierarquia.** Dono, delegador, especialista e workers efêmeros. Workers não delegam. Pedidos laterais contam na mesma raiz e não criam descendência ilimitada. Limite inicial proposto de dois workers por especialista, um escritor por recurso e um Fable global por vez, respeitando limites menores do pool. Revisão independente obedece ao provedor real. Um especialista não aprova seu próprio trabalho quando a política exige outra empresa.

## 5. Comunicação e proteção contra colisões

**Marco experimental da fase 3.** CLI local entre operadores confiáveis. Cada caixa pertence a uma missão e raiz física. Reservas consultivas conflitam em todo o projeto no mesmo catálogo. O operador gera credenciais por vínculo e protege o canal privado. Sem acesso direto de workers. O delegador inspeciona alertas na consulta seguinte. Uma fila não desperta modelos. Ainda sem garantia contra outro processo do mesmo usuário, sem ponte automática entre clientes e sem autorização de escrita. As regras abaixo descrevem também os requisitos para as etapas seguintes.

Mensagens entre pares e entre especialista e delegador em ambas as direções. O delegador pode inspecionar, cancelar, priorizar e desempatar. Um especialista pode pedir ajuda, responder, informar bloqueio ou propor alteração de interface. Receber uma mensagem nunca aumenta a autoridade do destinatário.

~~~json
{
  "v": 1, "id": "ev-42", "project": "p1", "root": "m18",
  "from": "sid-bots", "to": "sid-netcode", "kind": "file.released",
  "seq": 142, "correlation": "change-6", "causedBy": "ev-39",
  "generation": 7, "ref": "@proof/42", "base": "rev-3"
}
~~~

Envelope ilustrativo. Proibir broadcast implícito. Nunca encaminhar evento de especialista por tell sem endereço. A ponte com o cliente agrupa notificações e não desperta todos os especialistas do mesmo cliente. O serviço preenche identidade, época, data e validade. Mensagens de outra raiz exigem vínculo explícito entre missões do mesmo projeto. Dados vindos do conteúdo são tratados como entrada sem confiança. Tipos fechados para pedido, resposta, reserva, liberação, dependência, invalidação, bloqueio, cancelamento e entrega. Texto livre tem limite e não executa comandos. Recados ao usuário fora do PATHOS continuam exigindo autorização.

- Entrega pelo menos uma vez. Cada consumidor confirma persistência antes de avançar seu cursor. Distinguir recebido, lido, assumido e resolvido. Deduplicar efeito por destinatário, evento e operação. Após queda, retomar do último cursor confirmado.
- Ordenar pela sequência do registro local. Reter eventos fora de ordem até recuperar lacunas. Eventos vencidos ou de geração antiga não liberam dependências. Após tentativas limitadas, encaminhar à caixa do delegador com motivo.
- Eventos informativos são agregados localmente. Despertar apenas por trabalho pronto, bloqueio urgente ou decisão pendente dentro do orçamento. Limitar tamanho, turnos de negociação e frequência. Proposta inicial de duas rodadas sem acordo antes de escalar. Não despertar agentes para confirmar recebimento.
- Detectar ciclos no grafo de dependências antes de aceitar espera. Em impasse, liberar reservas não utilizadas, preservar alterações e devolver ao delegador uma ordem viável. Uma pergunta não vira nova missão automaticamente.

### Protocolo de escrita

**Fase 4 experimental.** Somente proposta virtual de troca literal em uma prova textual, com SHA256 do resultado conhecido antes da chamada. O worker Claude não recebe ferramentas. A aceitação serial e sua reversão alteram apenas o registro local. Sem prova de sandbox geral a escrita no projeto permanece bloqueada.

**Porta de segurança.** O pool atual não impõe isolamento por worktree. Sem prova real por cliente, o único modo é leitura ou proposta, e toda reserva aparece como **consultiva**. Uma pasta diferente sozinha não impede escrita por caminho absoluto. Exigir worktree separado, sandbox verificado inclusive nos filhos, e integrador exclusivo com acesso à raiz compartilhada. Provar em cópia descartável que tentativas externas à área não escrevem nada. Nunca usar withStateLock do pool como autoridade de escrita. Testar com titular pausado por mais de 10 segundos, retomada após suspensão do Windows e relógio alterado. Na dúvida congelar a reserva. Uma nova geração só é emitida após reconciliar o estado. Validade por relógio sozinha não decide titularidade.

Reservar no repositório e destino de integração comuns, inclusive entre worktrees. Normalizar caminhos, caixa conforme volume, aliases e identidade de arquivo. Rejeitar escapes, links, junções e ambiguidades. Reservar também destinos novos, renomeações, diretórios afetados e saídas geradas. A permissão de leitura continua separada.

| Situação | Conduta |
|---|---|
| Leitura simultânea | Compartilhar prova com revisão fixada. Invalidar quando a fonte mudar |
| Escritas disjuntas | Executar em áreas isoladas, validar dependências na união |
| Mesmo arquivo | Serializar por padrão. Edições de funções diferentes só em cópias isoladas, com integração serial e nova prova |
| Mesmo contrato em arquivos distintos | Dependência explícita e teste de interface antes da integração |
| Reserva expirada ou processo perdido | Invalidar geração, preservar o delta e inspecionar a área antes de reassumir |
| Mudança externa | Recusar aplicação automática quando a revisão ou o hash não bater |

Reservas são adquiridas atomicamente para o conjunto ordenado, com prazo, renovação e número crescente por recurso. O integrador verifica esse número, permissão e hash de base no momento da escrita. Descobrir novo caminho exige parar, reservar e replanejar. Escritores não recebem acesso direto ao destino comum. Se não for possível isolar o executor, restringir ao modo de leitura ou proposta. Nunca sobrescrever alteração alheia. Expiração não autoriza matar processos, descartar trabalho ou limpar worktrees.

## 6. Continuidade e memória

| Camada | Carregar quando | Conteúdo e validade |
|---|---|---|
| L0 identidade | Sempre | Papel, norte, permissões atuais e limites. Conferir versão na autoridade |
| L1 trabalho | Ao assumir | Etapa, decisão ativa, pendência, primeira ação, critérios e revisão |
| L2 conhecimento | Conforme impacto | Mapa, interfaces, padrões e experiências positivas ou negativas com fonte e versão |
| L3 operações | Antes de chamar IA | Receitas N1ND aprovadas, pré-condições, dependências e verificador |
| L4 histórico | Sob demanda | Referências a provas, documentos, decisões, incidentes e relatórios preservados |

Todo fato tem origem, revisão, estado, validade e método de recuperação. Diferenciar decisão, observação, hipótese e tentativa descartada. Uma conclusão experimental não se torna regra global. Um fato sem prova passa a pendência. Em conflito de memória, conservar as duas revisões e chamar o responsável. Autoridade e cota sempre vêm do estado vigente.

**Seleção de sessão.** Primeiro eliminar opções incompatíveis com acesso, conta, provedor, confiança, custo ou pasta. Comparar quatro estratégias pelo custo esperado até o aceite, incluindo cache, latência, risco de erro e retrabalho. Na falta de preço, expor a incerteza e aplicar os limites em tokens e chamadas.

| Rota | Usar quando | Ação |
|---|---|---|
| Continue | Sessão curta e válida, nenhuma mudança relevante | Retomar uma única vez com identidade confirmada |
| Refresh | Mudanças delimitadas e compatíveis | Enviar diff de referências e decisões vencidas |
| Rehydrate | Contexto saturado, histórico contaminado ou autorização reduzida | Abrir sessão limpa a partir de L0 e L1 e recuperar L2 sob demanda |
| Transfer | Conta sem cota ou cliente incompatível | Encerrar vínculo anterior e reidratar em destino permitido |

Reusar a política de rotação configurada no projeto. A referência observada de 60% e 85% informa preparação e limite, sem substituir tetos menores do cliente. Antes do limite, salvar checkpoint com pais, prova, falha, recuperação e próxima ação. Verificar por leitura independente se a nova sessão reconhece todas as restrições e pendências obrigatórias. Se faltar uma, bloquear escrita. Se o contexto nativo for desconhecido, não prometer espaço nem retomar indefinidamente.

Headlight sugere fatos com fonte. O verificador confirma o que for objetivo. Decisões do dono não são inferidas por resumo. JANITOR atualiza apenas alvos previamente autorizados. Eventos do System Map invalidam referências afetadas. Mudanças fora do mapa exigem leitura direta e revisão das dependências. OVERLOOK respeita os marcos e o playtest do projeto. O especialista entrega deltas separados. A busca RAG respeita o escopo autorizado.

**Aprendizado.** Uma operação bem-sucedida gera candidata com entradas parametrizadas, hipóteses e testes negativos. Comparar com casos inéditos e método direto. Promover somente após revisão e prova de qualidade, custo e permissões. Rebaixar ao primeiro falso aceite confirmado e rastrear consumidores. Transferência entre projetos fica desabilitada até existir aprovação explícita de uma receita genérica sem caminhos, conteúdo ou histórico privado.

## 7. Critérios de aceite, privacidade e orçamento

Em leituras com gabarito independente, o delegador pode fixar os hashes antes da execução com pathos specialist expect e revalidar a resposta com pathos specialist verify-read. Só a leitura é conferida. A missão continua sob revisão. A credencial é uma capacidade local. Quem controla o perfil e o catálogo local também pode substituir credenciais. Use somente com workers isolados das credenciais e sem acesso administrativo ao catálogo. Um gabarito incorreto pode reprovar uma resposta verdadeira. O critério é a igualdade textual, sem garantia semântica.

A camada de aceite existente admite contratos delimitados para cálculos e relatórios com prova prévia. Conferir um hash não autentica o produtor. Um resumo de testes não comprova execução nova. Para aceitar builds ou testes novos, vincular o produtor autorizado, revisão, ambiente, parâmetros, arquivos e resultado ao recibo antes de dispensar o revisor. Conteúdo fornecido pelo executor não vira prova independente. Mudança posterior invalida o aceite no momento de consumo. Zero aprovações automáticas de trabalho subjetivo. A regra de aprovação de main, publicação e decisões humanas continua separada.

- Aplicar a interseção de permissões do dono, projeto, missão, especialista, worker e ferramenta. Negar por padrão. Revalidar no despacho, acesso e integração. Nenhum prompt, arquivo ou recado concede autoridade.
- Limitar leituras por projeto, destino, classificação do conteúdo e finalidade. Filtrar segredos antes de registrar ou transmitir. Guardar referências mínimas. Auditar acesso, revogação e exportação. Revogação implica sessão nova e invalidação de caches abrangidos.
- Contabilizar por raiz todas as tentativas, coordenação, revisão, reprocessamento, compactação, indexação atribuível, espera e fallback. Reservar saldo antes de despachar e reconciliar por ID nativo. Não duplicar custo cumulativo de retomadas. Telemetria ausente permanece desconhecida. Limites de projeto, conta e missão valem simultaneamente.
- Avaliar execução local, modelos locais, Jev para estruturação e Cerebras para triagem ou síntese, depois modelos de execução e revisão elegíveis. Nenhuma seleção contorna a permissão de gasto ou o limite de envio de dados. Evitar dois provedores se o primeiro já resolve com prova. API paga desligada por padrão. Ocioso sem inferência. Medir CPU, disco e custo de manutenção separadamente.
- Na indisponibilidade de cota, aguardar ou trocar para destino autorizado. Sem orçamento disponível, interromper novos despachos e registrar próximo passo. Preservar margem para reconciliar trabalho em andamento. Nenhuma autorrenovação.

## 8. Observabilidade e experiência operacional

Na V1 mostrar “reservas indisponíveis”, sem sugerir proteção. O primeiro item do status é “O que depende de mim?”, com responsável e ação. Exibir fila global do Fable, motivo de espera, titular e custo reservado, além do caráter consultivo ou protegido de cada reserva. O estado deve responder em uma consulta quem está atuando, com qual modelo e conta, quais arquivos e dependências estão reservados, por que está esperando, qual foi a última prova, quanto custou e quem precisa agir. Mostrar desconhecido em vez de zero. Painel futuro usa os mesmos dados do CLI, com filtros por projeto, missão, área e período. Não expor conversas ou segredos por padrão.

Exemplo ilustrativo de saída futura.

~~~text
Especialista   Estado       Motivo                        Ação
Bots           Integrando   reserva consultiva, geração 8       Validar delta
Netcode        Esperando    depende de Bots, ev-42       Retomar após prova
QA             Dormindo     sem comparação pendente      Nenhuma
Delegador      Disponível   0 decisões urgentes          Ver custo parcial
~~~

O log correlaciona missão, especialista, sessão, tentativa, referência, revisão, origem de trabalho ou laboratório e resultado. Relatórios separam consulta, sugestão, execução, prova, integração e aceite. Contar ajuda entre pares, mensagens agregadas, despertares, conflitos detectados, recusas e horas bloqueadas. Uma colisão detectada não prova retrabalho evitado. A cada entrega, registrar motivo de escolha e alternativa rejeitada. Sem logs nativos completos, nenhum saldo monetário atribuído àquele conjunto.

## 9. Como provar que vale a pena

**Complemento da fase 4 e piloto da fase 5.** O operador pode materializar a prova e a candidata em um laboratório privado dentro do catálogo e fora da árvore de trabalho. A única referência ativa é o registro transacional, revalidado a cada consulta. Arquivos parciais sem registro permanecem inertes. A reversão altera a referência sem apagar nenhum dado. O modo de leitura com --prefer-local permite ao N1ND resolver pedidos exatos sobre a prova do checkpoint. O piloto controlado de quatro braços mede essa escolha em duas famílias de funções e mantém o custo da supervisão externa separado. A alimentação do contexto, a rotação e a escolha da rota no piloto pertencem à bancada. Adoção espontânea e escrita geral continuam sem comprovação.

A referência auto40 de cinco pares sintéticos mediu 41,75% menos custo equivalente no ensaio de aceite de relatórios. Não é resultado de Specialist. Não somar percentuais entre experimentos. Não extrapolar para uso espontâneo.

| Braço | Política |
|---|---|
| A | Novo executor por missão, fluxo comum e mesmas proteções obrigatórias |
| B | Mesma sessão enquanto elegível, rotação padrão quando necessária |
| C | Especialista com memória seletiva e rotação, sem automações opcionais adicionais |
| D | C com planejamento, receitas e aceite local N1ND ampliados |

Manter a consulta obrigatória ao N1ND e controles de segurança igualmente em todos. Fixar o modelo, esforço, versões, permissões e ferramentas. Guardar o fluxo padrão vigente como referência de produto. Alternar ordem dos braços, isolar catálogos, worktrees, sessões e caches locais. Registrar cache remoto observado e indisponibilidade. Não reutilizar respostas de outro braço. Contar falhas e desistências. Revisores cegos ao braço e independentes quando exigido.

**Etapa zero antes de código.** Usar as interfaces atuais, sem criar recurso novo. Pré-registrar três sequências de cinco tarefas de leitura dependentes no PATHOS e um controle de cinco tarefas isoladas equivalentes em dificuldade. Cada tarefa recebe A, B e C-lite, total de 60 entregas planejadas antes de revisões. C-lite usa sessão nova com checkpoint de área de até 60 linhas por missão, origem, revisão, restrições, lições negativas e referências verificáveis. Cobrar sua criação, validação e atualização, inclusive humanas. B exige a mesma sessão comprovada dentro da sequência, reiniciada entre sequências. Em isoladas, usar um bloco de tarefas sem dependência com a mesma configuração. Se B não for observável, interromper a comparação. Não simular vitória com custo ausente.

Montar uma linha por tentativa com sequência, tarefa, braço, revisão, sessão, IDs, gasto discriminado, leitura de cache, duração, intervenção do dono, uso de fato vencido, falha, correção e aceite. Cruzar `n1nd net --mission ID` com uso nativo dedicado de cada coordenador. O comando sozinho deixa coordenação e saldo nulos na base atual. Conferir manualmente a atribuição no experimento, sem somar janelas compartilhadas. Reportar taxa de fatos vencidos usados por decisão auditada e minutos de atenção e intervenções por aceite. Marcar ausências como desconhecidas.

**Parada antes da V1.** Sem custo completo ou qualidade comparável, o piloto é inconclusivo. Se C-lite não superar o melhor entre A e B nas dependentes ou exigir mais intervenção humana por aceite, não avançar para registro próprio. Se empatar com B, priorizar rotação. Uso de fato vencido em decisão crítica, perda de compromisso ou violação de escopo interrompe imediatamente. Dano em tarefas isoladas impede roteá-las ao especialista. Reportar amostras separadas. O piloto refuta ou justifica uma segunda medição, sem certificar ganho geral.

**Protocolo registrado para a etapa zero.** C-lite usa a própria memória atual com `pathos memory resume --mission piloto/n1nd --stage area-01` em catálogo isolado por sequência. O delegador seleciona até 60 linhas de fatos verificáveis, IDs de provas, fontes, revisão, decisões negativas e próxima ação. Medir também tokens e limitar a 1.500 por cápsula, sem truncar restrição obrigatória. Se não couber, registrar exceção. A e B mantêm o contexto obrigatório e os mesmos direitos de busca. A diferença de C-lite é a seleção explícita por área cobrada a cada atualização. Se a convenção atual bastar, documentá-la e não criar comando novo.

No braço B registrar a cada tentativa o ID nativo explícito e conferi-lo com o anterior. Rejeitar sequência com `sessionConflict`, troca silenciosa ou retomada inferida por horário. Preservar custos e motivo entre os descartes. Antes da primeira execução congelar em arquivo as tarefas, hashes, critérios cegos, ordem, modelo, esforço, teto e regras de exclusão. Uma primeira sequência de cinco tarefas pode encerrar o estudo por dano, nunca declarar sucesso. A primeira passagem completa é de triagem. Só decidir construir após replicação sem código com as metas da seção 9, inclusive intervalos de confiança. Se o custo atribuível da assinatura ou coordenação for desconhecido, ou se o resultado for inconclusivo, não construir. Não converter percentual de cota em moeda.

**Validação posterior A–D.** Se aprovado o orçamento, pelo menos dez sequências em dois projetos com mudanças de arquivo, troca de sessão, contradição, regressão e interrupção. Variar ordem por sequência e reportar dispersão e intervalo pareado por sequência. Se a incerteza não separar benefício de dano, ampliar somente com autorização ou manter opcional. Comparar C com A e B para continuidade, D com C para valor incremental e D com a melhor alternativa corrente. Separar teste de troca de fornecedor. Contar handoff manual e tempo humano na troca de cliente, inclusive quando memory.mjs recusar a rotação por handoff-other-agent.

**Métrica primária.** Custo total atribuível de cada braço, inclusive falhas e coordenação, dividido por entregas aceitas com qualidade equivalente. Se não houver aceite, declarar braço inviável. Economia percentual igual a 100 × (1 − custo por aceite do candidato dividido pelo de referência). Separar dólares equivalentes com tarifa validada, cobranças, consumo de assinatura, tokens por categoria, tempo de ponta a ponta e tempo acumulado. Cobertura incompleta impede alegar economia líquida integral. Mostrar custo de desenvolvimento e ponto de equilíbrio separadamente.

**Metas propostas para expandir.** Nenhum falso aceite crítico, escrita fora do limite ou perda de compromisso obrigatório. Qualidade global pelo menos igual à referência, mediana de tempo sem piora e p95 até 10% acima da referência. Alvo de 15% de redução no custo por aceite contra a melhor alternativa elegível, com limite inferior do intervalo de 95% acima de zero. Se só uma área ganhar, habilitar apenas naquela área. Com amostra pequena, nenhuma garantia estatística de segurança.

**Adoção espontânea.** Medir no uso normal quantas missões elegíveis receberam oferta, quantas escolheram livremente a rota, quantas foram roteadas automaticamente, concluídas e aceitas. Denominador fixado antes do roteamento por regra versionada. Excluir laboratório, tarefas dirigidas, demonstrações e repetições técnicas. Distinguir uso explícito, sugerido e automático. Medir taxa de retorno, releitura e intervenção humana. Sem controle comparável, publicar custo observado e manter economia desconhecida.

## 10. Provas obrigatórias antes de habilitar escrita

| Cenário | Resultado exigido |
|---|---|
| Dois delegadores reivindicam o mesmo especialista | Um único titular, outro recebe conflito verificável |
| Dois clientes iguais em áreas diferentes | Mensagem chega apenas ao UUID correto e sobrevive à troca de sessão |
| Evento duplicado, fora de ordem ou expirado | Sem segundo efeito nem liberação incorreta |
| Queda entre reserva, despacho e registro da sessão | Reconciliação sem repetir trabalho de efeito desconhecido |
| Trabalhador antigo volta após perda da reserva | Delta preservado e aplicação recusada |
| Arquivos com alias, mudança externa e worktrees irmãos | Sem contorno da exclusão ou sobrescrita |
| Dependência circular ou troca infinita de ajuda | Bloqueio explicado e retorno ao delegador dentro do teto |
| Compactação omite restrição ou fonte foi alterada | Impedir escrita e recuperar evidência |
| Assinatura ou autorização revogada durante a execução | Não despachar de novo nem aceitar efeito revogado |
| Prova adulterada ou teste pulado | Revisão obrigatória, sem promoção de receita |
| Janela compartilhada, retentativa ou contador ausente | Nenhum crédito duplicado ou economia inventada |
| Conteúdo malicioso pede acesso a outro projeto | Negar ação e registrar incidente sanitizado |
| Desligamento durante integração | Retomada inspecionável sem perda de trabalho nem efeito repetido |
| Projeto sem adesão | Comportamento anterior e nenhuma inferência extra |

Testes locais em loopback, isolados da área visível, sem áudio, jogo ou dados privados. Medir custo do plano em repouso e sob contenção. Validar os adaptadores em pasta neutra, com backups antes de distribuir. Não confundir CLI local com sessão real de cada aplicativo.

**Cadastro disponível na fase 6.** O comando local pathos specialist assign docs --mission m1 --proof package.json cria a área e o primeiro checkpoint juntos. A prova precisa ser texto UTF-8 válido, com conteúdo e até 8192 bytes. O padrão é escopo de missão. Use --scope project para manter a área. A repetição só reutiliza o cadastro original ainda válido. Um novo checkpoint exige atualização explícita. O cadastro não cria orçamento, despacho nem autorização de escrita. O exemplo narrow da seção de propostas continua conceitual.

O Specialist faz parte da instalação padrão. Comece com pathos specialist status na raiz cadastrada. Com --hooks, o início da sessão no Codex e Claude sugere a prévia da missão quando há uma única área ativa aplicável com prova válida. Confira a missão antes de retomar. Uma sugestão nunca envia dados, chama um modelo ou autoriza escrita.

**Fase 6 em avaliação.** O painel por missão lê o registro e o catálogo locais. O cliente alvo de um nó identifica o executor previsto, não quem pediu o trabalho. A origem registrada pelo ambiente separa laboratório e prova. Adoção espontânea precisa de evidência independente. A paridade local do CLI e o adaptador nativo de cada provedor são verificações distintas.

## 11. Sequência de entrega e reversão

| Fase | Produto | Porta de saída |
|---|---|---|
| 0 | PRD, parecer, experimento A/B/C-lite sem código novo, controles isolados | Medição completa e decisão explícita de prosseguir antes de codificar |
| V1 | Identidade por área, checkpoint, plano em prévia e status | Recuperar decisões em sessão nova e provar que o modo desativado é neutro |
| 1 | Após V1, árvore de missões, registro transacional, políticas e reconciliação | Roteamento auditável, zero efeito extra |
| 2 | Memória e retomada de leitura em um cliente | Provar continuidade, revogação e consumo antes de ativar pares |
| 3 | Mensagens, reservas e simulação de conflitos | Passar falhas, concorrência e reentrega sem escrita compartilhada |
| 4 | Worker isolado, integração serial, orçamento e aceite | Reproduzir provas e reversão em laboratório |
| 5 | Piloto N1ND e Pool, comparação A–D | Critérios econômicos e qualidade ou manter desligado |
| 6 | Outros clientes, uso espontâneo e painel | Paridade comprovada, guia global sincronizado e limites visíveis |

**Duas salvaguardas adicionais.** Antes de ativar a V1 comparar instalação desligada com a base, inclusive comandos, códigos de saída, arquivos, consumo, eventos e contagem de inferências. Antes de escrita, executar integralmente a seção 10. O registro atual de mission verify usa withStateLock (skill/bin/mission.mjs, linhas 2019 e 2032). Preservar seu papel de aceite formal e não usá-lo como prova de posse ou autorização de integração. O integrador exige geração válida em verificação independente, inclusive ao consumir um aceite anterior.

**Rollback.** Desabilitar novos vínculos por projeto, bloquear integrações pendentes, reconciliar tentativas, conservar deltas e recibos. Exportar checkpoint para o fluxo existente, verificar recuperação e retornar ao pool comum. A migração não sobrescreve catálogos antigos. Restaurar backup só após revisão explícita. Sem exclusão automática. Qualquer violação de isolamento ou falso aceite crítico suspende a rota afetada.

**Decisões ainda abertas.** Qual adaptador oferece melhor medição por tentativa, quais áreas pagam o custo da especialização, quanto tempo reter referências por projeto e qual limite de contexto escolher por modelo. Resolver por observação e testes antes de tornar o modo padrão. Nenhuma pergunta aberta autoriza ultrapassar uma política vigente.

## 12. Registro das revisões independentes

Em 16/12/2026, Claude Fable 5.2 pela assinatura, leitura do PRD e fontes locais. Nenhum teste de produto pelo revisor.

| Parecer | Decisão e tratamento |
|---|---|
| 0.1 · CHANGE | Nove exigências. Antecipamos a prova, reduzimos a V1, delimitamos autoridade, migração, árvore de custos, isolamento, gerações, exclusividade e reservas consultivas. |
| 0.2 · APPROVE condicional para a fase 0 | O revisor identificou a ausência da definição de C-lite e da regra de parada na versão examinada. Também exigiu controle da sessão, neutralidade, migração e proteção do aceite. |
| 0.3 · consolidação do autor | Seções 8, 9 e 11 explicitam as condições. O autor confirmou o uso de PRAGMA user_version em memory.mjs:197, divergindo da segunda leitura do revisor nesse ponto. Não houve nova aprovação desta redação. |

**Aproxima do norte?** Sim, se a equipe preservar decisões e reduzir o custo por entrega sem aumentar a carga de supervisão. Se falhar nessa prova, manter o fluxo simples.
