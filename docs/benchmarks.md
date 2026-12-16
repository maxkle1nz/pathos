# PATHOS Specialist benchmark

[English](#english) · [Português do Brasil](#português-do-brasil)

## English

**Specialist cost 49.47% less in API-equivalent terms and took 29.83% more cumulative time** than resuming with the full source. Both produced 20 correct final answers. Specialist handled five counts locally.

### What we measured

On 16 December 2026, we ran three workflows in parallel on Windows with Claude Sonnet 5.5 (PATHOS revision `45b9661`). Each ran the same five sequences of four questions about the PATHOS router. Each sequence included a count and a source change.

The first sequence used a 42-line test copy called `router.mjs`. At 52% context use, lowering the preparation threshold from 61% to 47% changed the expected answer from `resume` to `compact` with the same input and simulated costs. These settings were specific to the pilot.

- **A** opened a new session for each question.
- **B** resumed with the full source.
- **C** used Specialist to prefer local reads, resume by reference and start fresh when the source changed.

| Per workflow | A | B | C |
|---|---:|---:|---:|
| Correct on first try / 20 | 20 | 19 | 20 |
| Correct after retries / 20 | 20 | 20 | 20 |
| Passed strict model review / 20 | 15 | 17 | 11 |
| Model calls for answers, including retries | 20 | 21 | 15 |
| Tokens including batch review | 148,653 | 228,897 | 119,572 |
| API-equivalent USD including batch review | 0.474502 | 0.351212 | 0.177480 |
| Cumulative seconds | 207.14 | 192.69 | 250.17 |

Each workflow also used five model calls to review batches against an answer key. Time sums the five runs from local setup through review. The subscription provided the model calls. USD estimates exclude supervision, independent study review and energy. They do not establish a change in billing or quota.

### Why review blocked correct answers

The strict check rejected 17 correct answers. Line breaks in reviewer output accounted for 12, and reviewer mistakes for five. Reviewers saw only correct final answers, so their ability to detect errors remains unknown.

In a separate replay, a local comparison against the key accepted all 60 final answers and rejected the one failed first attempt and all 420 synthetic variants. These variants reused patterns. Where an exact key exists, check locally first. Building that key can take work.

This small pilot combined multiple changes, shared a remote cache and left arrival order uncontrolled. Analysis began after collection started. The results cannot isolate the effect of any one feature or predict savings on other tasks. Only aggregates are published. Prompts, source excerpts and session records remain private.

## Português do Brasil

**O Specialist teve custo equivalente de API 49,47% menor e levou 29,83% mais tempo acumulado** que a retomada com a fonte completa. Ambos acertaram as 20 respostas finais. O Specialist resolveu cinco contagens localmente.

### O que medimos

Em 16 de dezembro de 2026, executamos três fluxos em paralelo no Windows com Claude Sonnet 5.5 (PATHOS na revisão `45b9661`). Cada fluxo recebeu as mesmas cinco sequências de quatro perguntas sobre o roteador do PATHOS. Cada sequência incluiu uma contagem e uma mudança de fonte.

A primeira sequência usou uma cópia de teste de 42 linhas chamada `router.mjs`. Com 52% do contexto em uso, baixar o limite de preparação de 61% para 47% mudou a resposta esperada de `resume` para `compact`, com a mesma entrada e custos simulados. Os valores eram específicos do piloto.

- **A** abriu uma sessão nova por pergunta.
- **B** retomou a sessão com a fonte completa.
- **C** usou o Specialist para priorizar leituras locais, retomar por referência e abrir outra sessão quando a fonte mudou.

| Por fluxo | A | B | C |
|---|---:|---:|---:|
| Acertos de primeira / 20 | 20 | 19 | 20 |
| Acertos após correções / 20 | 20 | 20 | 20 |
| Aprovações na revisão estrita pelo modelo / 20 | 15 | 17 | 11 |
| Chamadas ao modelo para responder, incluindo correções | 20 | 21 | 15 |
| Tokens com revisão dos lotes | 148.653 | 228.897 | 119.572 |
| US$ equivalentes de API com revisão dos lotes | 0,474502 | 0,351212 | 0,177480 |
| Segundos acumulados | 207,14 | 192,69 | 250,17 |

Cada fluxo fez ainda cinco chamadas ao modelo para revisar os lotes com o gabarito. O tempo soma as cinco execuções desde a preparação local até a revisão. As chamadas usaram a assinatura. A estimativa em dólares exclui supervisão, parecer independente sobre o estudo e energia. Ela não comprova mudança na cobrança ou na cota.

### Por que a revisão bloqueou respostas certas

A validação estrita recusou 17 respostas corretas. Quebras de linha na saída do revisor causaram 12 recusas e erros do revisor causaram cinco. Os revisores só receberam respostas finais corretas, então a capacidade de detectar erros continua desconhecida.

Em uma repetição separada com os dados gravados, a comparação local com o gabarito aceitou as 60 respostas finais e recusou a única tentativa inicial incorreta e todas as 420 variações sintéticas. Essas variações repetiram padrões. Quando houver gabarito exato, vale conferir localmente primeiro. Preparar o gabarito pode exigir trabalho.

O piloto foi pequeno, combinou várias mudanças e compartilhou o cache remoto sem controlar a ordem de chegada. A análise começou após o início da coleta. Os resultados não isolam o efeito de cada recurso nem permitem prever economia em outras tarefas. Publicamos apenas agregados. Pedidos, trechos das fontes e registros de sessão permanecem privados.
