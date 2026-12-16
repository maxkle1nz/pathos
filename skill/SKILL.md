---
name: pathos
description: >-
  Use when a long human/agent session needs to preserve and transfer its working
  relationship, project state, access paths, operating doctrine, proof standard,
  known problems, intellectual cadence, and next-agent prompt into another chat,
  subagent, model, repo, or project — or to keep several Claude Code chats,
  background agents, or worktrees coexisting on the same project without drift.
  Trigger when the user asks to transfer consciousness, pathos, vibe, continuity,
  handoff, session memory, agent doctrine, working style, hand off to another
  chat/agent, coordinate parallel sessions, or prevent drift between sessions.
---

Read PATHOS.md for command contracts and N1ND.md before reusable work. Check installed commands with `pathos --help` and `pathos n1nd --help`. Refresh both manuals and global agent guidance together on every update.

# PATHOS

For documentation maintained by JANITOR, inspect `.pathos/janitor.json` and use
`pathos janitor check` at the project root. Enable only a reviewed manifest with
permission to update its targets. In enabled projects, stop hooks or
`pathos janitor watch` refresh marked blocks and selected Markdown lines.
Check each unique literal prefix. `inline-version` manages the version,
`inline-count` updates a file count by extension and `sentence` manages the
rest of the line. Verify generator coverage separately from file counts.
Keep handwritten text outside managed spans and report conflicts.
See PATHOS.md for recovery and CLI triggers.

Use `semantic` only to choose among reviewed sentences. If the current one
leaves the list, JANITOR can reuse a cached choice or ask the local model.
Client hooks use the cache. `pathos janitor check` skips inference and returns 1 for
a pending choice. Inspect `semantic` in `pathos janitor status`. Only use
`pathos janitor enable --allow-cerebras` with explicit approval for paid
processing of the filtered question and options after local abstention.
The current sentence stays local. Cerebras usage is shared, with up
to two small requests per fixed UTC hour per project and 48 per UTC day.

For `diffReview`, review the public identifier, topic and matching sentences
before authorizing paid reviews with `pathos janitor enable --allow-diffs --project SLUG`.
This separate permission records a local Git baseline. After a descendant
commit changes an integer constant, only explicit `apply`, explicit `auto`
or successful `MissionDone` can trigger review. The model selects a sentence
and local code changes only the number. Preview with `pathos janitor check`
and inspect `diffReview` in `pathos janitor status`.

Use `documents` to review English or Portuguese prose without prefixes.
Check up to eight Markdown or plain-text targets against up to four
independent sources each. Document pairs stay local. Rules and the local
model can copy an exact source sentence for a confirmed correction.
Inspect `documents` in `pathos janitor check` and `pathos janitor status`.
Review unmatched text and conflicts yourself. Preserve manual changes and
review the new baseline before authorizing it again.

Check `hooks` in `pathos janitor status` for the last successful check per
client and event. A receipt alone cannot prove the application sent the event.
When the pool or `pathos mission done` records a non-forced `DONE`, JANITOR
can use inference in the mission's enabled workspace. Look for the `pathos`
/ `MissionDone` receipt. Client Stop hooks use only rules and cached choices.

In a registered Git worktree, check `inheritedFrom` in `pathos janitor status`.
A byte-identical manifest can inherit approval from an explicitly enabled
root or sibling in the same repository. JANITOR rechecks that grant before
writing. Copies and unrelated directories need separate approval. Run
`pathos janitor disable` locally to block inheritance or at the source to
revoke its grant. Worktrees keep separate state and backups and share the
project's paid quota.

For a reviewed YAML map, preview `systemMap` with `pathos janitor check`
before enabling it. Explicit `enable`, `apply`, `auto` and successful,
non-forced `MissionDone` events refresh the map locally without AI. Prompt
hooks and `watch` skip it. Inspect `systemMap` in `pathos janitor status`.
Keep handwritten unit descriptions outside the generated YAML block.

Before editing PATHOS, check direct impact in the saved map with
`pathos map context --project pathos --files skill/bin/n1nd-read-args.mjs`.
Run `pathos map impact --project pathos --files skill/bin/n1nd-read-args.mjs`
for imports, direct and indirect consumers, and related tests. This estimate
follows literal relative ESM imports and `new URL` references in tracked local `.js` and `.mjs` files
without running them. Check subprocess calls, computed paths and tests separately.
If HEAD differs or local files changed, rebuild from the checkout root with
`pathos map build --manifest docs/system-map.yml --project pathos`.

Use `pathos janitor index` to refresh a private document index outside the
project. Review registered roots before `pathos janitor catalog enable`.
`pathos janitor catalog watch` refreshes authorized indexes every 60 seconds.
Indexing grants no permission to edit the documents.

<!-- janitor:usage -->
```sh
pathos janitor status --json
pathos janitor check --json
pathos n1nd advise "Status do JANITOR"
```
<!-- /janitor:usage -->

PATHOS is a total handoff protocol for preserving the observable continuity of a
human/agent collaboration. It does not claim to transfer literal consciousness or
hidden memory. It turns the session's working relationship, judgment patterns,
access map, proof rules, and next moves into artifacts another agent can use.

## Core Rule

Transfer pathos as operational truth: what was proven, how trust was built, how
the user thinks, how the agent should decide, what paths and tools matter, what
is still unknown, and what the next agent must do first.

Never transfer secrets. Record secret names, environment variable names, vault
locations, connector names, or setup paths only. Do not write token values,
passwords, private keys, cookies, or credentials.

## Multiple Chats, Subagents, and Worktrees

In Claude Code a project is rarely one chat. Several sessions, background agents
(the Agent tool), and git worktrees can touch the same repo at once. PATHOS is
the shared truth surface that keeps them coherent:

- Read the project's `PATHOS.md` or `docs/PATHOS.md` for durable agreements.
  For the current state, use the enrolled project's checkpoint and inspect its
  evidence. If the file disagrees with the checkpoint, flag the discrepancy
  and verify the work before relying on either source.
- When spawning a subagent, hand it the relevant slice of the handoff (north
  star, access map, proof standard, do-not-do) in its prompt instead of letting
  it rediscover the project cold.
- Pass the enrolled project, exact mission scope, assigned stage ID, starting
  revision, expected proof, and whether the worker may write. Each writer owns
  its stage and uses the revision it read as a parent. The lead opens submitted
  proof, reconciles conflicts with the stage owner, and verifies integration.
  For a missing proof, follow the recovery action. Treat approvals in the
  catalog as historical and check current authority before external effects.
- When a chat gets heavy or you start a fresh window, refresh the handoff first
  so the next session inherits proven state, not a blank slate.
- For automatic rotation after `/clear`, run `pathos memory rotate watch` and
  repeat the printed `pathos-bind-` token in your reply, so only this window
  claims the stage. The successor receives the lean resume through the
  `derived-from` link, from any folder. Codex and Antigravity resume only with
  `rotate resume --pick <seq>`, and stale requests can be dropped with
  `rotate dismiss --pick <seq>`. See `references/continuous-memory.md`.
- This is complementary to Claude's auto-memory: auto-memory is cross-project and
  about the user; the PATHOS handoff is project-local and about *this* work's
  state, doctrine, and next moves.

## Repeated agent work

For reads with an independent reference answer, the delegator can pin the hashes before execution with pathos specialist expect and revalidate with pathos specialist verify-read. Only the read is checked. Mission approval remains separate.

Specialist is included by default. Run pathos specialist status at the enrolled root. With --hooks, Codex and Claude session start can suggest a preview for one applicable active area with valid evidence. Check the mission before resuming. Suggestions never send data, call models or authorize edits.

Create an authorized new area with pathos specialist assign AREA --mission ID --proof FILE. Use nonblank UTF-8 evidence up to 8192 bytes. This only registers local continuity. At an enrolled root, use pathos specialist status and pathos specialist plan AREA --mission ID --dry-run to inspect continuity. See PATHOS.md for versioned checkpoints. A preview never authorizes dispatch or writing. Inspect pathos specialist dashboard --mission ID --json. Prefer --prefer-local on a reserved worker for exact proof reads. Without --share-proof no model is called. Protect team credentials from transcripts.

**Last JANITOR review.** At the enabled root, use `pathos n1nd advise "Janitor status"` or include the request in L1GHT. The receipt summarizes the last recorded run without rereading documents. Use `pathos janitor check` for a fresh check. Within a review, N1ND reuses local decisions on identical sentence pairs across eligible documents. `stats.janitorUsage` counts answers by client and channel. L1GHT counts each delivered reference once and excludes plan verification. Work totals exclude lab and proof catalogs. A lookup alone does not demonstrate savings.

Use `advise --brief --batch` for paired reads and declared npm test runners. Tests never run. `stats.batchEvidence` counts direct items and repeats across batches in the same folder using local HMACs. It stores no request text and does not attribute a later read to an individual item.

In `stats --all`, `directReasons` groups diagnostic labels by client and channel, separating batches. New topic labels apply only to future requests and do not establish missed work.

**Read-only missions.** Use `--leitura --report new.json -- -p --model MODEL "Count lines in README.md"` with Claude or `exec -m MODEL` with Codex. N1ND can answer exact reads locally. Verify the receipt. Explicit missions stay open until `mission done`. In `n1nd stats --all`, `netAccounting` separates paired costs including coordination from unmatched pool calls. `null` means insufficient evidence.

**Pool batches.** With `--leitura` pass one prompt of 2–12 independent lines starting with `- `. Use `exec -m MODEL -s read-only` for Codex or `-p PROMPT --model MODEL --permission-mode plan` for Claude. Local requests also work without a report. To split a mixed list, specify a new report or an open mission. All-local requests return one L1GHT answer per reference. If only simple independent questions remain, such as `Explain guide.md`, only those go to the model. Read the ordered report. The pool checks local sources, format and IDs. Review model answers for accuracy. Other requests stay intact. `netAccounting.pool.routing` separates local, mixed and unclassified runs. `coordinators` distinguishes the current session from others and `byOrigin` flags unmarked history. An attempt can be a retry. Another session alone does not prove spontaneous adoption. When a stop event is missing, `pathos n1nd net --all --intervals` matches pending runs to consecutive native samples without changing history. `streamTokens` measures executors. `observedTokens` covers coordinator activity in that interval and may include unrelated work. Never add these intervals to savings. `netAccounting.pool.delegationWindows` shows observed usage between two distinct manual `usage sample --session` marks in the same project. Never add it to net savings.

**Prose missions.** With `--leitura`, try “Count lines in a.txt; compute SHA256 of b.txt; explain README.md”. N1ND resolves both local reads, sends only the README question to the model and checks sources before combining answers. Without an explicit report or mission, read the combined result on stdout. Use 2–12 recognized independent reads separated by punctuation, simple conjunctions or numbering. Keep dependent requests, writes and unknown instructions intact. The prompt hook prepares local reads before the reply. `advise --brief` lists outstanding requests in `remaining`. Neither dispatches a model on its own.

**Integration reviews.** In a read-only mission such as “Count the lines in api.js; assess integration risks between api.js and app.js”, the pool counts lines locally and sends only the assessment to the model. Identical pending questions in the same mixed batch are sent once. The `reusedFrom` field points to the original item. Review the model’s analysis. Dependent or unsupported requests stay intact.

**Reads before edits.** In the pool with Codex `-s workspace-write` or Claude `--permission-mode acceptEdits`, try “Count the lines in api.js; compute SHA256 of app.js; create data.txt with the results”. N1ND appends up to six verified line counts, byte counts or hashes to the original request before editing. Separate steps with semicolons or newlines. The `write-preflight` route records preparation. It cannot prove the agent used the values. Recheck changed inputs. The agent still handles edits and tests.

**File briefs and reports.** Use “Read and follow .agent/brief.md” on a pool write mission. A local UTF-8 .md or .txt file up to 64 KiB containing a task list and an optional “# Briefing” heading enables the same checks (`brief-preflight`). The agent still reads the original instructions. For a watched new .md or .txt report, the pool can save the three-line final response (Entrega, Evidência, Pendências) directly. Check the evidence. Missing fields retain the recovery attempt.

**Combining deliveries.** Briefs also accept simple prose such as “Count the lines in api.js. Compute SHA256 of app.js, create data.txt with the results.” Reports can use bullets or bold labels. In `--leitura`, request `Combine deliveries: a.md, b.md`. The pool combines 2 to 12 distinct three-line reports (.md or .txt up to 32 KiB each) locally with source names and SHA256 hashes. The `consolidated` route preserves disagreements and pending items for review. Incomplete reports stop local consolidation. Check the evidence before accepting. This instruction can also be the sole task in a read-only brief.

**Mission reports.** In the same directory and catalog, use new reports `--report sprint.1of2.md` and `--report sprint.2of2.md` for two watched write missions. In `--leitura`, ask “Combine mission sprint”. Give each batch of 2 to 12 a unique name. The pool verifies receipts and hashes and rejects ambiguous, incomplete or changed groups. With metrics off, list the files explicitly. In `netAccounting.pool.teamTurns`, a turn between two compatible Stop events includes the coordinator and measured runs, including failed attempts. Other turn activity may be included. Do not add this to other windows or pool totals.

**Incremental syntax.** With pathos n1nd recipe syntax, N1ND reuses Python syntax checks per file when the root, origin, checker, compiler identity, content and detected dependencies match. See filesReused and filesCompiled in the receipt and syntaxFiles in stats. Use --fresh to compile everything again. Syntax checks do not run tests or validate behavior.

**Agent handoff.** In the mapped root run pathos map overlook --project SLUG --json. Compare the latest ## bancada N, rodada N or round N heading in docs/DELTA-OVERLOOK.md or build/qa-dev1/DELTA-OVERLOOK-SLUG-v1.md with the latest sibling ENTREGA-VN.md. Exit 1 means review is needed. With an authorized map, janitor status and check show overlook. Matching numbers do not verify content, playtesting or consolidation. The main manual stays separate.

**Standalone syntax.** When recipe syntax --batch reports no-python-recipe or inventory-incomplete, use pathos n1nd recipe syntax --files script.py for 1 to 32 local files. Compilation does not run tests or verify dependencies. See netAccounting.pool.measurement in n1nd stats --all. Without valid pairs savings remain unknown. Never add manual windows. In n1nd stats --all, netAccounting.pool.externalIntervals separates coordinator activity observed between native readings in another project, with one work destination per window. See n1nd net --all --intervals by destination. Other tasks may be included. Never add these observations to costs or savings. Backup restoration requires review. In the mission workspace use pathos n1nd net --mission ID for newly linked runs. Check executor tokens by attempt and retry reason. Missing counters remain unknown. Only a single automatic attempt with a confirmed session and complete native counters can replace an incomplete stream. In stats --all, netAccounting.pool.attemptReasons separates initial attempts, local calls, report retries, silence and account changes. Do not add these figures to pool totals. Exclusive coordination costs and savings remain unknown. For watched subscription pool jobs with explicit write access, use --report result.json for a new workspace report. With supported arguments, the pool gives the writer the destination on the first call (report-at-start). Missing files still trigger a retry. This JSON must be a nonempty object or array of at most 1 MiB. Verify the mission schema and content. Invalid JSON stays in place for review. When all four model counters confirm a cumulative Claude session, the mission counts the cost increment on resume. The Claude pool preserves --effort medium and --effort=medium when adding the guard or resuming a session. With an explicit Claude --resume UUID, the pool can recover omitted compaction tokens from the last local cost-state, a matching boundary and consistent cumulative counters and costs. Incomplete evidence leaves the difference unknown. Resume sessions serially. For deterministic artifacts use watched, metered subscription writes with Leia e execute brief.md and --report result.json. End the brief with `Aceite local: soma dados.json n -> resumo.txt` for `{"n":[1,2]}`. Write 3 alone and `{"valor":3,"arquivo":"resumo.txt","pendencias":"nenhuma"}` in result.json. Also supports min, max, amplitude, contagem on one nonempty safe integer array and bytes or sha256 without a field on UTF-8 text. Use new outputs, simple root filenames and files up to 64 KiB. In n1nd net --mission ID skip a second model only for the exact artifact with artifactAcceptance.status accepted at delivery. Review missing or conflicting evidence, later edits and other criteria separately. This preserves owner approval. netAccounting.pool.artifactAcceptance counts work receipts. Before delegation, acceptance-plan identifies a check from the last line of the brief. Use trusted pre-existing JSON evidence only. The check verifies files and summaries at delivery. It cannot authenticate a runner, compile code or run tests. Use one of `Confira a build em dados.json e grave os bytes em resumo.txt.`, `Confira o manifesto em dados.json e grave a quantidade de arquivos em resumo.txt.`, `Confira os testes em dados.json e grave o total aprovado em resumo.txt.` or `Confira a regressão em dados.json e grave a diferença em resumo.txt.`. Manifest maps 1–12 filenames to lowercase SHA256 values, each file 1 byte to 4 MiB. Other flat receipts require revision (7–64 lowercase hex digits) and env. Build adds exitCode 0, file and sha256. Tests add exitCode 0, expected equal to passed above zero and failed, skipped, cancelled, todo all zero. Regression adds baselineRevision, matching baselineEnv, metric, unit, direction (lower/higher), before, after and tolerance as absolute units. Report after minus before. Use nonnegative integer inputs. Review unsupported or changed evidence. In PowerShell via pathos.cmd, escape inner quotes and check read.matches. Ex. pathos n1nd advise 'Localize \"total\" em calc.py'.

**Reviews.** In a --leitura pool run, ask “Check report formats: a.json, b.json” to get SHA256 and validJson for 1 to 12 local files up to 64 KiB each without a model. Syntax does not validate the verdict. For model review, use “Read and follow brief.md” with --report name-review.json. If the review brief names verifiable relative code paths, the pool can supply the base folder without changing permissions. The extension does not convert prose to JSON. netAccounting.pool.reviewHints counts path hints without claiming savings. For eligible metered reviews, N1ND compares up to 12 explicit local sources up to 1 MiB each, including src/{a.py,b.py}. It records hashes after report delivery when sources and brief match at both checks. Prioritize changed files and check the full scope. Identical bytes do not validate a verdict. See netAccounting.pool.reviewDelta for deliveries and new, unchanged and changed references.

**Teams.** For watched pool writes with metrics, an identified coordinator and no explicit mission or report, use Read and follow .agent/sprint.1of2.md and Read and follow .agent/sprint.2of2.md or start each request with Team: sprint 1/2 or Team: sprint 2/2 and put the task on the next line. Use the same coordinator, folder and catalog and a fresh name per batch of 2 to 12. The pool creates sprint-team.1of2.md, sprint-team.2of2.md and sprint-team.summary.md. After checking partial edits, retry slot one with the original request and --report sprint-team.auto2.retry1.md. Concurrent writes without a team identifier only get a hint. See netAccounting.pool.teamDiscovery for hints and detected reservations.

**Automatic completion.** Give two pool writers the same `--report sprint.auto2.md` in the same directory and catalog with the watcher and metrics enabled. The pool assigns numbers in reservation order. The last valid delivery creates `sprint.summary.md` with both reports and hashes without another model call. Choose a fresh name per batch of 2 to 12. Reservations survive agent failures. Check partial edits first. For a confirmed failure in slot 1, repeat only its original prompt with --report sprint.auto2.retry1.md. The report must be absent and prior receipts intact. Older batches without request hashes require manual review. See `netAccounting.pool.autoBatches` for reservations and published summaries.

In `advise --brief` or the pool, use `Find "total" in a.py and b.js` for 1-based line numbers per file. The search is literal and case-sensitive. An empty list means no match in a file that was read. For 2–12 relative paths, also try `Compute SHA256 of a.py and b.js` or `Count lines in a.py and b.js`. In `stats --all`, `localByOperation` counts catalog receipts without estimating savings.

In `advise --brief --batch`, consecutive reads sharing explicit files also reuse data. “Count bytes in a.js and b.py” measures each UTF-8 file including the BOM and line endings. “Count lines and bytes in a.js” uses one read. Each query retains its own index and receipt or error. A different kind of request ends the group. Persistent readers and indexes isolate work, lab and proof. sharedReads includes only work since that separation. legacySharedReadsExcluded marks older data preserved outside the total. Use `advise --brief --batch --light` for overlapping requests. Inside answer, sameAs points to the zero-based index of the first identical response in this batch. Reuse its contents with the current queryId. Consecutive checks like “Check tests” and “Check build” share one inventory without running scripts. If the exact script exists in the root package.json, commands lists npm test or npm run build. Review scripts, hooks and isolation before running. If the default script is missing, relatedScripts lists up to four related names. “What is the npm command for test:cli?” checks that exact name. A subset cannot establish a full suite pass. Read-only pool runs and L1GHT plans also answer exact root npm command questions. The npm-command/v1 receipt identifies the manifest. Recheck the plan after changes. Catalog reads in one L1GHT list can share up to 12 files and 4 MiB per pass. File identity is checked on reuse and at completion. If an input appears sensitive, review it locally. The pool stops the recognized list before calling a model.

Claude may keep `--autocompact 150000` and `--max-turns` from 1 to 1000. To restrict tools, put `--tools Read,Glob,Grep --permission-mode plan` before the request. This list requires Read and may include Glob and Grep. The pool counts the first incompatible option category in `routing.childArgs` without storing values. Older rows with no category remain `unclassified`. `routing.noMatch` groups individual requests without a local answer by topic. This metric stores no request text. Topics help prioritize investigation and cannot prove a call was avoidable. Use `netAccounting.pool.results.byOutcome` to compare failures by client and origin. withoutAttempt counts runs with zero recorded attempts. retries counts attempts beyond the first in each run. exit-ok indicates normal exit. Tokens are already included in totals.

**L1GHT for independent reads.** YAML supports line counts and SHA-256 only. Use `pathos mission plan --light --line "Count lines in package.json" --line "Explain README.md"` with 2–12 requests. Each distinct answer appears once. Resolve `@1` from its first matching `answer` in the same plan. In the same directory, repeat the command with `--verify-plan <id>` to check local evidence. Delegate only authorized `routing.remaining` items and reassemble by `item`. Discard results if verification fails. Use `pathos mission plan --json` for account options and detailed receipts. Keep dependent requests together. Planning does not dispatch an agent.

Before delegating, check for exact source spans (plan or stitch), repeated verifiable edits (agent route), or independent batches from trusted agents in the same project (dispatch). Skip batching for one-off judgment or a cheaper verified script. A cold catalog can still compose by reference. Validate each result at its destination. Never learn from an unchecked proposal.

Run `pathos n1nd advise "Copy lines from two files"` for a local recommendation. Prompt hooks and inline mission plans can suggest a route. After validation, feed measured outcomes to `pathos n1nd observe` to learn when a script or direct work costs less.

In stats and stats --all, requestEvidence counts standalone manual or brief direct requests in the same directory from this update onward. linked counts queries, repeats counts occurrences after the first and crossClientGroups counts groups spanning distinct known clients. The local catalog stores a key and HMAC fingerprints without request text. Hooks and batches are excluded. Repetition does not authorize reuse. For Python syntax, use --query only with an explicit followup.

In stats and stats --all, sequenceEvidence links standalone requestEvidence queries to the first full read or SHA-256 verified by the hook within 120 seconds. repeats requires the same request, operation, path and content. crossClientGroups counts groups across known clients. conflicts counts requests followed by different operations or sources. Sequence alone proves neither success nor savings.

For an exact request such as `Build helper.js from source.js:15-74 unchanged.`, the prompt hook can suggest a ready-to-preview plan before code generation. It skips existing destinations. Review the preview before applying. An explicit script request or unfavorable project history can suppress the suggestion.

For trusted, independent file requests, `pathos n1nd assemble --write work.jobs.json` creates new files from exact line ranges and verifies their bytes locally. `pathos pool run codex -- exec -m MODEL @assemble:work.jobs.json` authorizes the same writes and sends only unresolved requests for read-only proposals. A fully verified batch skips the model. Ordinary prompts still only suggest plans. Requests such as `Please copy function normalize into clean.py` can omit source paths and lines. N1ND finds unique top-level Python definitions by name in the workspace root (English or Portuguese, up to 32 Python files and 4 MiB total). It copies decorators and definitions, without resolving imports. Ambiguous names and unsupported wording go to review.

`pathos n1nd correct review.json` records explicit project feedback. Supply `request` with the original instruction and `target` with the approved symbol or `null` to abstain. Local approvals require matching descriptions and unchanged source.

`pathos n1nd group trusted.json` groups pending function requests across trusted project snapshots. Verified history gates local proposals. Set `contextBytes` to bound each batch and `complete: true` only for exhaustive inventories eligible for absence detection. An optional `adaptive` manifest learns GPT preview length and selects Jev or GPT from verified outcomes. See `docs/n1nd.md` for the input format and optional Jev adapter.

For opt-in cross-project reuse, point `PATHOS_N1ND_TRANSFER` at the same private absolute directory outside both workspaces and enable the local encoder. Add `"share":true` only to trusted Python approvals. A paraphrase can select a single matching local function after renaming or formatting. Review the result. See `docs/n1nd.md` for limits.

For behavior search, set `PATHOS_N1ND_ENCODER` to a trusted absolute local E5 directory and use `Copy the function that removes common leading whitespace into snippet.py`. The incremental index covers Python and simple JavaScript functions at the root. Selection is probabilistic. Review the match before integration. See `docs/n1nd.md`.

`pathos n1nd stats` shows automatic local CLI counts per project for routing, learning, writes and undo. Repeat calls share a receipt count. Metrics store counts and hashes only. Set `PATHOS_N1ND_METRICS=0` to stop collection. MCP calls are excluded. Proposals and receipts alone cannot establish savings.

Use the bundled N1ND engine for repeated operations. Keep a stable request and put changing values in separate fields, or use eligible request-only jobs with backticked ASCII identifiers and simple integers. Before delegating a structured batch, run `pathos agent route work.jobs.json`. Check local proposals, delegate just the pending jobs and verify those results. Use `pathos n1nd accept work.jobs.json verified.json` only for independently accepted answers. See PATHOS.md for the contract, automatic dispatch, revocation and project scope. Keep ordinary briefs and required reports on the normal path.

For trusted agents in the same project, `pathos n1nd dispatch manifest.json` interleaves independent prepared batches by agent and groups only pending jobs. Its `pathos-dispatch-v1` manifest lists `agents` with `agent` and `files` relative to the working directory; its queue-like result adds `agent` to batches and job mappings. Validate proposals and accept independently verified answers by original batch. It sends nothing and runs no daemon.

For 1 to 32 independent prepared batches use `pathos n1nd queue a.jobs.json b.jobs.json` and validate local proposals separately. Send grouped pending prompts manually, map answers back using `jobs` and accept independently verified answers per original batch. The guide describes the limited two-example JavaScript syntax learning and its safeguards.

## Continuous memory

For an enrolled project, read `pathos memory resume` at the start of a mission
when the client has not provided the checkpoint. Read `pathos memory norte`
and the relevant active decisions before planning or delegating work. When the user decides something, run `pathos memory decide`
in the same turn (`--user` for cross-project user preferences, `--supersedes <id>`
to replace an earlier decision, `--closes <rotate:seq|id>` to dismiss a pending
rotation request or close an open `pending`/`next` record, `--project <slug>`
when running from another folder). List active decisions with
`pathos memory decisions [--user | --all] [--project <slug>]`. Store future
ideas with `pathos memory idea "<text>" [--id <slug>] [--project <slug>]` (or
`--from-decision <id>`) and list them with `pathos memory ideas [--project <slug>|--all]`
so they stay out of active decisions and hook summaries. Record scoped proof
results, pending work, and the next step as they happen. Before compaction or
handoff, check the current state with `pathos memory status` (pass
`--project <slug>` from an unenrolled folder). Use `show` to retrieve the
proof instead of loading the full transcript.

Record unfinished commitments with `pathos memory promise "<text>"` (`--user`
across projects), list them with `pathos memory promises --all`, and close them
with `promise --done <id>` or `promise --drop <id>` in the same scope. Session start and
pre-compaction show up to three commitments. The current project comes first,
then human decisions and age within each scope. An unknown project limits the
notice to general commitments. Check `proofCoverage` before using a stage as
evidence. See `PATHOS.md` for installation and `pathos mission verify`.

On a mission that spans sessions or has independently verifiable stages, use
`pathos memory checkpoint --file checkpoint.json` after meaningful changes.
Give each stage a stable ID and bind any test proof to the revision, build and
environment it covers. Write the first action and what to do if the proof is
unavailable. Resume with `pathos memory resume --mission <scope> --stage <id>`.
Open the proof before using it. A `present` file may have changed. Before a
handoff, run `pathos memory drift --json` and inspect `issues`, `review` and
`skipped`. Exit code 0 can still include unverified evidence. If `resume` says
`check-proof`, follow the recovery action and ask the stage owner to reconcile
any conflict. Never use `--pin` to silence a warning. See the [CLI field
manual](PATHOS.md) for baseline limits and how to review a replacement.
The local workflow handles confirmed checkpoints, conflicts and missing proof.
When a project opts in to assisted writing, use `pathos memory assist --file
<excerpt.json>` for a missing checkpoint that needs interpretation. The file has `mission`, `stage`, optional
`record` for the exact evidence record, `task` and `notes` containing
`{id,note}` objects. Send only short, reviewed facts with opaque source IDs.
Preview and inspect the outbound excerpt, then pass `--send-reviewed <hash>`.
Open the proposed source yourself before saving. For an abstention, stale
state or API failure, continue using the local catalogue. Hooks stay local.

Use `pathos usage sample` at mission start, milestones and final verification.
It reads the current client's native session counters. Report deltas separately
from context occupancy and account quota. Run `pathos usage report` with
`--daily`, `--weekly`, `--monthly`, `--session`, or `--blocks` (`--since`,
`--until`, `--client claude|codex|antigravity`, `--json`) to inspect native
multi-client token totals and API cost estimates using the bundled rate catalogs
(`references/usage-rates.json` and `references/openai-rates.json`; override via
`PATHOS_USAGE_RATES`); unpriced models are flagged explicitly as `"sem tarifa"`.
To choose a model by cost and task, run `pathos usage models [--client <c>]
[--task <word>] [--json]`; it lists line, standard price and `bestFor`, cheapest
first. Bare `pathos usage report` continues returning saved SQLite milestones. To cache
Antigravity plan quota from JSON (`agy quota --raw`), run
`pathos usage quota antigravity --file <json|->`. On Windows, use **PATHOS PANNEL**
for session and round details. Use `pathos usage dashboard` for saved samples.
Usage and evidence stay local.

### Panorama (read-only status & local view)

Run `pathos panorama` for a concise, plain-text read-only summary (capped at
1,200 UTF-8 bytes, without ANSI colors or emojis): mission stage, pending
decisions (`decisão sua`), active client sessions, up to 3 recent changes, and
quota warnings above 80% or without a recent reading. Use `--json` for the full
`pathos-panorama-v1` payload (including `ethos` from `ficha list`),
`serve [--port 4317]` for the local loopback panel (`/`, `/data.json`, `/trilho`),
or `--html --out <file.html>` (`--trilho` optional) for a standalone HTML snapshot.
Panorama only reads the catalog, session tails, and caches; it never writes to
SQLite or agent memory.

### Fechamento Delegador (sintonia)

During the session, `pathos memory headlight` starts in the background on
`PreCompact` (Claude Code and Codex), `SessionEnd` (Claude Code), and `Stop`
every 45 minutes with at least 256 KB of new transcript (Claude Code and Codex):
it reads the raw transcript slice since the last run and stores attunement
moments (verbatim user quotes with what they answered) as a `_user` reference
`headlight-<session8>-<n>`. It needs the Cerebras credential and is a no-op
without it. On `SessionStart`, `pathos memory headlight sweep` catches up any
idle (>= 30 min) Claude or Codex transcripts whose offset fell behind (`--dry-run`
estimates without calling the API; `--min-idle <min>` overrides the wait). Every
Cerebras call (`headlight` and `sintonia draft`) logs tokens and cost to
`costs.jsonl`; inspect spend and estimated remaining balance with `pathos memory
headlight cost [--since <date>] [--json]` and record a credit baseline with
`pathos memory headlight budget --set <USD> [--at <date>]`. At session close, start from `pathos memory sintonia draft --user
--since-card`: it drafts the updated user card from the headlights and prints
what changed; it never stores. Show the draft to the user, who approves or cuts.
The cards: an updated user
card (how they write, how they treat the agent, dated state of mind, trust level,
turning points with verbatim quotes) and the project mood card. Use verbatim
examples, not adjectives; date the state of mind; never imitate the user's slang.
After approval, save them with `pathos memory sintonia set --file <card.md>
--user` and `pathos memory sintonia set --file <card.md> [--project <slug>]`
(at most 1400 bytes each; `--source <letter.md>` points to the full letter).
`SessionStart` injects the user card, then the project card, before decisions.
Check them with `pathos memory sintonia show [--user] [--history]`.

When closing a mission, record the agent's verifiable ficha (`pathos memory ficha add --project <slug> [--mission <m>] [--stage <id>] --title "<session/agent>" --line "<text>"` or `--file ficha.md`; migrate markdown files with `pathos memory ficha import <file.md> --project <slug>`; list newest-first with `pathos memory ficha list [--project <slug>|--all] [--limit N] [--json]`). Keep up to 3 verifiable lines (`claim · right/wrong · how verified`; 4–5 warns, >5 or 0 fails), with no accumulated score, no secrets, and no transcripts.

Read [continuous memory commands and examples](references/continuous-memory.md)
when using these modes. Only enroll a project when intended by the user.

## When Invoked

Create or update the smallest durable handoff artifact that fits the project:

- Existing repo convention: update its current `AGENT_HANDOFF.md`, `PATHOS.md`,
  `AGENT_BEHAVIOR_DOCTRINE.md`, `CLAUDE.md`, or equivalent.
- Docs directory exists: prefer `docs/PATHOS.md` or `docs/AGENT_HANDOFF.md`.
- No convention exists: create `PATHOS.md` at the project root.
- User wants a prompt only: produce a copy/paste next-agent prompt instead of
  editing files.
- User wants universal reuse: create or update a skill, doctrine, or template
  in the requested shared location.
- User wants session hygiene, cleanup, or a lighter next Claude Code session: run
  Custodian Mode.

If an existing handoff file exists, read it before editing. Preserve still-true
continuity and replace stale claims with dated, concrete state.

## Custodian Mode

Use this mode when the user says a session is getting slow, heavy, impossible to
use, or asks PATHOS to clean, backup, archive, sanitize, or prepare a fresh
session.

Custodian Mode is backup-first and confirmation-gated:

1. Write or refresh the PATHOS handoff before any cleanup.
2. Inventory candidate session artifacts, generated outputs, logs, proof
   bundles, screenshots, or old workspace folders with read-only commands first.
3. Present a compact ASCII/ANSI-style report with age, size, purpose, risk, and
   proposed action.
4. Create a sanitized backup bundle or manifest before cleanup when feasible.
5. Run cleanup as `dry-run` first.
6. Ask for explicit user approval before deleting or moving anything.
7. Never delete unknown session/agent internal history, secrets, credentials, or
   user work. If the path is ambiguous, stop and ask.
8. Prefer reversible moves to a dated archive over permanent deletion.

The CLI only archives candidates after Git tracking is verified. Tracked files
and directories containing tracked files stay review-only; without Git tracking,
inventory remains available but applying cleanup is refused. Scan and clean do not
follow symlinks; nested repositories and `.pathos` archives are protected from traversal
and enclosing-directory cleanup. Git metadata is never an archive destination. An explicit
`--dry-run` always takes precedence over `--apply --yes`.

An archive destination must be a new directory strictly inside the project,
with no symlink components and no overlap with a selected source. These checks
protect normal local use, not hostile concurrent filesystem replacement. Keep
the project quiescent while archiving; this is not a filesystem sandbox.

Suggested terminal report shape:

```text
✦ PATHOS CUSTODIAN

SESSION / ARTIFACT              AGE      SIZE      STATUS
current-work                    now      --        handoff ready
old-runs/                       12d      1.4GB     archive candidate
screenshots/                    9d       220MB     dry-run clean

[1] write handoff   [2] backup sanitized
[3] dry-run clean   [4] request approval
```

Do not claim the session or workspace has been cleaned unless cleanup actually
ran and the affected paths are named in the final report.

Prefer the executable CLI for local truth (installed as `pathos` on PATH; falls
back to `node ~/.claude/skills/pathos/bin/pathos.mjs` if the command is not
found):

```bash
pathos status
pathos handoff --write docs/PATHOS.md
pathos custodian scan --dry-run
pathos custodian backup
pathos custodian clean --dry-run
```

`handoff --write` creates a new scaffold only; it refuses an existing destination.
To refresh an existing handoff, read and edit it while preserving still-true
continuity. Use a new output path if a separate scaffold is useful.

## Workflow

1. Locate the truth surface.
   - Capture `git status -sb` when inside a repo.
   - Read existing handoff/docs/checkpoint/status files before writing.
   - If m1nd is available and the task involves structural discovery, use it
     first. If m1nd is stale or misses obvious repo knowledge, reingest the
     relevant docs/code and say so in the handoff.

2. Capture the north star.
   - State the user's real objective in one or two sentences.
   - Separate the big vision from the current proven capability.
   - Name explicit non-claims so the next agent does not overpromise.

3. Capture current state.
   - Repo path, branch, dirty state, latest checkpoint/release/proof, active
     build/output, important artifacts, active local servers, and next command.
   - Include exact local paths when the handoff is local-only. Label them
     `local-only` when they are not portable.

4. Capture human/agent pathos.
   - Preferred tone, pace, language, collaboration style, what creates trust,
     how to push back, when to celebrate, and when to slow down.
   - Encode the user's decision values, not just their preferences.

5. Capture operating doctrine.
   - How the agent should think, decide, scope, delegate, verify, and report.
   - Include any project method, phase rules, proof gates, or anti-drift rules.

6. Capture access map.
   - Repos, skills, MCPs/connectors, CLIs, commands, local services, ports,
     dashboards, docs, generated folders, proofs, run directories, and env var
     names.
   - Include "how to recover" notes for common failures.

7. Capture known problems.
   - Stale indexes, model quota limits, disk pressure, failing tests, flaky
     browser proof, path moves, dirty worktree, partial migrations, port
     conflicts, missing credentials, and anything previous agents misread.

8. Capture proof standard.
   - Define what counts as done. Prefer causal runtime proof, structured
     artifacts, tests, browser smoke, release/checkpoint gates, and exact
     commands over narrative confidence.
   - Facade audit (required before declaring any UI-facing change done): run the
     deliverable in its real environment and confirm every visible element is
     wired to real data or a real action. Check for hardcoded values, static
     text posing as live readings, dead buttons/menus/links, events with no
     listener, and UI fields omitted by the server. Probe from the inside
     (debugger/CDP, headless browser, API); never seize the user's real mouse
     or keyboard except as a last resort. List in the delivery report what was
     verified live and what remains a facade.

9. Write the next-agent prompt.
   - Include first files to read, first commands to run, what not to do, how to
     speak to the user, and the next likely action.

10. Validate the handoff.
   - No secret values.
   - No unsupported claims.
   - Dates/paths/branches are concrete.
   - The next agent can start within five minutes.

## Output Contract

Use these headings unless the project already has a stronger convention:

- `North Star`
- `Current State`
- `Human/Agent Pathos`
- `Operating Doctrine`
- `Access Map`
- `Known Problems`
- `Proof Standard`
- `Next Agent Prompt`
- `First Commands`
- `Do Not Do`
- `Open Questions`

## References

- For a full file template, read `references/pathos-handoff-template.md`.
- For a copy/paste prompt template, read `references/pathos-prompt-template.md`.

## Final Report

Report the path of the handoff artifact, what was captured, and any limitations.
If you skipped file edits because the user asked for text only, say that clearly.
