[English](README.md) · [Português (Brasil)](README.pt-BR.md)

# PATHOS

![PATHOS · Agents change. Your project carries on.](docs/images/hero-en.svg)

**Run a team of AI agents without becoming the messenger between them.**

Claude is changing the code. Codex needs to know when it can review the change. Your last session ended with a decision about what counts as done. Who tells everyone?

PATHOS gives your agents a shared, local record of the work. You set the goal and the limits. A lead agent divides the work, checks the evidence and brings you the decisions that still need your judgment. You can open the same record and see what changed, who is waiting and how much work it took.

[Try it offline](#quickstart) · [Install](#install) · [See the numbers](#pilot) · [Operations guide](docs/guide.md) · [Agent manual](skill/PATHOS.md) · [MIT](LICENSE)

**Try it now, without an AI account.** With Node.js 24 and Git, open the extracted PATHOS folder and ask for two things at once.

```sh
node bin/pathos.mjs mission plan --light --line "Compute SHA256 of package.json" --line "Explain README.md"
```

Look for `"local":1` and `"pending":1`. Your computer calculated the file checksum. Only the README explanation needs an agent. The plan stops here without calling a model.

## Start with one Claude account

![One Claude profile, separate worker accounts, and the connections to other clients](docs/images/accounts-en.svg)

| Your setup | How you can run it |
| --- | --- |
| **One Claude Code subscription, signed in with OAuth** | One account is enough. Recover decisions, check files with N1ND and keep a Specialist on a project area. Guard can flag risky commands. With a supported file-backed profile, the status line can show plan quota before the first reply. |
| **Two Claude accounts** | Keep your own profile under manual control. Give a background agent a separate login, rules and working directory. Check its report from your chat. |
| **Three Claude accounts** | Keep one for yourself, one for routine jobs and one in reserve. The **pool** considers available quota and uses reserve accounts after regular subscriptions. |
| **Add Codex** | Either Codex or Claude Code can lead. For example, let Codex own the release, send a scoped job to Claude and have Codex check the patch. Both clients support isolated profiles in the pool. |
| **Add Antigravity** | The `agy` bridge lets the lead check quota, start an approved task and follow its conversation and report through `pathos agent`. |
| **Use Hermes** | Hermes is another agent client. Its separately configured hook can suggest where to resume. Hermes and Antigravity each have their own integration outside pool rotation. |

**What if a quota runs out?** For background jobs, the pool can try another eligible account of the same client and resume from the session file. With a tracked mission it can fall back to a handoff when the file is missing. For an interactive chat, open a new session with `pathos mission handoff`. Paid API use requires separate approval.

[Set up profiles](docs/install.md) · [Plan work and rotate accounts](docs/guide.md) · [Inspect the agy bridge](skill/agy/VENDORED.md)

## A mission inside PATHOS

**At 52% context usage, should an agent resume its session or compact it?** We asked that question twice while testing the code that makes this recommendation. The input was identical. The correct answer changed.

![From a project decision through local work, assignment, evidence and review](docs/images/mission-en.svg)

We used a test copy named `router.mjs` to change the code without touching the product. The thresholds below belong to the experiment. The diagram shows how the components fit together in the project.

1. **Set the acceptance rule.** Each worker had to return just one value from the PATHOS routing code. The first answer was `resume`. In this example the threshold for considering compaction was 61%.
2. **Let the computer do the count.** One of the four questions asked for the length of `router.mjs`. In the combined strategy, N1ND counted 42 lines locally. The model handled the routing questions.
3. **Change the source.** We lowered the threshold to 47%. We recorded a new checkpoint in Specialist and started a fresh session with the revised code. At the same 52%, the answer was now `compact`.
4. **Check the reviewer too.** All 20 final answers in that strategy matched the reference. The strict batch review cleared only 11. A local replay caught the formatting problem and showed where the reviewer itself was wrong.

For exact answers, PATHOS also offers a local check. When you have an independent reference, a coordinator can now register the question and expected answer by hash **before** the read. Specialist checks the result against that reference and the current evidence. In a separate run it rejected both a deliberately wrong reference and a tampered receipt. The rest of the mission still needs review.

## How the team works

| When you need to… | What the lead and workers can do |
| --- | --- |
| **Keep a decision across chats** | Save the goal with `pathos memory norte set`, then record decisions, commitments and a checkpoint for each stage. The next agent opens the evidence or follows the recovery step if it is missing. Conflicting revisions stay visible for review. |
| **Carry your preferences forward** | **Sintonia** stores how you like to work, both personally and per project. A project card might say “show me the patch before publishing.” With Cerebras configured, **Headlight** can extract commitments and suggest preference updates from conversation excerpts. Review what it captures. |
| **Find the scope of a change** | **System Map** connects files, their roles, imports and dependents. Check dynamic paths separately. In projects that keep **OVERLOOK** updates, `pathos map overlook` compares the latest round with the delivery number. Read both to check their substance. |
| **Coordinate without relaying messages** | **Specialist** gives each area an owner, evidence, dependencies and a next action. Workers can message each other and reserve files by agreement. Project leads use `pathos tell` across projects, `pathos inbox` for reviews and `pathos found` to flag issues outside the assignment. Messages wait for the recipient to check in. |
| **Set a budget** | The lead sets limits on calls and tokens, reserves capacity and compares reservations with measured use. `pathos mission plan` helps choose an account. The lead decides whether to dispatch. |
| **Accept a build** | Finishing a job leaves it unverified. `pathos mission verify` connects the archived run and final commit to a passing test and a local evidence file. You retain release authority. |
| **Protect the workspace** | **Guard** warns about risky commands such as deleting through a directory link. It cannot block execution. **Custodian** inventories leftovers with `pathos custodian scan --dry-run`. Review the paths before authorizing a move to local trash. |

## Give the model only the work that needs it

![N1ND resolves exact reads locally. L1GHT shows which requests remain.](docs/images/reuse-en.svg)

Ask for the checksum of `package.json` and an explanation of the README. **N1ND** can compute the checksum locally and attach a receipt. **L1GHT** puts the remaining question in a short plan. Check the receipts and send the explanation to an agent if you choose.

This works for writing, too. Assemble approved passages by reference, ask an agent for the missing paragraph and review the result against the sources. When the source changes, revalidate the plan before using it again.

**Try it with code.** In the [assembly example](docs/n1nd/GUIDE.md), the instruction fits on one line even as the reusable passage grows.

~~~text
src.py   →   lines 1 through 2   →   novo.py
~~~

N1ND created the file from the reference. We compared the bytes and SHA-256 of both files, then ran the copied function and confirmed that `soma(2, 3)` returned `5`. Those checks answer different questions. Did the code arrive intact? Does it work in its new home?

[Try a mixed plan](#reuse-work-with-n1nd) · [Explore N1ND](docs/n1nd/README.en.md)

## One version change, three guides in sync

![One approved source updates selected passages in both languages](docs/images/janitor-en.svg)

Once you have hundreds of documents, which ones still teach an old command or point to the wrong release? **JANITOR** lets you name the source once and choose exactly which passages should follow it. In this repository, [one manifest](.pathos/janitor.json) connects the package version to both READMEs and the agent manual. The same three files share a [single set of commands](docs/janitor-usage.md).

**We tested this rule in an isolated copy with a manifest limited to those three files.** The full manifest also updates the version in `docs/janitor.md` and the commands in `skill/SKILL.md`. Changing `package.json` from `0.2.0` to `0.2.1` updated exactly three version blocks. Everything else stayed intact. A second check found zero pending changes. We used `0.2.1` only as a test value.

Start with an inventory. Preview the changes, then enable only the rules you reviewed. In an authorized project, hooks and successful deliveries can refresh the selected content. JANITOR keeps backups and flags conflicts. A document outside the rules still needs an editor.

[See the live blocks below](#keep-documentation-current-with-janitor) · [Rules and recovery](docs/janitor.md)

## Pilot

![Token use for the three strategies including batch review](docs/images/pilot-en.svg)

We ran five sets of four questions per strategy on the PATHOS router with Claude Sonnet 5.5. All three reached **20 correct final answers out of 20**. Each set had its own review call.

| Strategy | Execution calls | Tokens incl. review | API equivalent (USD) | Summed time | Cleared by strict review |
| --- | ---: | ---: | ---: | ---: | ---: |
| A · New session per question | 20 | 148,653 | $0.474502 | 207.14 s | 15/20 |
| B · Resume with full source | 21 | 228,897 | $0.351212 | 192.69 s | 17/20 |
| C · Specialist, references and local counts | 15 | 119,572 | $0.177480 | 250.17 s | 11/20 |

Local counts saved five model calls in C. Compared with B, C had a **49.47% lower API-equivalent cost** and took **29.83% longer** in summed time. B needed one correction. Across the three strategies, line breaks explained 12 of the 17 false rejections. The reviewer made five more mistakes.

This was a controlled experiment on one task with shared cache. The totals include batch review and exclude outside supervision. They measure estimated API value under a subscription. Actual bills, quota savings and performance on your project remain open questions. [Read the method and limitations](docs/benchmarks.md).

## What PATHOS Captures

Open **Panorama** to see what still needs you. In the Lighthouse demo, a recovery test passed, yet the team still owes you a check from the desktop shortcut. The [offline walkthrough](#quickstart) lets you recover that exact handoff.

<p align="center"><img src="docs/images/panorama.png" width="360" alt="PATHOS Panorama · Lighthouse · demo"></p>

*Panorama · Lighthouse demo with synthetic data*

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

## Quickstart

Try this handoff yourself. An agent interrupted a save and recovered the last checkpoint. Start a new session and find out what you still need to check before shipping.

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

Summary of the output and the pending [desktop shortcut restart check](docs/examples/lighthouse-events.json).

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

## Known Limits

- Use accounts in accordance with provider terms. On Windows, the pool declines `pathos pool run codex` by default. The `--allow-windows-uac` option can open a permission dialog. This background execution restriction does not prevent CLI installation.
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
