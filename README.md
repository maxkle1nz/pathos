[English](README.md) · [Português (Brasil)](README.pt-BR.md)

# PATHOS

PATHOS gives a new agent a place to start when work crosses chats, worktrees or coding clients. It keeps project decisions, scoped test results and checkpoints in a local SQLite catalog. Start the next chat with the active stage, its proof and the first action to take.

Use the CLI on its own, or load the skill and optional startup hooks in Codex or Claude Code. The core workflow runs locally with Node.js and Git.

## Quickstart

Use Node.js 24 and Git. The example uses synthetic records in a separate local database. One test proves interruption recovery for the fixture build. The next chat still has to check desktop restart.

### POSIX shells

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

`resume` gives the project overview. With `--mission` and `--stage`, it returns the exact stage, its current revision, the linked test and a proposed next action. Try the command from a new chat. Inspect the linked artifact and confirm its build before applying the result.

## Install

The CLI has no npm install step. From a project directory, call `node /absolute/path/to/pathos/bin/pathos.mjs` and enroll that directory with `memory init <project>`. In a separate terminal, remove the demo's `PATHOS_MEMORY_HOME` override to use the default local catalog.

To teach the client the workflow, copy the contents of `skill/` into `~/.codex/skills/pathos` for Codex or `~/.claude/skills/pathos` for Claude Code. Then preview and apply the hook for the client you use. Run the installer from the installed copy: the hook calls `memory-hook.mjs` from the folder the installer ran in, so an installer run from the checkout ties every session to that checkout instead of the copy you update.

```sh
node ~/.codex/skills/pathos/bin/memory-install.mjs codex --preview
node ~/.codex/skills/pathos/bin/memory-install.mjs codex --apply
node ~/.codex/skills/pathos/bin/memory-install.mjs claude --preview
node ~/.codex/skills/pathos/bin/memory-install.mjs claude --apply
```

To call plain `pathos` from cmd, PowerShell, Git Bash and agent shells, add `--shim-dir <folder>` to an `--apply` run. It writes `pathos.cmd` and an extensionless POSIX `pathos` script into that folder, both running the installed `pathos.mjs`. Put that folder on your user `PATH` (Git Bash and subagent shells inherit it); without it, shells answer `command not found` and the fallback is `node <path>/bin/pathos.mjs`.

```sh
node ~/.codex/skills/pathos/bin/memory-install.mjs codex --apply --shim-dir ~/bin
```

To update, pull the checkout and copy `skill/` over the installed folders again. The hooks pick up the new version on the next session.

Enable the hook through your client's trust flow and confirm the next session receives the checkpoint. The installer also accepts `antigravity`. To roll back, remove the PATHOS entries or restore the installer backup if the settings have had no further edits. The manual commands work with hooks disabled. [Setup and command reference](skill/references/continuous-memory.md)

## Daily workflow

1. **Start or resume.** Read `memory resume`, or resume a specific mission and stage when an agent has already handed it off.
2. **Record a milestone.** Write the test result with `memory record`. Include the scope, environment, build and artifact. Keep the working agreements and acceptance criteria in `PATHOS.md`.
3. **Leave the next action.** Use `memory checkpoint` after a meaningful change, before a handoff or before a long session is compacted. A checkpoint can point to the test revision and give a recovery action if its proof goes missing.
4. **Continue across clients.** For stages that can proceed independently, give each writer a separate stage ID. For the same stage, revise the head you read. A conflict in one stage still leaves other stages readable.

The new reader should open the evidence before relying on it. A file marked present may still be stale or may have changed at the same path. A test result or a proposed next action carries its original scope and gives no authority to publish or deploy.

## What PATHOS Captures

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

- **Project guide.** Keep objectives, work preferences and the proof standard in `PATHOS.md`. A new enrollment can import its existence as an unverified reference. Use the [handoff template](skill/references/pathos-handoff-template.md) to start.
- **Working records.** Decisions, test results, open work and the next action live in local SQLite. A stage checkpoint can point to a specific test revision. The project overview is capped at about 8 KB.
- **Revisions and parallel work.** Replaying an event is idempotent. An explicit parent revises a record. Two incompatible revisions of the same parent stay visible until resolved with `memory resolve`. Worktrees share a project through Git's common directory. Tests in different environments retain their own results.
- **Evidence and transfer.** A reviewed JSON export carries portable records. Enroll the same project ID on the receiving host before importing. Evidence stored solely on the sending host is unavailable after transfer. Checkpoint bundles use version 2 and require the updated CLI.

From the quickstart directory, preview the bundle, read it, and then write a new export file:

```sh
node ../../bin/pathos.mjs memory export
node ../../bin/pathos.mjs memory export --out ../../.pathos/lighthouse-transfer.json --reviewed
```

Use `memory import --file <bundle>` in the receiving project. See [memory commands and data contracts](skill/references/continuous-memory.md) and the [SQLite implementation](skill/bin/memory.mjs).

## Usage and PATHOS PANNEL

`pathos usage sample opening` reads a client's native usage at a milestone. Codex can identify the current chat via `CODEX_THREAD_ID`. For a specific recording use `--client` and `--session`. Compare deltas within one session. Input, cache read, cache write and output are kept separately. Reasoning is part of output. Context measures current window occupancy, and quota measures the account limit reported by the client.

For multi-client token and API cost reports across Claude Code, Codex and Antigravity, pass a report mode flag (`--daily`, `--weekly`, `--monthly`, `--session` or `--blocks`) with optional `--since`, `--until`, `--client` and `--json` (`schema: "pathos-usage-report-v1"`). USD estimates use the bundled [multi-client rate catalog](skill/references/usage-rates.json) and [OpenAI API rate catalog](skill/references/openai-rates.json) (overridable via `PATHOS_USAGE_RATES`), while bare `pathos usage report` still lists saved SQLite milestones. Models without an API tariff are flagged explicitly as `"sem tarifa"`. For Codex, pricing follows the request's model, service tier and length, matching separate compact events once by response ID. See the [Codex ledger](skill/bin/usage-codex.mjs), [report engine](skill/bin/usage-report.mjs) and [sample format](skill/references/continuous-memory.md).

To pick a model by cost and task, run `pathos usage models [--client claude|codex|antigravity] [--task <word>] [--all] [--json]` (`schema: "pathos-usage-models-v1"`). It lists each current model with its line, standard price per 1M input and output tokens and what it is best for, from cheapest to most expensive.

```sh
pathos usage report --daily --since 20261201
pathos usage report --session --last 10 --json
pathos usage report --blocks --active
```

The browser dashboard shows saved milestones. **PATHOS PANNEL** is the Windows x64 session and round browser. From the repository root, with Tkinter available:

```powershell
Set-Location windows
python -m pip install -r requirements.txt
python painel.pyw
```

Select Codex, a session and a round. The compactation check shows the historical report, native tokens, separate compaction tokens and the residual for that round.

![PATHOS PANNEL showing a synthetic Codex session and its round reconciliation](docs/pathos-pannel-example.png)

### Panorama

`pathos panorama` prints a concise read-only status summary (<= 1,200 bytes, plain text) of the active mission stage, pending user decisions, live Claude/Codex/Antigravity sessions, recent records, and quota alerts (`> 80%` or missing reading). Add `--json` for the structured model, `serve [--port 4317]` for the local loopback panel (`/`, `/data.json`, `/trilho`), or `--html --out <file>` for a static HTML snapshot. Panorama never mutates SQLite or memory state.

```sh
pathos panorama
pathos panorama --json
pathos panorama serve --port 4317
pathos panorama --html --out .pathos/panorama.html
```

## Known Limits

| Client | Verified integration |
| --- | --- |
| Codex Desktop on Windows | Live startup, resume after compaction and native sampling. Session and round reconciliation verified in the Windows panel. |
| Claude Code on Windows | Live startup checkpoint verified in a separate test configuration. Pre-compaction output tested with fixtures. |
| Antigravity | Startup checkpoint received in a live run. The full response and usage round trip remain pending. Hook output contracts are tested with fixtures. |
| macOS | The portable CLI and manual flow are available. A PATHOS transfer and live hook run on a Mac are pending. |

The Windows panel lists Codex and Claude Code. The round reconciliation shown above applies to Codex. The CLI can also read supported Antigravity telemetry. Client schemas and hook support can change. Confirm a fresh session resumes correctly before relying on an automatic hook. When a hook fails, the last valid checkpoint remains available through the CLI.

## Security

Records and usage samples are stored locally. Reviewed exports carry structured records and omit native usage logs and local evidence paths. Inspect the preview for project-specific private information before transferring it. Keep secrets and raw transcripts out of records. The browser dashboard listens on loopback.

The optional proposal extractor works with offline fixtures. A Cerebras call requires a reviewed excerpt hash, explicit pricing and a spending limit. It produces suggestions that need review. On Windows, `pathos credentials set cerebras --clipboard` can save the key with per-user DPAPI protection. The credential remains outside the project catalog and is read for explicitly requested inference. [Credential and extraction setup](skill/references/continuous-memory.md) · [Security policy](SECURITY.md)

Custodian starts with an inventory. An explicit apply moves eligible artifacts into a local archive, with a receipt. Run `custodian scan --dry-run` before making changes and inspect the paths. See the [Custodian procedure](skill/SKILL.md).

## Repository and contributing

| Location | Responsibility |
| --- | --- |
| [`skill/`](skill/) | Skill, runtime, hook installer, reference material and tests |
| [`bin/`](bin/) | Public CLI launcher |
| [`windows/`](windows/) | Windows panel and round comparison |
| [`docs/examples/`](docs/examples/) | Synthetic quickstart records and evidence |
| [`src/`](src/) | Public landing page |

Run `node --test skill/test/*.test.mjs`, `npm run test:cli` and `npm run lint:docs` before opening a PR. Include the environment and actual result for changes that affect proof or usage attribution. See [Contributing](CONTRIBUTING.md), the [project site](https://maxkle1nz.github.io/pathos/) and the [MIT license](LICENSE).
