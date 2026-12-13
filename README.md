[English](README.md) · [Português (Brasil)](README.pt-BR.md)

# PATHOS

**Pick up where the evidence leaves off.**

Your coding agent says the recovery test passed. Tomorrow a different agent takes over. Did anyone actually restart the desktop app?

PATHOS keeps a local project record that Codex, Claude Code and Antigravity can read across sessions. In the [Lighthouse example](docs/examples/lighthouse-checkpoint.json), the next agent gets this handoff.

> **Passed** · The previous checkpoint survived an interrupted write on build `demo-1`.
>
> **Still open** · Restart from the desktop shortcut.
>
> **First action** · Read the [test report](docs/examples/checkpoint-proof.txt), then run the restart check. If the report is missing, repeat the recovery test first.

You can close the chat. The distinction survives.

[Try the example](#quickstart) · [Install](#install) · [Operations guide](docs/guide.md) · [Agent manual](skill/PATHOS.md) · [MIT](LICENSE)

<p align="center"><img src="docs/images/panorama.png" width="360" alt="PATHOS Panorama · Lighthouse · demo"></p>

*Panorama with synthetic project data. The same local catalog feeds the CLI and the dashboard.*

## Quickstart

You need **Node.js 24** and **Git**. Unpack the source ZIP or clone [the repository](https://github.com/maxkle1nz/pathos). Start in its root in a fresh terminal. The demo uses its own catalog and runs without an account, package installation or model call.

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

In either shell, register the sample project, load its records and ask for the exact stage.

```sh
node ../../bin/pathos.mjs memory init lighthouse-demo
node ../../bin/pathos.mjs memory record --file lighthouse-events.json
node ../../bin/pathos.mjs memory checkpoint --file lighthouse-checkpoint.json
node ../../bin/pathos.mjs memory resume --mission main --stage restart-check
```

Read `proof.result` beside `next`. A pass belongs to a particular test, build and environment. The desktop check is still open. On the first run, `proofCoverage.status` should say `no-baseline`. Open the report linked above and pin the local evidence you just reviewed.

```sh
node ../../bin/pathos.mjs memory drift --pin
node ../../bin/pathos.mjs memory resume --mission main --stage restart-check
```

The second read should say `verified`. Change a word in the demo report and repeat the last command to see `changed`. A matching hash tells you the file is unchanged. Only a test can tell you how the app behaves. Close this terminal to leave the demo catalog behind.

## Install

Open a new terminal in the source root. The first command previews the destinations. The second copies the skill and CLI to the Codex profile and writes launchers to `~/.local/bin`. Use `claude` instead for Claude Code.

```sh
node bin/install.mjs codex
node bin/install.mjs codex --apply
```

The installer leaves PATH and hooks alone by default. It prints a direct command if the launchers are outside PATH. For a second client, keep the first launcher and opt into automatic session handoffs.

```sh
node bin/install.mjs claude --no-shim --hooks
node bin/install.mjs claude --no-shim --hooks --apply
```

Review the client's trust prompt and confirm the next session receives the expected project. `--json` lists individual changes. `--upgrade` backs up files it replaces. See [locations, updates and recovery](docs/install.md) for custom profiles, Antigravity and rollback.

In your working repository, run `pathos memory init my-project` once. Record a decision with `pathos memory decide "Use SQLite for the catalog" --id catalog-store`. Start another shell there and run `pathos memory resume`. Give each project its own stable ID.

## Reuse work with N1ND

The offline installer checks the bundled N1ND files and reports the engine version before writing. Add `--hooks` for prompt suggestions in Codex or Claude Code. Set `PATHOS_PYTHON` if Python 3.10+ is outside PATH.

Run `pathos n1nd advise "Copy lines from two files"` for a local recommendation. Prompt hooks and inline mission plans can suggest a route. After validation, feed measured outcomes to `pathos n1nd observe` to learn when a script or direct work costs less.

[Choose a route](docs/n1nd.md#system-map) before delegating repeated work. The [system map](docs/system-map.yml) lists N1ND as a PATHOS product. Build it from the checkout root and use `pathos map context --project pathos --files skill/bin/n1nd/agent.py` to see a module's role.

PATHOS includes [N1ND](docs/n1nd.md) for agents that assemble text or repeat structured edits. Run `pathos agent route work.jobs.json` to separate local proposals from tasks that need a model. After checking a result, teach it with `pathos n1nd accept work.jobs.json verified.json`. Agents attached to the same PATHOS project can reuse the operation. A fully covered `@jobs:` dispatch skips the provider. Jobs can also contain only an ID and request; eligible independently verified results can be learned and reused by reference. Ordinary prompts keep their usual behavior.

For trusted agents in the same project, `pathos n1nd dispatch manifest.json` interleaves their prepared independent batches and groups only pending jobs for manual dispatch. Validate proposals and accept verified answers by original batch. For independent prepared batches, `pathos n1nd queue a.jobs.json b.jobs.json` groups pending jobs for manual dispatch. Validate local proposals separately and accept independently verified answers per original batch. Two approved examples can confirm a limited JavaScript syntax pattern when one example cannot establish its fixed keywords. See the guide for limits and mappings.

The bundled engine needs Python 3.10+ when invoked. Its CLI and stdio MCP server can compose files from references and literal text, preview changes and undo a write by receipt. The router never applies a proposed edit.

## What PATHOS Captures

| When you ask… | Where to look |
| --- | --- |
| What did we agree on? | `pathos memory norte` holds the project goal. Decisions keep their revisions and optional checks. |
| What still needs me? | Session notices put the current project first and highlight requests for a human decision. `pathos memory promises` shows the list. |
| Can I trust this handoff? | `pathos memory drift` shows changed files, conflicts, missing baselines and evidence it skipped. A stage points to the exact test revision. |
| Did the agent finish the job? | `pathos mission done` archives the run. `pathos mission verify` links a completed build to a passing checkpoint and a local file. Human approval stays separate. |
| What did it cost to get there? | `pathos mission plan` with `--task` and `--risk` compares measured costs through verification, including linked rework. Missing evidence or incomplete costs leave the figure unknown. |

![PATHOS connects local project decisions, commitments and evidence across clients](docs/images/pathos-map.svg)

## Usage and PATHOS PANNEL

`pathos usage sample` reads native telemetry. A context window measures one request, a session accumulates tokens, and a provider sets the quota. Estimated API cost is a separate measure. `pathos statusline` puts available readings in the terminal.

![Example terminal status with synthetic quota readings](docs/images/statusline.svg)

[PATHOS PANNEL for Windows](windows/) compares local sessions and rounds. `pathos panorama serve` serves the project view on loopback. `pathos pool` tracks account availability and keeps a refused account out of automatic selection until a successful check.

<details>
<summary>Find a command by the work you need to do</summary>

| Task | Commands |
| --- | --- |
| Understand a workspace | `pathos projects` · `pathos status` · `pathos map` |
| Close a session or brief the next agent | `pathos session` · `pathos handoff` · `pathos next-prompt` |
| Coordinate work | `pathos role` · `pathos agent` · `pathos inbox` · `pathos tell` · `pathos found` |
| Inspect safeguards and local artifacts | `pathos guard` · `pathos credentials` · `pathos custodian` |

Use `pathos <group> --help` or the [full guide](docs/guide.md) for examples.

</details>

## Known Limits

The CLI works with hooks disabled. Client support varies by version and OS. Live hook coverage on macOS and the full Antigravity usage round trip are still pending. A launcher's Windows console settings cannot control every external program. See [integration coverage](docs/guide.md#known-limits).

## Security

The catalog lives in local SQLite. Keep secrets and raw transcripts out of records. Review exports and executable decision checks. With a Cerebras key configured, optional helpers and session hooks can send excerpts to Cerebras. Agent dispatch and live account checks contact providers. Read the [security policy](SECURITY.md) and [privacy details](docs/guide.md#privacy-and-what-stays-local) before enabling integrations.

## Support PATHOS

Did PATHOS save you from explaining your project all over again? [Support development on GitHub Sponsors](https://github.com/sponsors/maxkle1nz). A one-time $10 contribution helps maintain cross-agent handoff tests. PATHOS stays free under MIT.

## Repository and contributing

Start in [the CLI](skill/bin/), [tests](skill/test/) or [system map](docs/system-map.yml). The [site](src/) uses examples. For a change, update both READMEs and the manual, run the [checks](docs/install.md#contributing), and include passing, failing and skipped counts.

PATHOS is released under the [MIT License](LICENSE). The bundled [agy bridge](skill/agy/VENDORED.md) carries its [own MIT notice](skill/agy/LICENSE). Keep both notices when distributing the bundle.
