[English](README.md) · [Português (Brasil)](README.pt-BR.md)

# PATHOS

**The next agent should know which test still needs to run.**

You asked an agent to make sure your app could recover after a crash. It interrupted a save and reopened the previous file. You start a new chat. Can you ship?

**One check is still open.** Nobody has started the app from the desktop shortcut. PATHOS keeps that distinction visible across sessions, alongside the decision, the test report and the next action.

PATHOS coordinates AI agents through a local project catalog. You set the goal, agents pick up specific parts of the work, and you can inspect the evidence before accepting a delivery.

[Try the offline demo](#quickstart) · [Install for Codex or Claude Code](#install) · [Field manual](skill/PATHOS.md) · [MIT](LICENSE)

![PATHOS connects local checks with N1ND, continuity with Specialist and documentation updates with JANITOR](docs/images/pathos-flow.svg)

| In the recovery project | What happens |
| --- | --- |
| **PATHOS** remembers the decision | Save to a temporary file before replacing the last good checkpoint. |
| **Specialist** keeps the assignment | A new session can take over recovery, inspect the report and pick up the shortcut test. |
| **N1ND** handles exact reads | The computer can calculate the report’s hash. An agent still has to assess what the test covers. |
| **JANITOR** maintains approved documentation | In an enabled project, a version change can reach both manuals from one source. |

## Quickstart

Use **Node.js 24** and **Git**. Extract the source ZIP or clone [PATHOS](https://github.com/maxkle1nz/pathos). This walkthrough uses the bundled [Lighthouse example](docs/examples/) and a separate catalog. It needs no npm install, account or model.

### 1. Open a fresh terminal at the source root

**Bash / zsh**

```sh
export PATHOS_MEMORY_HOME="$PWD/.pathos/lighthouse-demo"
cd docs/examples
```

**PowerShell**

```powershell
$env:PATHOS_MEMORY_HOME = Join-Path $PWD '.pathos/lighthouse-demo'
Set-Location docs/examples
```

### 2. Recover the decision and the unfinished test

In either shell, load the sample events and the [checkpoint](docs/examples/lighthouse-checkpoint.json). The last command asks for one stage, `restart-check`, within the mission `main`.

```sh
node ../../bin/pathos.mjs memory init lighthouse-demo
node ../../bin/pathos.mjs memory norte set "Keep the last checkpoint readable after interruption"
node ../../bin/pathos.mjs memory record --file lighthouse-events.json
node ../../bin/pathos.mjs memory checkpoint --file lighthouse-checkpoint.json
node ../../bin/pathos.mjs memory resume --mission main --stage restart-check
```

> **`proof.result`** · The previous checkpoint opened on build `demo-1` after a simulated interruption.
>
> **`next`** · Open the [report](docs/examples/checkpoint-proof.txt) and check the desktop shortcut.
>
> **`ifUnavailable`** · If the report is missing, recover it or rerun the interruption check before relying on it.

### 3. Give the next session a place to start

Read the report before pinning it. On the first run, `proofCoverage.status` should move from `no-baseline` to `verified`. That means the file matches the copy you reviewed. The shortcut test stays open.

```sh
node ../../bin/pathos.mjs memory drift --pin
node ../../bin/pathos.mjs memory resume --mission main --stage restart-check
```

Now assign the recovery area to this mission. Specialist records the next action and the condition for accepting it. Preview the assignment and look for `proof` in the dashboard.

```sh
node ../../bin/pathos.mjs specialist assign recovery --mission main --proof checkpoint-proof.txt --next "Test the desktop shortcut" --accept "The saved checkpoint opens"
node ../../bin/pathos.mjs specialist plan recovery --mission main --dry-run
node ../../bin/pathos.mjs specialist dashboard --mission main --json
```

Close this terminal to leave the demo catalog. The records stay on disk. You can revisit them by setting the same variable, entering `docs/examples` and repeating the read commands.

## Install

Open a new terminal at the source root. **Specialist comes with the CLI and the agent guide.** This example also enables optional session hooks. Check [what runs automatically](docs/guide.md#what-runs-on-its-own) and review the first command’s preview before applying. For Claude Code, replace `codex` with `claude` in both commands. For manual use, omit `--hooks` from both.

```sh
node bin/install.mjs codex --hooks --json
node bin/install.mjs codex --hooks --apply
```

The installer copies files into the selected profile and puts launchers in `~/.local/bin`. It leaves `PATH` unchanged. If your shell cannot find `pathos`, use the direct command printed by the installer. For a second client, add `--no-shim` to keep the first launcher. See [profiles, upgrades and recovery](docs/install.md).

### Start in your own project

Switch to **your project root**. For a new project only, replace the sample ID and goal with yours. If it is already enrolled, skip these two commands.

```sh
pathos memory init my-project
pathos memory norte set "Keep the last checkpoint readable after interruption"
```

```sh
pathos memory norte
pathos memory resume
pathos specialist status
```

If you own a new documentation task, replace `m1` with the mission ID and `package.json` with the evidence you want to track. Choose a nonempty, nonsensitive UTF-8 file of up to 8,192 bytes. **Already have a `docs` area?** Skip `assign` and use its actual mission.

```sh
pathos specialist assign docs --mission m1 --proof package.json
pathos specialist plan docs --mission m1 --dry-run
pathos specialist dashboard --mission m1 --json
```

Restart the client, review its trust prompt and open a session in that project. With hooks active and one applicable area backed by valid evidence, Codex or Claude Code can suggest the preview. With several candidates, use `status` to pick the right one. The CLI works even if the hint never appears.

## PATHOS Specialist

An area can outlive the chat that started it. Specialist keeps its role, decisions, proof and next action together. Assignments start within one mission. Choose `--scope project` for work that should carry across missions.

```text
new session → check evidence ┬─ current → preview the next action
                             └─ changed → review the checkpoint
```

A preview runs locally. It grants no permission to edit files, share evidence or start a model. If the report or the project goal has changed, review the new facts before updating the checkpoint with the version and parent revision you read.

<details>
<summary>Coordinate a team, check an answer and review a proposed edit</summary>

- **Coordinate.** Team members can exchange messages, track dependencies and reserve files. Reservations are advisory. Check the dashboard for blockers and compare reserved capacity with measured usage in `pathos specialist ledger`.
- **Read.** A reserved worker can try `pathos specialist read` with `--prefer-local`. Without `--share-proof`, an unresolved question stays local. Sharing evidence with an eligible Claude subscription requires a valid reservation and explicit permission.
- **Verify.** If you already have an independent reference answer, pin its hash and the question’s hash with `expect` before the read. Run `verify-read` and match the returned hash against the actual answer. Acceptance covers that read alone.
- **Review.** A worker can propose a literal change. The coordinator can inspect, stage and undo a draft privately. The original project file remains intact.

Follow the [Specialist manual](skill/PATHOS.md#pathos-specialist) for credentials, budgets, session reuse and recovery.

</details>

## Reuse work with N1ND

Imagine preparing a release. You need a line count, a checksum and a short explanation of the product. Ask N1ND first. From the PATHOS source root, try a single read and a mixed plan.

```sh
pathos n1nd advise "Count lines in package.json"
pathos mission plan --light --line "Compute SHA256 of package.json" --line "Explain README.md"
```

| Request | Where to look |
| --- | --- |
| Count lines | Inspect `answer` and its receipt, even on a `direct` route. A route by itself gives you no result. |
| Calculate SHA-256 | Check the local result in `routing.results`. Repeat the same plan with `--verify-plan ID` in the same folder before reusing it. |
| Explain the README | Look in `routing.remaining`. Planning leaves the decision to call a model with you. |

L1GHT plans handle 2–12 independent reads. Keep dependent requests together. For a writing task, N1ND can assemble approved excerpts by reference so the agent writes only the missing passage. Review the source hashes and the assembled result.

For `pathos n1nd recipe syntax --files script.py`, set `PATHOS_PYTHON` to the absolute path of a trusted Python 3.10+ interpreter outside the project if needed. On Windows use `python.exe` with a matching versioned Python DLL. This checks syntax without running the program or tests.

[How N1ND works](docs/n1nd/README.en.md) · [Advanced examples](docs/n1nd-examples.md) · [Technical reference](docs/n1nd.md) · [Product plan in Portuguese](docs/n1nd/PLANO.md)

## Keep documentation current with JANITOR

Both READMEs display the package version below. [JANITOR](docs/janitor.md) reads it from `package.json` and copies the same command examples from a [shared file](docs/janitor-usage.md). The surrounding text stays editable in each language.

<!-- janitor:version -->
0.2.0
<!-- /janitor:version -->

<!-- janitor:usage -->
```sh
pathos janitor status --json
pathos janitor check --json
pathos n1nd advise "Status do JANITOR"
```
<!-- /janitor:usage -->

The N1ND query above recalls the last recorded review. Run `pathos janitor check` for a current preview. Inspect the sources and targets in `.pathos/janitor.json` before enabling a project. With permission, `pathos janitor enable` applies changes immediately and authorizes future updates.

<details>
<summary>When updates run and what can leave the machine</summary>

- Client hooks use local rules and cached choices. Successful deliveries can trigger deeper review. Inspect `hooks` and `systemMap` in `pathos janitor status` to see what ran. An enabled `systemMap` can refresh tracked units while preserving manual descriptions.
- A linked Git worktree can inherit authorization from an enabled checkout with a byte-identical manifest. Check `inheritedFrom`. Each worktree keeps its own backups. Document indexing alone grants no editing rights.
- Whole-document review stays local. Paid processing of filtered inputs for `semantic` and `diffReview` requires separate opt-ins, `--allow-cerebras` and `--allow-diffs` respectively. Both share a limit of two requests per project per fixed UTC hour. See [rules and recovery](docs/janitor.md).

</details>

## What PATHOS Captures

<p align="center"><img src="docs/images/panorama.png" width="360" alt="PATHOS Panorama · Lighthouse · demo"></p>

*Panorama with synthetic data. Recovery has evidence. The desktop restart is still open. The same view lists commitments waiting for action.*

| Question | Start here |
| --- | --- |
| What did we decide? | `pathos memory norte` shows the goal. `pathos memory decisions --all` lists decisions. |
| What still needs attention? | `pathos memory promises` lists commitments. `pathos inbox` holds requests for review. |
| What else could this change affect? | `pathos map impact` traces dependencies in a mapped project. Check dynamic imports and subprocesses separately. |
| Can we accept the build? | `pathos mission verify` links a completed build to a passing checkpoint and a local file. Inspect the evidence before approval. |

Run `pathos panorama serve` for the [local dashboard](docs/guide.md#panorama) on loopback.

## Usage and PATHOS PANNEL

How much work did it take to get an accepted result? Include planning, retries, verification and corrections. `pathos n1nd stats --all` separates comparable measurements from runs with missing evidence. A `null` cost means evidence is missing.

![Terminal status with synthetic readings](docs/images/statusline.svg)

`pathos usage sample` reads available client telemetry. Context describes one request. Tokens accumulate across a session. The provider sets the plan quota. Estimated API cost is separate from your bill. Use `pathos statusline` in the terminal or [PATHOS PANNEL for Windows](windows/) to compare sessions.

<details>
<summary>Find a command by task</summary>

| Task | Commands |
| --- | --- |
| Explore the workspace | `pathos projects` · `pathos status` · `pathos map` |
| Hand over a session | `pathos session` · `pathos handoff` · `pathos next-prompt` |
| Route work and coordinate agents | `pathos pool` · `pathos role` · `pathos agent` · `pathos tell` · `pathos found` |
| Inspect safeguards and artifacts | `pathos guard` · `pathos credentials` · `pathos custodian` |

Use `pathos <group> --help` or the [operations guide](docs/guide.md).

</details>

## Known Limits

- A matching hash confirms that the recorded bytes still match. Recheck the build, environment and test coverage before relying on an old result.
- Client integration varies by version and OS. Live hook coverage on macOS and the full Antigravity usage cycle still need verification. Hermes requires separate hook setup. Once it delivers a hint, it skips repeated discovery for that folder, session and mission. Without a session ID the fallback lasts 15 minutes. See [integration coverage](docs/guide.md#known-limits).

## Security

Keep secrets and raw transcripts out of the local SQLite catalog. Review exports, executable decision checks and hook settings. Pass Specialist team credentials through standard input only. Keep them out of prompts, arguments and logs.

Agent dispatch and live account checks can contact providers. With a configured Cerebras key, optional helpers and session hooks can send excerpts to Cerebras. Read the [security policy](SECURITY.md) and [privacy guide](docs/guide.md#privacy-and-what-stays-local) before turning on integrations.

## Support PATHOS

If PATHOS saved you a handoff, [support development on GitHub Sponsors](https://github.com/sponsors/maxkle1nz). A one-time $10 contribution helps maintain tests across clients.

## Repository and contributing

Start with the [system map](docs/system-map.yml), [CLI](skill/bin/) and [tests](skill/test/). The [site](src/) uses demo data. Follow the [contribution guide](CONTRIBUTING.md), keep both READMEs and the agent manual in sync, run the [checks](docs/install.md#contributing) and report passing, failing and skipped counts.

PATHOS uses the [MIT License](LICENSE). The bundled [agy bridge](skill/agy/VENDORED.md) has its [own MIT notice](skill/agy/LICENSE). Include both notices when distributing the bundle.
