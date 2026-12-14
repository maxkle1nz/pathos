# N1ND quick start

[Português](GUIA.md) · [Overview](README.en.md) · [Technical reference](../n1nd.md)

If the project already contains a function called `soma`, an agent can point to it and let N1ND copy the bytes. The agent still needs to decide whether the function fits the task and test it in its new location.

## Assemble a two-line file

In a trusted test directory with PATHOS installed, save the following as `src.py`. Make sure `novo.py` does not exist.

```python
def soma(a, b):
    return a + b
```

Ask N1ND to find the function by name in the same directory.

```sh
pathos n1nd advise "Copie a função soma para novo.py"
```

Check the definition and destination. The query can prepare a preview without creating `novo.py`. If two definitions match, identify the right one before proceeding.

To reproduce the copy with explicit line numbers, save this request as `work.jobs.json`.

```json
{
  "schema": "pathos-assemble-v1",
  "jobs": [
    {"id": "soma", "request": "Build novo.py from src.py:1-2 unchanged."}
  ]
}
```

Once authorized to create the file, run the assembly and check the receipt.

```sh
pathos n1nd assemble --write work.jobs.json
pathos n1nd compare src.py novo.py
```

Here the two lines make up the entire file. Expect `equal: true` and identical SHA-256 hashes. When copying part of a larger file, compare the output with the selected range. The receipt records the operation. Byte equality leaves dependencies and behavior untested. For example, check that `soma(2, 3)` returns `5` in the new module.

## How the agent decides what to reuse

```mermaid
flowchart TD
    P[PATHOS] --> A[Agent separates tasks]
    A --> N[N1ND checks local sources and operations]
    N -->|Exact reference| L[Authorized assembly]
    N -->|New or ambiguous request| E[Agent groups exceptions]
    E -->|If authorized| M[Jev or GPT proposes an answer]
    E -->|Local review| V[Independent verification]
    M --> V
    L --> V
    V -->|Pass| R[Deliver with evidence]
    V -->|Fail| E
```

With hooks configured, Codex and Claude can receive a proposal when a request arrives or after a simple file read. Hermes checks incoming requests. If you discover the source during analysis, use `pathos n1nd inspect src.py "Copie a função soma para novo.py"`. The hook only proposes the copy. A compound request may return `partial`. Check what remains and repeat any checks affected by edits.

Use relative paths within the trusted root, without links or `..`. Refresh the preview if the source changes. Preserve existing files and stop assembly if validation fails.

## Learning where to search in a single file

Suppose `base.cfg` contains all three terms below. Run these queries in the same project without changing the file between calls. The examples use a POSIX shell.

```sh
pathos n1nd advise 'localize "alpha" em base.cfg'
pathos n1nd advise 'localize "beta" em base.cfg'
pathos n1nd advise 'localize "gamma"'
```

After two distinct hits in the same file, N1ND can infer where to look for `gamma`. The third query returns a hit only if the term occurs in the file. If sources conflict or the file changes, specify the path again. Set `PATHOS_N1ND_REPEAT=0` to disable this inference. Check `directReasons` in `pathos n1nd net` to see why requests stayed with the agent.

## What the catalog remembers

To repeat a transformation with different values, use a `pathos-jobs-v1` batch. This format separates the request from variable fields. See the [two-pass example](../n1nd.md#try-two-passes).

```mermaid
sequenceDiagram
    participant A as Agent
    participant N as Local N1ND
    participant C as Project catalog
    A->>N: route with batch
    N->>C: Find a compatible operation
    C-->>N: Operation or no match
    N-->>A: Results and pending jobs with batch ID
    opt Pending jobs remain
        A->>A: Resolve and validate each answer
        A->>N: accept with matching batch and answers by ID
        N->>C: Record approved operation
    end
```

Check the output with the new fields on the next call. Keep the operation ID to trace the decision. Keep secrets and transcripts out of the catalog.

## What did a correct result cost?

`pathos n1nd stats` reports activity. To estimate savings, compare the same task with and without N1ND under identical acceptance criteria. Record attempts with `observe`, using the same `pair` and distinct attempt IDs. Include discovery, coordination, validation, failures and repairs. Avoid counting usage from overlapping sessions twice.

Check `pathos n1nd net`. Without a verified pair and full coordination coverage, savings remain unknown. Fewer calls can cost more if setup takes several rounds.

## Experiments and next steps

**Experimental.** The command `pathos n1nd group trusted.json` groups pending jobs from trusted inventories locally. With [adaptive routing](../n1nd.md#adaptive-routing-and-preview-size), a coordinator can ask Jev to select candidates and send unresolved questions to GPT. External data transfers and fees require explicit authorization. Check each selection against the original revision. Only conclude that a function is absent after verifying both inventory completeness and the absence itself.

**Still to measure.** Determine when discovery and calibration pay off on new projects, including coordinator effort and the cost of correcting bad selections.
