[English](README.md) · [Português (Brasil)](README.pt-BR.md)

# PATHOS

Local project continuity for Codex, Claude Code and Antigravity. Carry approved decisions, test results and next steps into the next chat, with enough evidence to pick up the work.

In the example below, one chat approves atomic checkpoint writes, verifies recovery after an interruption, and leaves the desktop restart test pending. A new chat recovers all three records and opens the proof for the interruption test. The pending test stays pending.

## Quickstart

Use Node.js 24 and Git. The example uses a separate local database inside the checkout. The bundled events and evidence are synthetic.

### POSIX shells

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

`resume` returns a short checkpoint. `show` opens the revision history and tells you whether the evidence is available. Try the resume command from another chat in the same checkout and environment. Use `memory status` to inspect conflicts before continuing.

## Install

The repository launcher is `node bin/pathos.mjs`. Run `npm run pathos -- status` from the checkout or install the skill by copying the contents of `skill/` into your client's skills directory under the name `pathos`. For Codex and Claude Code, that directory is normally `~/.codex/skills/pathos` and `~/.claude/skills/pathos`, respectively. Invoke `$pathos` in a client that loads the skill, or run its CLI directly.

In a regular project, first enroll it with `memory init <project>`. Then run the hook preview from the PATHOS checkout, review the changes and apply them if desired.

```sh
node skill/bin/memory-install.mjs codex --preview
node skill/bin/memory-install.mjs codex --apply
```

The installer accepts `claude` and `antigravity` as well. Use the client's hook trust flow. Install from a stable location since the hook points to the script there. Roll back by removing the PATHOS entries or restoring the installer backup if there were no later changes. For a client without automatic hooks, run `memory resume` at the start and `memory record` at milestones. See the [hook implementation](skill/bin/memory-hook.mjs) and [setup guide](skill/references/continuous-memory.md).

## What PATHOS Captures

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

- **Project guide.** Keep objectives, work preferences and the proof standard in `PATHOS.md`. A new enrollment can import its existence as an unverified reference. Use the [handoff template](skill/references/pathos-handoff-template.md) to start.
- **Working records.** Approved decisions, observed tests, pending work and next steps live in local SQLite. A test can include its branch or scope, environment, build, observed result and evidence. The default resume is capped at about 8 KB so a new chat can orient itself and open only the records it needs.
- **Revisions and parallel work.** Replaying an event is idempotent. An explicit parent revises a record. Two incompatible revisions of the same parent stay visible until resolved with `memory resolve`. Worktrees share a project through Git's common directory. Tests in different environments retain their own results.
- **Evidence and transfer.** `memory show <id>` labels local proof as available or unavailable. A reviewed JSON export carries portable records. On the receiving host, enroll the same project ID before importing. Evidence stored only on the sending host is shown as unavailable.

From the quickstart directory, preview the bundle, read it, and then write a new export file:

```sh
node ../../bin/pathos.mjs memory export
node ../../bin/pathos.mjs memory export --out ../../.pathos/lighthouse-transfer.json --reviewed
```

Use `memory import --file <bundle>` in the receiving project. See [memory commands and data contracts](skill/references/continuous-memory.md) and the [SQLite implementation](skill/bin/memory.mjs).

## Usage and PATHOS PANNEL

`pathos usage sample opening` reads a client's native usage at a milestone. Codex can identify the current chat via `CODEX_THREAD_ID`. For a specific recording use `--client` and `--session`. Compare deltas within one session. Input, cache read, cache write and output are kept separately. Reasoning is part of output. Context measures current window occupancy, and quota measures the account limit reported by the client.

For Codex, pricing follows the request's model, service tier and length. Separate compact events are matched by response ID and priced once. The native counter remains available alongside the breakdown. USD estimates use [published API rates](skill/references/openai-rates.json), with coverage and assumptions shown separately. Standard is the reference when a tier is absent. A partially priced reading shows the covered amount. API estimates and account quotas are separate. See the [Codex ledger](skill/bin/usage-codex.mjs) and [sample format](skill/references/continuous-memory.md).

The browser dashboard shows saved milestones. **PATHOS PANNEL** is the Windows x64 session and round browser. From the repository root, with Tkinter available:

```powershell
Set-Location windows
npm ci
python -m pip install -r requirements.txt
python painel.pyw
```

Select Codex, a session and a round. The compactation check shows the historical report, native tokens, separate compaction tokens and the residual for that round.

![PATHOS PANNEL showing a synthetic Codex session and its round reconciliation](docs/pathos-pannel-example.png)

## Known Limits

| Client | Verified integration |
| --- | --- |
| Codex Desktop on Windows | Live startup, resume after compaction and native sampling. Session and round reconciliation verified in the Windows panel. |
| Claude Code | Startup and pre-compaction hook contracts tested with fixtures. End-to-end live verification is pending. |
| Antigravity | Startup checkpoint received in a live run. The full response and usage round trip remain pending. Hook output contracts are tested with fixtures. |
| macOS | The portable CLI and manual flow are available. A PATHOS transfer and live hook run on a Mac are pending. |

The Windows panel lists Codex and Claude Code. The round reconciliation shown above applies to Codex. The CLI can also read supported Antigravity telemetry. Client schemas and hook support can change. Confirm a fresh session resumes correctly before relying on an automatic hook. When a hook fails, the last valid checkpoint remains available through the CLI.

## Security

Records and usage samples are stored locally. Reviewed exports carry structured records and omit native usage logs and local evidence paths. Inspect the preview for project-specific private information before transferring it. Keep secrets and raw transcripts out of records. The browser dashboard listens on loopback.

The optional proposal extractor works with offline fixtures. A Cerebras call is opt-in and requires a reviewed excerpt hash, explicit pricing and a spending limit. Its suggestions remain proposals until a human or agent reviews them. See the [export and extraction guide](skill/references/continuous-memory.md) and [security policy](SECURITY.md).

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
