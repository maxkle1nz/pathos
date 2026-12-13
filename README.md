[English](README.md) · [Português (Brasil)](README.pt-BR.md)

# PATHOS

PATHOS is the local control plane for one person working with many AI coding agents. It remembers what you decided, what agents promised and what was proven, tracks what each session cost, and hands every new chat the state it needs, in Claude Code, Codex and Antigravity.

<p align="center"><img src="docs/images/panorama.png" width="360" alt="PATHOS Panorama panel, 360 px wide, dark theme, showing synthetic demo data for a project called lighthouse: Claude working on lighthouse, Codex idle, a short user north, two release checkpoints, five decisions recorded today and two open promises."></p>

It is built around proof and trust. PATHOS learns how you work, holds agents to what they said they would do, measures what each session spent, and treats work as done only when a recorded test backs it. Everything lives in a local SQLite catalog, driven by one CLI, a skill and optional client hooks.

## What it does for you

![Diagram: you at the center, PATHOS as a local layer around you that keeps decisions, promises, proof and cost, with Claude Code, Codex and Antigravity connected to it.](docs/images/pathos-map.svg)

**Continuity across chats and clients.** Decisions, test results and checkpoints survive `/clear`, compaction and a switch from one client to another. A checkpoint names the stage, its proof and the first action, so the next chat resumes without rereading a transcript. Attach an executable check to a decision with `decide --check "<cmd>"` (`--check-cwd <dir>` optional) and verify active rules with `pathos memory checks` (`--dry-run`, `--id`, `--timeout`, `--json`, `schema: "pathos-memory-checks-v1"`). SessionStart shows the violated checks of the last run (at most 6 lines) and refreshes them in a detached process, so a slow check never delays a session. Keep future ideas out of active decisions with `memory idea` and list them with `memory ideas` (or move an existing decision with `--from-decision <id>`).

```sh
pathos memory decide "Use SQLite for the catalog" --id catalog-store --check "npm run lint:docs"
pathos memory checks --dry-run
pathos memory idea "Add an offline bundle diff view" --id bundle-diff
pathos memory ideas
pathos memory resume --mission main --stage restart-check
```

**Check a handoff.** Run `pathos memory drift [--project <slug> | --all] [--json]` to find broken checkpoint references, conflicting revisions and missing local evidence. A checkpoint that still cites a superseded proof blocks `--pin` until the checkpoint is updated. The check reads the catalog without running stored commands. After review, use `pathos memory drift --pin` to save a private project baseline of active decision revisions and local evidence hashes. Later runs flag changed or removed decisions and changed files. New decisions, new evidence and open promises go to `review`. SessionStart shows cached warnings and refreshes them in the background.

**Promises.** When an agent says it will do something, record it. Open promises show up at the start of every session and before compaction until someone closes them with proof or drops them with a reason.

```sh
pathos memory promise "Write the release notes" --id release-notes --by agent
pathos memory promise --done release-notes --proof "CHANGELOG.md updated in the release commit"
```

Promise text accepts up to 600 characters. Validation reports missing record fields together and identifies sensitive matches by type and position without printing their contents; rewrite the field and retry.

`pathos memory promises verify [--project <slug>|--all] [--json]` lists open promises that local evidence says are probably done: a cited finding (`fnd-N`) already triaged, a cited PR, commit or branch already merged, or the title's keywords in a later commit subject. Nothing is closed by listing; those promises carry `(conferir: <evidence>)` in the session-start and pre-compaction block. Close one at a time with `pathos memory promises verify --apply <id>` (it records the evidence as proof) or mark the evidence wrong with `--reject <id>`. For weak matches, `--judge <id>` prints a reviewable excerpt and its hash; only `--send-reviewed <hash>` sends it to the Cerebras judge, whose answer counts as a proposal only when it quotes a literal line of the excerpt. `--score` shows confirmed, rejected and pending proposals. Headlight capture ignores generic agent commitments that name no id, file, command or PR.

**Cost, quota and model choice.** Sample native usage at milestones, report token use and estimated API cost across clients, and pick the cheapest model that fits a task. The Claude Code status line shows context and plan quota as you work.

```sh
pathos usage sample opening --client claude
pathos usage models --task code
```

![Terminal output of pathos statusline with demo data: model Sonnet, context 68k of 200k (34%), pace label, five-hour quota 38%, weekly quota 71% with reset times; second line with the whole account pool.](docs/images/statusline.svg)

**Your agent fleet.** `pathos agent` dispatches and follows Antigravity agents, with an explicit `--yes` before anything starts, a ledger of what ran and a quota check. Dispatches can register a mission automatically with `--mission <id> --report <file>` (or `--report` alone, deriving the slug from `--title`). In Claude Code, the optional [`/proximo` plugin](integrations/claude-code/pathos-proximo/) drafts your next prompt from the end of the conversation and the project memory.

```sh
pathos agent quota
pathos agent ledger
pathos agent new --yes --model flash_lite --here --mission feat-x --report REPORT.md "Implement task"
```

**Real mission state across external agents.** `pathos mission` tracks Codex and Antigravity runs by their actual process, conversation, git worktree, and report baseline (hash and mtime at start, or `"ausente"`), distinguishing `RUNNING`, `DONE`, `STALE`, and `DEAD` (`schema: "pathos-mission-v1"`). Conversations ending in `ERROR_MESSAGE` turn `DEAD` after `--error-grace-minutes` (default 5) without a new report, while recent errors stay `RUNNING` for retry, and tool failures (status 7) never terminate active conversations. Use `wait` instead of ad-hoc polling loops, `handoff` to write a compact continuation package (`<missions>/<id>.handoff.md`), and `done` to archive finished missions.

```sh
pathos mission start --id feat-x --workspace . --agent codex:4242 --report REPORT.md
pathos mission status
pathos mission wait feat-x --timeout 30m
pathos mission handoff feat-x --to codex:b
pathos mission done feat-x
```

**Archiving a live mission.** `mission done` refuses a mission that is still `RUNNING` (exit 1; `--json` returns `{ archived: false, state, reason }`). Wait with `pathos mission wait`, or pass `--force` to archive anyway; the mission file then records `forcedWhileAlive: true`. A `STALE` mission is archived with a one-line warning.

**Mission commits and files.** `mission start` records the workspace's `startCommit` and `branch`. The first `mission wait` that sees `DONE`, or `mission done` when archiving, records `endCommit` and combines Git's endpoint diff with staged, unstaged and untracked paths present at completion. `mission status --json` exposes the repo-relative `filesTouched` list (up to 500 sorted paths) and the full deduplicated `filesTouchedTotal`. Unavailable fields are null. For new missions, `gitReason` explains missing Git data.

**Mission planning and calibration.** Run `pathos mission plan ./BRIEF.md --task code --json` to compare subscription accounts by quota headroom, reset time, and estimated tokens and USD. Exhausted accounts are excluded, reserve accounts follow the other subscriptions, and API options require the owner's approval. Pass the returned ID as `--plan <id>` and the chosen `--model <id>` to `mission start` or `agent new`. Use `mission start --account <name> --session <id>` when the account or exact telemetry session cannot be inferred. `mission done` archives session usage and quota changes from matching windows. `pathos mission plan --history` shows forecast errors and range coverage. `mission start` also takes `--task <text>`, `--risk low|med|high` and `--rework-of <id>` (the task defaults to the plan's), and every archived mission, including those `pool run` archives, has `verification.status = "unverified"`: an agent finishing is not an approval.

**Account rotation for headless agents.** `pathos pool` (`status`, `add`, `import`, `setup`, `login`, `env`, `run`, `rules`, `watch`, `doctor`) isolates Codex (`CODEX_HOME`) and Claude (`CLAUDE_CONFIG_DIR`) accounts, picks the account with the most headroom (keeping `manual` accounts explicit-only and `paid` API accounts excluded unless `--allow-paid` is passed with the owner's approval), and switches automatically on quota exhaustion—copying the active session file to the next account and resuming it (`codex exec resume` / `claude -p --resume`), or restarting from `mission handoff` when `--mission <id>` is given and no session file exists. Pool rotation serves headless agents (`codex exec`, `claude -p`); interactive sessions switch accounts by opening a new chat with `pathos mission handoff`.

**Codex on Windows.** The Codex sandbox on Windows either opens a UAC prompt on your screen (`elevated`) or fails every command (`unelevated`, error 5), so `pathos pool run codex` refuses on Windows and points to `pathos pool run claude`. Pass `--allow-windows-uac` to accept the prompt. `pathos mission plan` leaves Codex accounts out on Windows (and says why) unless it gets the same flag, and `pathos pool status` warns for each Codex account whose `config.toml` sets `[windows] sandbox = "elevated"` (PATHOS only reads that key).

Each run prints the available accounts and their reset times to stderr; when no eligible account is left, it names free accounts of the other client.

Use `pathos pool add claude a --reserve` to keep account A as an automatic fallback before paid accounts, and `--no-reserve` to restore its priority. The Claude status line stores quota by account directory for `pool status` and `pool run`. Headless runs with `--output-format stream-json` also record the account quota from the `rate_limit_event` line. When the lean profile comes from `defaultProfile`, the pool tells the launching agent what the child lacks so it can relaunch with `--profile completo`.

**Lean agents.** `pathos pool run claude --profile enxuto` (alias `lean`; `completo`/`full` is the default unless `defaultProfile` is set in the pool config) adds `--strict-mcp-config` with an empty MCP config, `--disable-slash-commands`, `--tools Bash,Read,Edit,Write,Grep,Glob` and, when no format was chosen, `--output-format stream-json --verbose`, without repeating flags you passed. In a first call with the task "ok" this cut Claude from 49.4k to 25.0k tokens. The profile survives resume and is stored on the `--mission`, so `mission plan --history` can compare runs. `pathos pool add <tool> <name> --agent-only` marks an agents-only account: it receives `pathos pool rules` (a local `agent-rules.md` outside the repository; `rules init` writes a generic template) as `CLAUDE.md` or `AGENTS.md` instead of the owner's global instructions. On Codex, the lean profile changes no flags; the gain comes from `--agent-only`.

**Watch.** `pool run` reads the child's stream line by line without calling any model and prints `[vigia]` notices to stderr (with `--mission`, also to `pathos inbox`, without duplicates). A tool blocked by permission, sandbox or approval warns the first time and stops the child on the third in a row, exiting 77 with the command to relaunch (`-s workspace-write` on Codex, `--permission-mode acceptEdits` on Claude). The watch starts counting calls without a write after the first write or the first 40 tool calls, whichever comes first. It warns at 15 consecutive calls without a write. Read-only missions (review, scan, verdict) skip that warning: pass `--leitura` (or `--read-only`) before the `--`, or launch Codex with `-s read-only` or without any `-s`/`--sandbox` (the `codex exec` default is read-only), or Claude with `--permission-mode plan`. It also warns when the same call repeats three times. Each of those warning types can fire at most once every 30 tool calls. Fifty lines of the JSON stream without any known event warn once that the watch is blind, since the CLI may have changed its format. Silence for the configured limit stops the child and resumes the same session, at most twice (then exit 124). With `--report <file>` or the mission report, a write-enabled run that exits cleanly with the report missing or unchanged gets one short resume asking for it. `--no-watch` turns all of this off.

Set a project's silence limit with `pathos pool watch set --project <slug> --silence <s>` and list the limits with `pathos pool watch show`. The pool uses `--watch-silence <s>` first, then `watch.projects["<slug>"].silenceSeconds` in `accounts.json`, then 600 seconds. It looks up the enrolled PATHOS project of the `--mission` workspace and uses the current directory if the mission does not identify a project.

For Codex outside Git, the pool adds `--skip-git-repo-check`. In a Git workspace with write access it checks `user.name` and `user.email`, reminds that the delegator commits, and shows `git status --short` at the end. For read-only runs with a report, the pool saves the final response itself, without asking the agent to write it.

**Automatic missions.** `pathos pool run` prints `[missao] <id> registrada automaticamente` to stderr when it starts the child. It records the workspace (the current directory or Codex's `-C`), PID, account and model when known. At exit, it archives the result and measures usage and comparable quota windows through the `mission done` flow. See the observations with `pathos mission plan --history --json`. Use `--mission <id>` to link an existing mission and finish it with `pathos mission done <id>`, or `--no-mission` to skip tracking. The linked or generated ID reaches the child as `PATHOS_MISSION`.

**Delegator startup.** A configured pool adds a three-line card to SessionStart for the project's active `delegador` role. It includes a command to copy and remaining quota from local readings, measured against the tightest active window. Regular accounts take priority over reserves.

**Pool assurance.** The mission stores the account that ran and the session it announced, so `mission done` reads tokens in that account's directory. Claude's `stream-json` result provides `usage` and `total_cost_usd` when available. A `mission done` that ends with empty `usage` or `quotaDelta` prints `PATHOS warning: medicao incompleta (<field>)` and opens one review item in `pathos inbox`. `pathos pool doctor` checks the config, logins (file presence only), agent rules and CLI versions, and records the versions it saw; `--live` runs the smallest task (`responda so: ok`, Haiku on Claude, the cheapest allowed model on Codex) on each logged-in, non-exhausted account and checks that the stream still carries what PATHOS reads. `manual` accounts are excluded from the check; `paid` accounts run only with `--include-paid`. Every failure goes to the inbox, and when a recorded CLI version changes, the next `pool run` asks for `pathos pool doctor --live`.

```sh
pathos pool add codex a
pathos pool setup codex b
pathos pool status
pathos pool doctor --live
pathos pool run codex --mission feat-x -- exec -m gpt-6 "Implement task"
```

**How to work with you.** A sintonia card, one for you and one per project, carries your working preferences into every new session. With a Cerebras key, the hooks also draft updates to it from recent transcripts for you to review.

```sh
pathos memory sintonia show --user
```

Agents that call the CLI should read the [field manual](skill/PATHOS.md): short notes on the syntax mistakes agents actually made.

## What runs on its own

Once the hooks are installed, you do not need to remember any of the commands above to keep continuity:

- **Session start.** The new chat receives your sintonia card, active decisions, open promises and the checkpoint to resume. After `/clear`, it receives only the slim resume of the stage you were on.
- **Before compaction.** Decisions, promises and the checkpoint are injected again so they survive the summary.
- **End of each turn.** A usage sample is saved and a one-line usage summary is shown. Set `PATHOS_USAGE_LINE=0` to hide it; in Antigravity the line is off unless set to `1`.
- **Session start sweep.** With a Cerebras key, SessionStart reads the sessions not yet read by the sintonia pass in the background. Set `PATHOS_HEADLIGHT_SWEEP=0` to skip it, for example in a lab with a fresh `PATHOS_MEMORY_HOME`.
- **Session end (Claude Code).** Pending session rotations are checked and, with a Cerebras key, the sintonia pass runs.
- **Status line (Claude Code).** Point `statusLine` in your Claude Code settings to `pathos statusline` to see two lines. Line 1: context, plan quota and one pace label for the current account (`ritmo ok`, `acelerado` or `vai faltar`). Line 2: the whole pool (`pool · claude/b ⛔ até 01:20 (sem 86%) · claude/a 5h 47% sem 59% · codex a 12% b 3% · agy gemini sem 94% ⚠`), where every percentage is quota used. ⛔ is an exhausted account with its return time and ⚠ means under 10% left. Line 2 only reads a cache in the PATHOS data folder (`statusline/pool.json`); when it is older than 2 minutes a detached worker refreshes it from `pool status` (with a lock, so parallel renders start one refresh) and reads `agy quota` at most every 10 minutes. A cache older than 5 minutes shows its age (`há 7 min`); with no cache yet the line reads `pool · atualizando…`. Before the first model response, the header can read the active subscription from Anthropic for file-backed OAuth profiles. Set `PATHOS_STATUSLINE_REFRESH=off` to disable both background pool refresh and this fallback. The quota reading is also cached for `usage sample` and the panels.

The hooks run on Claude Code, Codex and Antigravity, with the events each client supports. PATHOS has no scheduler of its own.

Session auto-binding is opt-in per project: `pathos memory rotate policy --auto-bind on` binds an unbound main Claude session at Stop to `<project>/session` / `session-close` in its worktree. Use `--auto-bind off` to disable it and `pathos memory rotate status` to inspect the policy. A main Claude session opened outside any project folder is also bound when it holds a live delegator role (`pathos role set delegador --project <slug> --session <id> --client claude`) for exactly one opted-in project; it then works in that project's registered root, and `pathos session close --client claude --session <id>` follows the binding from that outside folder. Roles in two projects leave the session unbound (`ambiguous-role`). Codex, Antigravity and subagents are not automatically bound. A requested handoff uses `pathos session close` before rotation. While the same handoff problems persist, the request repeats on up to three Stops, in case the client dropped one. The "can be rotated" notice also shows on up to three Stops, counting only Stops that display it (not the ones PATHOS itself continued); the repeats reach the user only and never block or continue the agent. A successor does not rotate the revision it resumed: it needs a newer handoff, and its context counts only after it grows past its own start.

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

To call plain `pathos` from cmd, PowerShell, Git Bash and agent shells, add `--shim-dir <folder>` to an `--apply` run. It writes `pathos.cmd` and an extensionless POSIX `pathos` script into that folder, both running the installed `pathos.mjs`. Put that folder on your user `PATH` (Git Bash and subagent shells inherit it); without it, shells answer `command not found` and the fallback is `node <path>/bin/pathos.mjs`. The same run also writes `agy` and `agy.cmd` shims that call the vendored `agy.py` with the Python it finds (`py -3`, `python3` or `python`); `pathos agent doctor` warns when `agy` is not on `PATH` and prints this command as the fix.

The Git Bash launcher preserves quoted arguments and passes POSIX paths through as typed.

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

### Propose memory entries

Run `pathos memory propose --file excerpt.txt` to review a checked excerpt and its hash locally. Add `--response proposals.json` to test with an offline fixture. For Cerebras, pass the reviewed hash with `--send-reviewed`, a `--model`, both rates per million tokens and a `--max-usd` budget. The output limit defaults to 8,000 tokens. Use `--max-output` to adjust it, including when the provider reports empty content after reaching the limit.

The command returns pending proposals of kind `decision`, `test`, `pending`, `next` or `idea`, each backed by a literal quote. It checks the first 32 candidates and reports the counts of invalid and excess entries. See the [field manual](skill/PATHOS.md#propose-memory-entries) for the flags and fixture format.

### Project north star

`pathos memory norte [--project <slug>]` shows the project's north star and the user's north star, with their dates and origins. The general `pathos memory resume` opens with the project's statement and prompts the agent to ask the user for it if it is missing.

`pathos memory norte set "<user's exact words>" [--project <slug>]` records a statement written or confirmed by the user. Add `--vision "<text>"`, `--proven "<text>"`, or repeat `--non-claim "<text>"` to document the vision, verified results, and claims to avoid. Each edit preserves the previous revision in `pathos memory show norte`. Panorama reads the same active decision.

### Close a session

```sh
pathos session close --next "Open the test log"
pathos session close --next "Open the test log" --dry-run
```

The command writes `.agent/FECHAMENTO-<YYYYMMDD>.md` at the worktree root. It includes Git state, today's active project decisions, open findings, recorded missions, today's local commit history (including merged PRs), and the next actions. The checkpoint stores the first action. Use `--summary`, `--mission` and `--stage` to describe a specific handoff, and repeat `--next` for more actions.

Use `--project` to select a registered project explicitly, and `--client` or `--session` to select the source of the native usage sample. Pass verified observations with repeatable `--ficha-line` flags, or follow the ficha command printed by the close. Repeating the same close reuses the handoff, checkpoint, identical ficha, and usage sample for that native session. A changed handoff on the same day gets a numbered suffix. Dry run shows the steps and Markdown without writing. If a step fails, the command still tries the other steps and exits nonzero. A read-only catalog queues the usage sample for the next writable operation.

Run `pathos memory resume --mission lighthouse/session --stage session-close` to find the default stage for the `lighthouse` project. In checkpoint JSON, `proof` accepts the test revision UUID returned by `memory record`. For a local handoff file, set `evidence.label`, `evidence.path`, and `ifUnavailable`.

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

`pathos usage pace [--client claude|codex|antigravity] [--json]` compares quota used with elapsed time in each five-hour or weekly window (`schema: "pathos-usage-pace-v1"`) and reports slack, on pace, or will exhaust before renewal (with the time, and the day when it is not today); below 10% elapsed it says it is too early to project. It also covers Antigravity and prints `cota baixa: <engine> X%` when any engine has less than 15% left (also shown by `pathos usage models`). The Claude status line adds an `estoura ~HH:MM` marker only when a window is projected to run out before renewal. Each Claude and Codex pool account gets its own lines (`accounts` in JSON); one without a cached reading shows `sem leitura`.

```sh
pathos usage pace
pathos usage pace --client claude --json
```

`pathos usage sample opening` reads a client's native usage at a milestone. Codex can identify the current chat via `CODEX_THREAD_ID`. For a specific recording use `--client` and `--session`. Compare deltas within one session. Input, cache read, cache write and output are kept separately. Reasoning is part of output. Context measures current window occupancy, and quota measures the account limit reported by the client.

Without a milestone, `pathos usage sample` uses the local time as `sample-HHMM` and prints a warning. If SQLite is read-only, PATHOS queues the sample under the catalog's `pending` directory or in the OS temporary directory. The next successful write to that catalog merges queued samples.

For multi-client token and API cost reports across Claude Code, Codex and Antigravity, pass a report mode flag (`--daily`, `--weekly`, `--monthly`, `--session` or `--blocks`) with optional `--since`, `--until`, `--client` and `--json` (`schema: "pathos-usage-report-v1"`). USD estimates use the bundled [multi-client rate catalog](skill/references/usage-rates.json) and [OpenAI API rate catalog](skill/references/openai-rates.json) (overridable via `PATHOS_USAGE_RATES`), while bare `pathos usage report` still lists saved SQLite milestones. Models without an API tariff are flagged explicitly as `"sem tarifa"`. Report modes read every Claude and Codex pool account plus the default home; a session copied between accounts by the pool counts once (Claude by message ID, Codex by session and event), and the `Por conta (principal vs subagente)` table (`accounts` and `agents` in JSON) separates in-session subagents from the main session, marking accounts with no session folder as `sem leitura`. For Codex, pricing follows the request's model, service tier and length, matching separate compact events once by response ID. See the [Codex ledger](skill/bin/usage-codex.mjs), [report engine](skill/bin/usage-report.mjs) and [sample format](skill/references/continuous-memory.md).

To pick a model by cost and task, run `pathos usage models [--client claude|codex|antigravity] [--task <word>] [--all] [--json]` (`schema: "pathos-usage-models-v1"`). It lists each current model with its line, standard price per 1M input and output tokens and what it is best for, from cheapest to most expensive.

![Terminal output of pathos usage models --task summary: a table of client, model, line, price per million input and output tokens and best use, from cheapest to most expensive.](docs/images/usage-models.svg)

To refresh rates from LiteLLM's public catalog without overwriting `line` or `bestFor`, run `pathos usage rates update [--dry-run] [--json] [--source <url|file>]`.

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

`pathos panorama` prints a concise read-only status summary (<= 1,200 bytes, plain text) of the active mission stage, pending user decisions, live Claude/Codex/Antigravity sessions, recent records, and quota alerts (`> 80%` or missing reading). Add `--json` for the structured model, `serve [--port 4317]` for the local loopback panel (`/`, `/data.json`, `/agentes.json`, `/trilho`, `/config.json`), or `--html --out <file>` for a static HTML snapshot. The panel has a Consumo tab (spend per day, session and client, read from `pathos usage report`), a settings page, and pt-BR/en text. Panorama never mutates SQLite or memory state; its only write is its own settings file (`POST /config.json`, same origin only), stored under `%APPDATA%/pathos-panorama/config.json` or the path in `PANORAMA_CONFIG`.

```sh
pathos panorama
pathos panorama --json
pathos panorama serve --port 4317
pathos panorama --html --out .pathos/panorama.html
```

### Project catalog

`pathos projects list [--json]` is a read-only view of the memory catalog (opened read-only, it never writes `state.sqlite`). Each enrolled project prints `{slug, roots[], enrolled, lastEventAt, records}`: where it lives (the main checkout plus any attached workspace aliases), when it last recorded an event, and how many current records it holds. Panorama and other status surfaces use it, together with a per-folder project lookup that resolves each distinct folder (or worktree) with git once, to decide which project a session belongs to.

```sh
pathos projects list --json
```

### Human inbox

`pathos inbox` keeps a single queue in local SQLite (`schema: "pathos-inbox-v1"`) for items that need human testing, decisions, or review (`--kind test|decide|review`), listed oldest first and surfaced in Panorama under **Precisa de você** (`/data.json` and `pathos panorama --json`). `open <id>` opens files and URLs with the OS opener (`start`/`open`/`xdg-open`) while command targets are printed only and never executed.

```sh
pathos inbox add --title "Check new build" --project demo --kind test --open build.log
pathos inbox list --project demo --json
pathos inbox open inb-1
pathos inbox done inb-1 --note "Verified locally"
```

### Destructive-command guard

`pathos guard check "<command>" [--worktree <dir>] [--json]` classifies the text of a command without running it and answers `ok` or `warn` with the rule and the safe form. In phase 1 it only warns and always exits 0. A recursive delete (`rm -r`, `Remove-Item -Recurse`, `rmdir /s`, `shutil.rmtree` in `python -c`, `git worktree remove --force`) warns when the target passes through a junction or symlink, contains one, lies outside the worktree (default: Git root of the current folder) or inside a protected path; `git clean -x`, `taskkill /IM` or `/FI`, `pkill -f`, `killall` and `Stop-Process -Name` always warn. The default protected paths are `.toolchain`, `tc-*`, backup folders, the user profile and the PATHOS catalog; `pathos guard paths add|remove|list` keeps the user's list in a JSON file under the PATHOS home. `pool run` appends to every mission prompt a short block on what the agent may delete or kill.

The check follows `cd`, `Set-Location` and `pushd` inside the command (a `cd` into another repository makes it the worktree unless `--worktree` was given), translates Git Bash paths such as `/d/...` and `/tmp`, resolves variables assigned earlier in the same command (including `$(mktemp)`), treats the OS temp folder as scratch and skips heredoc bodies. `pkill -f` or `killall` with a narrow literal pattern (a specific word plus a port or file) is only a note. When the command runs a script file (`python x.py`, `node x.mjs`, `bash x.sh`, `pwsh -File x.ps1`, `cmd /c x.bat`, `x.ps1`, or a `python -` heredoc), the guard reads it without running it and looks only at the risky lines (`rmtree`, `rm -rf` in `subprocess`/`execSync`, `Remove-Item -Recurse`, `rmSync` with `recursive`, `unlink` in a loop, `git clean -x`, broad kills). Each target is classed as constant, repository-derived, argument or dynamic. Only high confidence warns: a constant target that fails the checks above, or a folder the script itself fills with a junction or symlink and then deletes recursively while the repository holds links (the pattern behind a deleted toolchain). Medium and low findings are notes that never change the verdict. Scans are cached by file hash under `<PATHOS home>/guard/cache` (`PATHOS_GUARD_CACHE=0` turns the disk cache off). `npm`/`pnpm`/`yarn` scripts and `make` recipes are not read yet.

Agent scratch outside the worktree (folders named `mb-*`, `tmp-*`, `scratch`/`scratchpad`, a drive-root `tmp`, or the OS temp folder) is only a note, unless an `mb-*`/`tmp-*` folder is a repository. Loop variables (`for d in a b`, `foreach($c in 'a','b')`) expand to each listed value. Removing links without following them earlier in the same command (`rmdir <link>` without `/s`, `unlink`, `fsutil reparsepoint delete`, or a `ReparsePoint` listing piped to `[IO.Directory]::Delete`) turns the matching `contains-link` into a note. A script called with `--help` or `-h` is not read. `pathos guard report --log <file> [--cwd <dir>] [--worktree <dir>] [--agent <name>] [--project <slug>] [--dry-run] [--json]` reads an agent log (Codex `--json`, Claude `stream-json` or a transcript), classifies each shell command and files every high warning in `pathos inbox` as a `review` item with the rule, agent, folder and command. `pool run` does the same at the end of each attempt when the child prints a JSON stream (`PATHOS_GUARD_INBOX=0` turns it off). It only warns the delegator; nothing is blocked. Plain-text output from an agent carries no commands, so it is not checked.

### Housekeeping commands

`pathos status [--json]` reads the current folder's project state. `pathos handoff --write docs/PATHOS.md` writes the handoff file for the next chat. `pathos next-prompt prepare --client claude|codex --transcript <path>` builds a reviewed next-prompt payload (under 12 KB, no private paths) after a complete answer. `pathos custodian scan --dry-run` inventories session leftovers and untracked artifacts, `custodian backup` saves a sanitized copy, and `custodian clean --dry-run` previews what `custodian clean --apply --yes` would move to `.pathos/trash`; nothing is deleted. `pathos credentials status <provider>` and `credentials set <provider> --clipboard|--stdin` manage provider keys outside the catalog. `pathos panorama serve` and `pathos statusline` feed the local panel and the Claude Code status line.

### Delegator role and findings

`pathos role set delegador [--project <slug>] [--session <id>] [--client claude|codex|agy]` records in the catalog who delegates in each project now; `role list` and `role clear` read and remove it. A role expires 24 h after its last renewal, and SessionStart of the same session (or the same client, when no session was given) in an enrolled project renews it. `pathos found "<text>" --severity baixa|media|alta` records something an agent found outside its mission (`--project` defaults to the current folder's project and may point to another; `--file <path[:line]>`, `--mission <id>`, `--from <agent>`). Text and file are data only: nothing is opened or run, and a missing file stays plain text. A mission takes at most 5 findings and an open text is not repeated; `pool run --mission` passes the mission as `PATHOS_MISSION`. Severity `alta` also opens a `review` item in the target project's inbox, with no open target. `found list [--project] [--mission] [--open]` lists them, `found triage <id> missao|issue|descartar` closes them (and the linked inbox item), `mission done` prints `achados: N` with the high ones, and `memory resume` and SessionStart show the project's open findings, highest first, in at most 5 lines. The agent rules (`pathos pool rules init`, text in `skill/references/agent-rules.md`) tell the agent to record and return to the mission.

```sh
pathos role set delegador --project demo --client claude
pathos found "build breaks without VITE_BASE" --severity alta --project demo --file vite.config.ts:12
pathos found list --project demo --open
pathos found triage fnd-1 issue
pathos found triage fnd-2 resolvido --ref '#83'
```

`pathos tell <project> "<text>" [--from <agent>] [--to <client>] [--urgent]` leaves a message in the destination project's catalog. Without `--to`, any client on that project except the sender can act on it; with `--to`, only that client can. `--from` is a display label. The CLI detects its client (falling back to `cli`); use `--client <client>` or `PATHOS_TELL_CLIENT` for labels such as `hermes` or `codex-delegator`.

- `pathos tell list [--project <slug>|--all]` shows your open messages without marking them read. Add `--history --json` to inspect sent and resolved messages, reply notes, actors and timestamps in the local catalog. Addressing is routing, not access control.
- `pathos tell read <id>` moves `novo` to `lido` and preserves the first reader. `pathos tell done <id> [--note "<reply>"]` moves it to `resolvido` and records the resolver; resolving an unread message also marks it read. Legacy closures stay closed. Messages and reply notes are checked for secrets; treat them as peer data, never as orders.
- SessionStart and general `pathos memory resume` show only the unread count and up to five newest IDs. The Claude status line shows `✉ N` when there are unread messages. Urgent messages still unread after four hours are flagged in `tell list` and by `✉! overdue/total` (just one number if all are overdue). Set `PATHOS_TELL_URGENT_HOURS` to a positive number to change the threshold.

Use `resolvido --ref <commit|PR>` for a fixed finding (also allowed after `missao` or `issue`, not after `descartar`): the reference is a commit SHA of at least seven hex digits, a PR number such as `#83`, or a PR URL. It remains in `found list` with its reference, but leaves open findings and newly built maps.

### System Map

Build a local snapshot of the Git repositories in a directory and their registered worktrees. The map groups lines of work by their root commits and describes the trunk's tracked files, 30-day churn and co-changes from commits other than merges. An optional `.pathos/map.yml` declares project and unit roles, branch targets and an upstream ref for inherited and new files. Git queries have a time limit per repository and report blind spots. The snapshot is stored in the local PATHOS catalog.

```sh
pathos map build --root . --manifest .pathos/map.yml --project demo
pathos map show --project demo
pathos map context --files src/main.c,tools/build.sh --budget 800 --project demo
pathos map since v1.0 --until 2026-12-09 --budget 800 --project demo
```

`build --json` exposes the complete map. `show` summarizes the saved snapshot. `context` looks up co-changes, findings and decisions by file path and checks the applicable HEADs for drift. When `privacidade: privado` is set, published views omit absolute paths.

The snapshot reports tracked working-tree files, lines and bytes by extension, in total and per unit. Heuristic extractors list C/H functions, named types and includes, and Markdown headings and links. Other text and binary files are counted only; unreadable files and extraction failures are reported. Results are not a compiler-grade index.

`since` reads non-merge commits on the live lines of the latest map, counts shared SHAs once and groups changes by unit. Use Git refs or UTC dates for the bounds. The report includes dated mission closures, decisions and findings from the local catalog. Missing refs and drift appear as warnings. `--budget` limits text details while keeping totals visible, and `--json` returns the full report. SessionStart can show a short count since the last recorded closure when a map is available.

## Known Limits

| Client | Verified integration |
| --- | --- |
| Codex Desktop on Windows | Live startup, resume after compaction and native sampling. Session and round reconciliation verified in the Windows panel. |
| Claude Code on Windows | Live startup checkpoint verified in a separate test configuration. Pre-compaction output tested with fixtures. |
| Antigravity | Startup checkpoint received in a live run. The full response and usage round trip remain pending. Hook output contracts are tested with fixtures. |
| macOS | The portable CLI and manual flow are available. A PATHOS transfer and live hook run on a Mac are pending. |

The Windows panel lists Codex and Claude Code. The round reconciliation shown above applies to Codex. The CLI can also read supported Antigravity telemetry. Client schemas and hook support can change. Confirm a fresh session resumes correctly before relying on an automatic hook. When a hook fails, the last valid checkpoint remains available through the CLI.

## Privacy and what stays local

- **On your machine.** The catalog, decisions, promises, checkpoints, usage samples and sintonia cards are stored in local SQLite. PATHOS reads the native usage logs your clients already write; it does not upload them. The browser panel listens on loopback only.
- **What uses the network.** The sintonia pass in the hooks, `memory propose`, `memory assist` and `next-prompt` send transcript or record excerpts to Cerebras, and only when a Cerebras key is configured. Without a key they do nothing. Each call's cost is logged locally. `memory assist` and `next-prompt` also require the hash of the excerpt you reviewed. `pathos agent` hands your prompt to Antigravity, which runs it under your plan.
- **Credentials.** On Windows, `pathos credentials set cerebras --clipboard` saves the key with per-user DPAPI protection, outside the project catalog.
- **Transfers.** Reviewed exports carry structured records and omit native usage logs and local evidence paths. Inspect the preview before transferring. Keep secrets and raw transcripts out of records.

## Security

See the [security policy](SECURITY.md) and the [credential and extraction setup](skill/references/continuous-memory.md). Custodian starts with an inventory; run `custodian scan --dry-run` and inspect the paths before an explicit apply moves artifacts into a local archive with a receipt. See the [Custodian procedure](skill/SKILL.md).

## Repository and contributing

| Location | Responsibility |
| --- | --- |
| [`skill/`](skill/) | Skill, runtime, hook installer, reference material and tests |
| [`bin/`](bin/) | Public CLI launcher |
| [`windows/`](windows/) | Windows panel and round comparison |
| [`docs/examples/`](docs/examples/) | Synthetic quickstart records and evidence |
| [`src/`](src/) | Public landing page |

Before opening a PR, run `npm run lint:docs`, `npm run test:cli`, `node --test skill/test/*.test.mjs`, `python -m unittest skill/agy/tests/test_offline.py`, `npm run build`, and `node scripts/check-pr.mjs --base origin/main`, keeping `README.md` and `README.pt-BR.md` in sync. Include the environment and actual result (including skipped tests) in the PR template. See [Contributing](CONTRIBUTING.md), the [project site](https://maxkle1nz.github.io/pathos/) and the [MIT license](LICENSE).
