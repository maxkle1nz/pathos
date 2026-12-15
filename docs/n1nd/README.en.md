# N1ND

**AI writes what’s missing. The computer preserves what’s already right.**

[Português](README.md) · [Try it in minutes](GUIDE.md) · [Technical reference](../n1nd.md) · [Results](#what-does-a-correct-result-cost) · [Product plan in Portuguese](PLANO.md)

N1ND is the local execution engine in [PATHOS](../../README.md). It turns references into files, resolves verifiable reads and separates questions that still need judgment.

**Why build it?** Every time a model retypes an approved passage, you pay for generation and have to check for accidental changes. When the computer copies the source bytes and checks the revision, reviewers can focus on the change.

**Our goal** is to make N1ND the first tool agents reach for when reuse delivers equal quality with less total work. That includes discovery, coordination, verification and repair.

## One mission, two ways to work

Imagine reviewing a release. The agent receives three independent requests in the PATHOS repository root.

```sh
node bin/pathos.mjs mission plan --json "- Count lines in package.json
- Explain README.md
- Compute SHA256 of package.json"
```

```text
1. Count lines ──▶ computer ──▶ result 1
2. Explain README ▶ agent    ──▶ answer 2
3. Check digest ─▶ computer ──▶ result 3
```

The mission compiler tries each independent read. Check the receipts in `routing.results`, forward only `routing.remaining` and join answers by original item number. This command plans the mission. The caller controls delegation.

A list can contain 2 to 12 items. If an instruction changes a file, depends on another step or falls outside the supported forms, keep the entire request for review. If a file cannot be read, inspect the pending item before forwarding any content.

**L1GHT for independent reads.** Use `pathos mission plan --light --line "Count lines in package.json" --line "Explain README.md"` with 2–12 requests. Each distinct answer appears once. Resolve `@1` from its first matching `answer` in the same plan. In the same directory, repeat the command with `--verify-plan <id>` to check local evidence. Delegate only authorized `routing.remaining` items and reassemble by `item`. Discard results if verification fails. Use `pathos mission plan --json` for account options and detailed receipts. Keep dependent requests together. Planning does not dispatch an agent.

## When the deliverable is a file

You ask an agent to prepare release notes. The introduction already has approval. The list of fixes lives in another file. All that’s missing is a paragraph between them explaining a breaking change.

Why ask the model to rewrite what’s already right?

```text
  Existing material       What AI writes            Deliverable
  ─────────────────       ──────────────            ─────────────────
  opening.md  1–3 ───────────────────────────────▶  Approved text
                          Migration note ────────▶  New notice
  fixes.md ──────────────────────────────────────▶  Original list
                                                    ─────────────────
                                                    release.md
```

N1ND is the local execution tool in [PATHOS](../../README.md). It assembles files by reference, reuses verified operations and leaves judgment calls to the agent. The agent decides what fits. N1ND locates, assembles and checks the parts it can verify.

**Under evaluation.** Assembly works today. Reference discovery and learning cover specific cases. Savings depend on the workload and the cost of fixing mistakes.

## From idea to file

For the release notes above, the agent can send this plan to `pathos n1nd --root DIR plan` on standard input.

```json
{
  "out": "release.md",
  "use": [
    ["opening.md", 1, 3],
    "\nBefore upgrading, export your settings.\n\n",
    ["fixes.md"]
  ]
}
```

New text can go at the beginning, in the middle or at the end. The list determines assembly order. The agent can refer to the same source multiple times without transcribing it.

```text
  plan ──▶ preview ──▶ check sources and destination ──▶ authorized apply
                                │                              │
                         anything changed?                  receipt
                                │                              │
                            plan again                   test the result
                                                               │
                                                         undo if needed
```

If a source changes after the preview, the old plan becomes invalid. The receipt identifies the operation and lets you request a rollback. Byte checks confirm a faithful copy. The agent still needs to check the advice, the flow between sections and, for code, whether the program works.

[Run a complete assembly with two Python files.](GUIDE.md)

## What if nobody knows the line numbers?

Consider the request **“Copy function soma to novo.py”**. Three outcomes are possible.

| What N1ND finds | What happens |
|---|---|
| One unambiguous definition within the supported scope | N1ND can propose a copy with a verified file and line range. |
| Two plausible definitions | The agent must resolve the ambiguity before accepting the copy. |
| No definition in the sample | The agent widens the search. Only a complete inspection can establish absence within a given scope. |

When a request describes behavior without naming a symbol, experimental semantic search ranks candidate excerpts by relevance. An incremental index lets N1ND reuse work on unchanged sources. A high ranking is a clue. The agent still needs to validate the excerpt.

That distinction matters during code migration. Locating functions, reusing tables and checking intermediate results can reduce work. Translating an entire project into another language in a single pass remains unproven.

## Where N1ND fits into an agent’s work

```text
                          User request
                               │
                    PATHOS organizes the work
                               │
                    Codex · Claude · Hermes
                               │
                     N1ND checks each part
                               │
             ┌─────────────────┼──────────────────┐
             ▼                 ▼                  ▼
         Safe read        Assembly possible   Open decision
         lines, hashes    preview, sources    ambiguity, logic
             │                 │                  │
         check now        seek validation     agent or model
             └─────────────────┼──────────────────┘
                               ▼
                       Verify the result
                               │
                    Record outcome and cost
```

**PATHOS** coordinates agents, projects, decisions and evidence. **N1ND** works with files and the operations catalog. **The agent** remains responsible for understanding the request and accepting the result.

With integrations configured, agents can reuse work at three points.

1. **When a request arrives.** An explicit literal search or SHA-256 comparison can return a result immediately. For compound requests, N1ND can run up to three eligible initial checks in advance. A partial result indicates what remains.
2. **During investigation.** In Codex and Claude, a file read can reveal a missing source. For example, while an agent investigates a function, N1ND can look for its name in files the agent just opened. Hermes receives the current request at entry and can explicitly request an inspection.
3. **On the next task.** One client can reuse an approved operation or a reference another client learned within the same scope.

The agent can also proceed directly. Reviewing architecture, choosing a privacy policy and deciding whether a change meets the user’s needs all require judgment. The `direct` route makes sense in these cases.

## What can one agent leave for the next?

Imagine three agents working in the same directory with the same local catalog. An isolated test reproduced this example with all three clients configured.

```text
  Codex     localize "alpha" em base.cfg    → line 1
  Hermes    localize "beta" em base.cfg     → line 2
                        │
                 two distinct searches
                 same source revision
                        │
  Claude    localize "gamma"                → line 3 of base.cfg
                                              partial result
```

The third agent omitted the filename. N1ND inferred a likely source, checked its revision and searched for the term. The result leaves open whether the term occurs elsewhere in the project.

If a conflicting source appears, inference stops. If the file changes, the new revision needs its own evidence. Learned searches share relative paths and hashes in the local catalog. Set `PATHOS_N1ND_REPEAT=0` to disable this behavior.

### Three ways to reuse work

| Mechanism | What persists | When it helps |
|---|---|---|
| Shared reader | A local process on 127.0.0.1 for up to 90 seconds of inactivity | Several clients query the same directory and catalog in succession. |
| Search memory | Evidence about a source and its revision | The next agent knows the term but omits the file. |
| Operations catalog | Approved transformations and their prerequisites | New data follows a familiar structure. |

Operational learning happens outside the model’s weights. For example, a team can supply examples of how it turns records into report entries. When the catalog finds a compatible operation, N1ND applies what it can validate and sets new cases aside. Moving an operation between projects requires checking its prerequisites at the destination.

## When only part of a task needs AI

Suppose a batch contains twelve records. Nine match an approved operation, two have new fields and one is incomplete. These numbers are illustrative.

```text
  12 records
   ├─ 9 compatible ───────▶ run locally ───────────────────┐
   ├─ 2 with new fields ──▶ resolve together in a batch ───┤
   └─ 1 incomplete ───────▶ request missing information    │
                                                           ▼
                                            validate by ID and merge
```

The `route` command separates results from pending work. The queue lets an agent group independent exceptions. The agent checks each answer and runs `accept` with the matching batch and IDs. For a repair, the agent can send the diagnostic, previous proposal and relevant excerpts instead of resending entire files.

In editing experiments, **Jev** helped select or expand excerpts before **GPT** handled the difficult part. External services require configuration, authorization and a cost assessment. A fast selector pays off only when the savings from less context and rework cover the extra step.

[See the batch protocol and learning diagram.](GUIDE.md) · [Explore selection and repair experiments.](../n1nd.md)

## What does a correct result cost?

The main measure is total cost per accepted deliverable under the same quality criteria. A cheap first answer can become expensive after three corrections.

In a [benchmark of 30 previously unseen Python tasks](../n1nd-expand-20261213.json), all three approaches used GPT-6.1 Terra low. Tests and targets were hidden from the model.

| Approach | Correct on first try | Accepted | GPT calls | Measured equivalent cost |
|---|---:|---:|---:|---:|
| Full source | 29 | 30 | 11 | USD 0.209467 |
| Three local candidates | 25 | 30 | 11 | USD 0.160987 |
| Local selection with Jev expansion | 27 | 30 | 11 | USD 0.159891 |

Each approach passed 456 applicable checks. The last included 30 additional Jev calls. Local selection accounted for most of the reduction. Batching combined three repairs into one call, but all three approaches used the same total number of GPT calls.

After normalizing cache usage, the estimated reduction for the third approach was **23.67%** against full source and **0.68%** against local selection alone. The calculation includes attempts and repairs by the measured models. Local time and shared coordination without verified rates were tracked separately.

In [another editing experiment](../n1nd.md#editing-experiment-2026-12-13), the Jev approach cost **3.56% more** to reach acceptance. That result illustrates why N1ND needs to learn when to step in.

### Reading real-world usage

```text
  query → suggestion → operation with receipt → validation → comparable cost
    │          │                │
    │          │                └─ may be rolled back
    │          └─ may be ignored
    └─ a local read may also finish here
```

`pathos n1nd stats` reports activity. `pathos n1nd net --all` helps track queries, operations, outcomes and coordination. Check `directReasons` for reasons requests stayed with the agent. A completed read can be useful without producing a write receipt. To attribute savings, compare equivalent deliverables and count discovery, models, validation, repairs and coordination exactly once for each approach.

**Measurement of net savings in everyday use is ongoing.** The benchmark cannot predict a team’s bill.

## Where to start

| If you want to… | Start with… |
|---|---|
| Learn by running a task | [English guide](GUIDE.md) |
| Integrate an agent | [N1ND manual](../../skill/N1ND.md) |
| Assemble files, manage the queue or measure results | [CLI contracts](../n1nd.md) |
| Explore the code | [System map](../system-map.yml) |

The goal is for N1ND to be the first choice when a verifiable operation can save work. The next test is everyday use. Can an agent take a new task, reuse another agent’s work and deliver the right result at a lower total cost?
