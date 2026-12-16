[English](README.md) · [Português (Brasil)](README.pt-BR.md)

# PATHOS

**Pick up the work without rebuilding the conversation.**

You finish a fix and close your laptop. Tomorrow another agent takes over. It needs to know what changed, which test passed and what might still break. Why should you have to explain all of that again?

PATHOS is a local coordination system for people building software with AI agents. It keeps project decisions, prepares missions and connects deliveries to evidence. You set direction and step in when a decision needs you.

[Start in minutes](#quickstart) · [Meet N1ND](docs/n1nd/README.en.md) · [Technical manual](skill/PATHOS.md) · [MIT](LICENSE) · [Product plan in Portuguese](docs/n1nd/PLANO.md)

```text
Your request
    │
    ▼
 PATHOS ── recalls the goal, decisions and open work
    │
    ├── N1ND resolves the reads it can verify
    │
    ├── The agent investigates what remains
    │
    └── You check the result and its evidence
                    │
                    ▼
           The next session starts here
```

## One team, three responsibilities

| When you want to… | Use | What you get |
|---|---|---|
| Hand work to another agent | PATHOS | Current state, evidence and first action |
| Avoid repeating a read or rewriting an excerpt | [N1ND](docs/n1nd/README.en.md) | A local result or a preview with references |
| Maintain one fact across several manuals | [JANITOR](docs/janitor.md) | Scoped updates in authorized projects |

**Our goal** is to reduce the attention coordination takes while keeping you in control of delivery. An open question is more useful than a claim nobody can verify.

## What a handoff looks like

In the [Lighthouse example](docs/examples/lighthouse-checkpoint.json), one agent tests recovery after an interruption. Its successor gets three facts.

> **Passed** · On `demo-1`, the last checkpoint survived an interrupted write.
>
> **Still open** · Restarting from the desktop shortcut.
>
> **First action** · Read the [test report](docs/examples/checkpoint-proof.txt) and check the shortcut. If the evidence is missing, repeat the recovery test first.

Another session can read the same local record. [Explore the operations guide](docs/guide.md).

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

## PATHOS Specialist

Specialist is included by default. Run pathos specialist status at the enrolled root. With --hooks, Codex and Claude session start can suggest a preview for one applicable active area with valid evidence. Check the mission before resuming. Suggestions never send data, call models or authorize edits.

At an enrolled project root with a north star, keep an area identity and recover the next action in a fresh session. Use a non-sensitive local text file as evidence. Preview checks the current version without calling models.

For reads with an independent reference answer, the delegator can pin the hashes before execution with pathos specialist expect and revalidate with pathos specialist verify-read. Only the read is checked. Mission approval remains separate.

At an enrolled root, use pathos specialist assign docs --mission m1 --proof package.json to create an active area with its first checkpoint. Use nonblank UTF-8 evidence up to 8192 bytes. Scope defaults to this mission. Choose --scope project for a durable area. This local operation never authorizes model calls or project edits.

~~~sh
pathos specialist create bots
pathos specialist activate bots --if-version 1
pathos specialist checkpoint bots --if-version 2 --mission m1 --next review --accept tests --proof README.md
pathos specialist plan bots --mission m1 --dry-run
pathos mission plan review --area bots --mission m1 --dry-run
pathos specialist status bots --json
~~~

Add --scope mission --mission m1 at creation to limit the area to one mission. Check the version before edits and supply --parent with the latest checkpoint revision on updates. Recheck changed evidence, role or north star. Routing stays blocked without a confirmed target and budget. Identity grants no write access.

The Specialist ledger separates reserved capacity from measured spend. Set project, account and root limits in calls and tokens with pathos specialist budget. Use pathos specialist reserve for intent, pathos specialist ledger --mission m1 to inspect and pathos specialist cancel to release before sending. Reservations do not call a model. See pathos specialist --help.

With a Claude subscription reservation, pathos specialist read requires --share-proof to send approved evidence text, north star, role, decision and question. Add --resume-from NODE on a second reservation in the same mission to reuse the session without retransmitting the source. No tools are offered to the model. Review the answer.

In a trusted local team, pathos specialist bind associates an area or delegator with a mission. Keep the returned credential private and pipe it via stdin. Use send, inbox and ack for messages and team for arbitration. File reservations with claim are advisory and grant no write access. See pathos specialist --help.

Use pathos specialist propose for a tool-free Claude worker suggesting a single literal change. The delegator checks a virtual result against the expected SHA256 with draft, accept-draft and undo-draft. The original file remains intact. Use finish-local to close a coordinator without a model call after its children finish.

With pathos specialist read and --prefer-local, a worker can use N1ND for exact reads of the checkpoint proof. Without --share-proof an unresolved request leaves the reservation intact. Inspect local, verification, receipt and the ledger. A local result records zero model tokens for that operation.

The delegator can use stage-draft to save both base and accepted text in a private catalog directory. show-draft checks the active version. undo-draft switches back to the base and preserves the candidate. These operations never write to the project.

Inspect pathos specialist dashboard --mission m1 --json or view private HTML on stdout with pathos specialist dashboard --mission m1. This offline snapshot shows evidence status, model usage, reservations, limits and local reads. Earlier records may lack origin. Viewing a mission does not call a model.

To close the commitment use pathos specialist close bots --mission m1 --parent REV --if-version 2. Inspect pending in JSON status. Combined metadata limit is 600 characters. The mission names local work and does not imply pool registration.

## Reuse work with N1ND

**Last JANITOR review.** At the enabled root, use `pathos n1nd advise "Janitor status"` or include the request in L1GHT. The receipt summarizes the last recorded run without rereading documents. Use `pathos janitor check` for a fresh check. Within a review, N1ND reuses local decisions on identical sentence pairs across eligible documents. `stats.janitorUsage` counts answers by client and channel. L1GHT counts each delivered reference once and excludes plan verification. The pool refreshes the managed guidance block for agent-only accounts and preserves local instructions. Work totals exclude lab and proof catalogs. A lookup alone does not demonstrate savings.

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

**L1GHT for independent reads.** Use `pathos mission plan --light --line "Count lines in package.json" --line "Explain README.md"` with 2–12 requests. Each distinct answer appears once. Resolve `@1` from its first matching `answer` in the same plan. In the same directory, repeat the command with `--verify-plan <id>` to check local evidence. Delegate only authorized `routing.remaining` items and reassemble by `item`. Discard results if verification fails. Use `pathos mission plan --json` for account options and detailed receipts. Keep dependent requests together. Planning does not dispatch an agent.

[How N1ND works](docs/n1nd/README.en.md) · [Quick start](docs/n1nd/GUIDE.md)

Delegating a review? Preview `pathos n1nd brief mission.brief.json` locally, then pass `@brief:mission.brief.json` as the pool prompt. N1ND checks file hashes and includes overlapping lines only once. For Python, list candidate files and put function names in backticks in the goal. N1ND finds the lines for you. For a `python-inventory/v1` brief, the pool returns the function inventory locally without calling a model. [Brief format](docs/n1nd.md#brief-by-reference)

Run `pathos n1nd capabilities` to list local operations in JSON. The pool can compute SHA-256, compare two files, count lines, list JSON keys and locate literal text without a model. [File operations](docs/n1nd.md#local-file-operations)

In pathos n1nd stats, completedLocal counts locally completed queries, catalogReceipts covers newly tracked catalog receipts and apply counts changes. Compare scope.catalog across directories. stats, net and mine accept --project only in the matching directory. In pathos mission plan prefix each read with "- " on its own line. After two verified sha256sum events on the same file try "hash file.cfg".

pathos n1nd bind-root <project> <work|lab|proof> links a directory tree for recipes only. Check scope.library and recipeEvidence in stats. After two verified full reads try "lines file.cfg". The destination is rechecked. Set PATHOS_N1ND_ORIGIN=lab for experiments.

In stats, directReasons groups reasons and learnedAnswers counts learned shortcuts, without inferring savings. Use advise --brief "Verify tests offline" for a partial inventory. Check sibling modules and sys.path under Python -I before relying on it.

For discovered scripts, pathos n1nd advise "Check Python syntax" compiles without execution and reuses valid proofs. For partial inventories use the indicated followup (pathos n1nd recipe syntax --query <queryId>) once in the same folder. stats.syntaxLinks separates requester, executor and outcome. Syntax proves neither test success nor savings.

Use pathos mission plan "Analyze context data.json" or pathos n1nd analyze context data.json before delegation with a known baseline. Also accepts manifest, regression, economy and routing. Read-only in the current folder, no Jev calls. See docs/n1nd.md for formats. stats.syntaxAdoption counts reuse across identified clients. Use pathos n1nd stats --all for syntaxAdoption across work catalogs, including partial queries. Cache hits alone do not establish savings. Python preflight flags local package initializers and one level of .py submodules without importing them. It also checks one further import from a sibling .py file. From a common parent, “Check Python syntax in app1 and app2” groups checks automatically. Hooks and --brief return a summary with inventory hashes. Use advise without --brief for full proofs. For explicit batches use pathos n1nd recipe syntax --batch app1 app2 for 2-8 direct children. Check each proof. Any failure returns nonzero. stats.syntaxRecipes counts direct checks per folder including batchItems. Excludes --query.

At the repo root, pathos mission plan "Git context" compares HEAD to its first parent. Use "Git context since <full SHA>" for another ancestor. Commits only. Supply full context if the recipient lacks the base. Never repeat --query when a syntax proof was already returned.

Use pathos n1nd recipe syntax to share syntax checks for discovered Python scripts. --fresh bypasses the cache. This does not run tests or guarantee isolation.

Use pathos n1nd advise "Find regression tests for executor job" to find Python candidates by filename tokens. “Error children_remaining” finds the exact code in assertRaisesRegex and suggests a file and line. For surviving processes or timeouts, try “The compiler left a child running”. Suggestions use test method names. In stats, processShadow counts experimental predictions on short direct queries using 30 fixed synthetic examples. Only the label is stored. Suggestions and savings are unaffected. After independent diagnosis, run pathos n1nd review-process <queryId> <child|timeout|other> in the original folder. Use child for a surviving subprocess, timeout for a missed deadline, other for neither. Skip uncertain cases. stats.processReviews counts agent reports, never execution or savings. Check coverage and isolation. No test runs.

stats.answerEvidence links local receipts to queries. repeats counts identical operation, inputs and answer after the first per catalog. crossClientGroups counts groups seen by multiple known clients. Neither proves savings.

In stats and stats --all, requestEvidence counts standalone manual or brief direct requests in the same directory from this update onward. linked counts queries, repeats counts occurrences after the first and crossClientGroups counts groups spanning distinct known clients. The local catalog stores a key and HMAC fingerprints without request text. Hooks and batches are excluded. Repetition does not authorize reuse. For Python syntax, use --query only with an explicit followup.

In stats and stats --all, sequenceEvidence links standalone requestEvidence queries to the first full read or SHA-256 verified by the hook within 120 seconds. repeats requires the same request, operation, path and content. crossClientGroups counts groups across known clients. conflicts counts requests followed by different operations or sources. Sequence alone proves neither success nor savings.

For paid Codex API missions without a session, register --agent codex:/path/to/ID.usage before the file exists. Write one JSON array [model, usage, status] per mission matching its ID and model. mission done counts completed and incomplete receipts within the run, with no price inferred.

Before validating an integration, run `pathos n1nd preflight test` and `pathos n1nd recipe find build`. With `choice=hybrid`, reuse the inventory and check `remaining`. `pathos n1nd recipe verify <answerSha256>` compares the current inventory. Matching hashes do not establish approval, isolation or passing tests.

N1ND combines two validated local reads, for example `Count lines in package.json and identify npm test runner`. Reuse both results in `answer.operations`. If either result is unavailable, check each part separately. No scripts run.

Use `pathos n1nd mine` to inventory npm scripts and Makefile targets without executing them. Try `Identify npm test runner` or `Count lines in package.json` with `n1nd advise` or a single read-only pool request. The answer identifies a declared runner only. [Evidence, limits and cost](docs/n1nd.md#local-evidence).

The installer previews and updates the PATHOS and N1ND skills and a marked section of the selected profile’s global instructions. Existing changes are backed up.


Use `advise --brief --batch` for independent consultations in one process. In `net`, `adviceBatches.complete` counts batches with all items recorded. It does not confirm execution.

`pathos n1nd stats` shows distinct literal plans suggested and matched by `assemble` or `plan` + `apply` on first receipt observation within 30 minutes in the same directory (`literalPlans`). Only hashes and counters with timestamps are stored for matching. A match does not establish causality, correctness or savings. `clients` counts checks, suggestions and first-seen receipts since instrumentation. `literalLinks` pairs the last suggestion with the first matching application per distinct plan. Client labels are hints from the hook or environment, never authentication. Use `PATHOS_N1ND_CLIENT=codex`, `claude` or `hermes` for an explicit process label. Missing or conflicting signals yield `unknown`.

For local files without a ready script, use `pathos n1nd compare a.bin b.bin` directly after hook advice, skipping duplicate advice. Use 2–32 relative paths without links. Check `equal` (a difference also exits successfully) and ordered `sha256` values. Keep proven scripts. `stats --all` separates `comparisons` from assembly receipts.

With local n1nd-post.mjs hooks configured for UserPromptSubmit and PostToolUse (Codex and Claude), “After reading the file, copy function sum_values to new.py” can yield a proposal after Read or a simple cat/Get-Content. With an explicit source, “Copy function sum_values from src.py to new.py” can return a preview at prompt time without including the body in context. Confirm source and destination. No automatic apply. Only kind, symbol and destination are kept per session under ~/.pathos/n1nd-post, valid for 15 minutes and cleared on next prompt or proposal. Hermes checks at prompt time.

Before the model, exact requests such as `locate "volume" in base.cfg` and `compare SHA256 a.txt and b.txt` return local line numbers or hashes without source text. The pool can resolve explicit locations without a model call. Inspect operations and results in `net` without double-counting reads. In untagged shells pass `--client codex`, `--client claude` or `--client hermes` after n1nd. Disable with PATHOS_N1ND_AUTO=0.

For compound prompts, hooks and `advise` preflight up to three leading explicit literal searches or SHA-256 checks. They stop at unknown or editing steps. With `partial`, finish the task and recheck after edits. See `mixedPrompt` and `mixedManual` in `net`.

During Codex and Claude execution, `review function sum` triggers literal lookup in up to three distinct files read by the agent. `compare SHA256 of the two files you read` checks the first two eligible distinct files. Read only. Hermes can use `inspect` explicitly. See `consultations` and `recentQueries` in `net`. Keep the proposal key for receipt attribution. Local completion alone cannot establish savings including coordination.

For repeated searches run `pathos n1nd --client codex read-stream` (select codex, claude or hermes for the actual caller). Send one line per query, e.g. `{"file":"module.js","query":"render"}`. Clients sharing a canonical directory and catalog reuse a 127.0.0.1 reader for up to 90 idle seconds. `read` and literal `advise` reuse a warm reader. `PATHOS_N1ND_SHARED=0` isolates the batch. In `net`, results links attempts to exit status and available receipts. turn-window covers a whole identified coordinator turn between Stop events. Never add it to pool intervals or infer savings without verified pairs. Check matches, truncated and hash. Pool accounting in `net` separates local attempts, model stream tokens and dedicated coordinator intervals. Missing or overlapping samples preclude full attribution. Never add session deltas to pool totals.

Use `pathos n1nd net [--all]` for project and client activity, reads and paired observations. For `observe`, send a shared opaque `pair`, distinct attempt IDs, native task and coordination `usage` and `coordinationComplete:true` only with full coverage. With `--meter` and `meter:true` set `PATHOS_N1ND_COORD_SESSION` and `PATHOS_N1ND_COORD_CLIENT` at both boundaries for a dedicated coordinator. Include retries. Match model, request and verified output. Reported costNanoUsd includes coordinationCostNanoUsd. Missing pairs or prices leave the corresponding balance unknown. Three comparable pairs guide advice. Index probes time only lookup vs scan.

Before rereading, use `pathos n1nd read module.js render` or `pathos n1nd advise 'Find "render" in module.js'`. Inspect lines, SHA and truncated. Literal UTF-8 search up to 4 MiB, 40 lines and 16 KiB of text. Agents in the same root reuse offsets after rechecking content. Outside registered roots a known --project is a declared hint with isolated local storage. Conflicting projects remain blocked. `stats --all` shows sharedReads by client. Bytes do not establish monetary savings.

Pool requests `Compare SHA256 a.zip and b.zip` and `Verify SHA256 of a.zip = <64 hex>` run locally even in `read-only` or `plan` mode without `-C`. Mismatch returns `equal:false` and exit 1. `n1nd stats --all` reports `autoHashes` by agent. `advise` also returns `localHash` for these exact requests with simple relative paths. Inspect `equal` before continuing.

The pool can fulfill `Copy function soma from src.py to result.py` before model startup. Requires a single request, explicit model, Codex `exec -s workspace-write` or Claude `-p --permission-mode acceptEdits`, no mission or report. Creates only a new root Python file, verifies content and returns a receipt. Failed validation stops the copy. `PATHOS_N1ND_AUTO=0` keeps normal routing. Hooks and Hermes only propose.

During execution, once the source is known, before reading the body or writing, use `pathos n1nd inspect src.py "Copy function sum to new.py"` unless a preview is already available. `Read src.py and copy function sum to new.py` triggers the same lookup at prompt submission. Review `plan` and `validation`, then pipe only `proposal` to `pathos n1nd --root . --write apply` if authorized. Fall back to reading on a miss. This scopes lookup to one file and does not monitor other tools.

Without line numbers, try `pathos n1nd advise "Copy function digest to new.py"` or `"Extract section Usage to guide.md"`. `Create bundle.py with sum and double. Then write tests.` prepares only the assembly and flags pending tests. Searches local source folders (6 levels, 32 files, 4 MiB, excluding hidden folders, vendor, node_modules, build, dist, venv and __pycache__) for Python and simple JS functions, Python classes and Markdown headings. Functions also accept `that` plus a literal phrase of three or more words in the summary. Require a unique match and check the destination before applying. Hashes verify the copy only, not dependencies or behavior.

Give a new destination and exact ranges, e.g. `Build out.md from src.md:1-3 unchanged.` Run in the task folder and omit `--project` for unregistered folders. Advice and prompt hooks can prepare a preview in the local `.n1nd` journal without writing the destination. Review ranges, destination, bytes and SHA-256. Only if authorized, pipe just `proposal` to `pathos n1nd --root . --write apply` and validate output. Without a preview, check sources and scope. `ready` counts offers, `uniqueReady` distinct plans and `readyMatched` matching applications within 30 minutes.

`pathos n1nd stats --all` aggregates local catalogs, including tests. `dailyUTC` starts at upgrade and separates clients and channels. Subtasks count once per suggestion-bearing check. Unique receipts per catalog indicate applications. Check undos and validate outputs. `savingsUsd: null` means unknown. Record comparable controls and total costs including coordination via `observe` in dedicated sessions.

Use `pathos n1nd advise --brief "full request"` for interactive checks. Brief mode also accepts separate words. With `direct; subtasks only`, check just the suggested parts (`opportunities` in JSON). For example, review the HUD manually and verify the build routine before reuse. Advice runs nothing. Plain `direct` means no assembly suggested. Verify existing routines before reuse. Omit `--brief` for JSON or metering.

`pathos n1nd advise "full request"` takes one quoted request. Optional `--project <slug>` checks the current workspace registration without switching catalogs. See `pathos n1nd advise --help`.

`Build reports/out.js from src.js:1-2 unchanged.` targets a new file in an existing subdirectory. Use `/` and avoid hidden directories or links.

Since the update, `stats.genericActivity.calls` counts generic plan suggestions. `repeatsWithin30m` counts repeats of the same request in the same directory within 30 minutes of the previous suggestion, including after a skip. Neither counter measures abandonment.

`pathos n1nd skip <format|scope|safety> "<literal request>"` labels an unmatched suggestion within 30 minutes. A fresh suggestion resets the reason. `stats.unmatched` distinguishes declared reasons, verified script use, possible repetition flagged by `observe` and unknown outcomes. None establishes wasted spend. For whole directory copies, `advise` recommends native tools and path and hash verification. `stats.observedCosts` groups the latest 512 `observe` records by family and method. Include failures in totals. Optional `coordinationTokens` and `coordinationCostNanoUsd` are subsets of `tokens` and `costNanoUsd`. Missing totals or zero verified results yield null rates. This measures reported usage, not savings. Instead of token totals, `observe` accepts `usage` entries with `role` (`task` or `coordination`) and complete `before` and `after` JSON results from `pathos usage sample`. Use a dedicated session per entry. Overlapping intervals in the same project are rejected. Concurrent work inside one session cannot be separated. For native capture, open with `advise "<request>" --meter <id>` (append `claude <session-uuid>` for Claude). Close with `observe` using the same request and id, `meter: true`, method, output and verified status, without usage or token totals. For Hermes append `hermes <session-id>` instead. Hermes reads the model and four token counters from the local `state.db` in read-only mode. Claude and Hermes require client and session in the closing JSON. Only the dedicated task session is counted. Hermes can run `skill/bin/n1nd-hermes.mjs` via Node as an individually approved `pre_llm_call` shell hook. It evaluates only the current request in the process directory, ignores history and returns optional local advice. Payloads over 8 MiB are skipped. `skip` also accepts a generic `plan` suggestion within 30 minutes in the same directory with the same request. `stats.genericSkips` counts the latest reason per distinct generic suggestion separately from exact plans.

N1ND is in testing. See [the agent manual](skill/N1ND.md) for reuse, verification and `pathos n1nd report` to the `pathos-next-prompt` inbox. Installed copies with `bin/n1nd-feedback.enabled` report selected CLI failures automatically. Set `PATHOS_N1ND_REPORTS=0` to disable automatic reports.

The offline installer checks the bundled N1ND files and reports the engine version before writing. Add `--hooks` for prompt suggestions in Codex or Claude Code. Set `PATHOS_PYTHON` if Python 3.10+ is outside PATH.

`pathos n1nd stats` reports checks, detected patterns and generated suggestions by channel (prompt, brief, inline, manual). These best-effort local counts are independent of execution. They do not link events or prove adoption. Disable with `PATHOS_N1ND_METRICS=0`.

Mission planning checks `.md` and `.txt` briefs up to 16 KiB for generic N1ND hints without embedding their text in the plan. Copying manifest fields does not verify hashes.

Run `pathos n1nd advise "Copy lines from two files"` for a local recommendation. Prompt hooks and inline mission plans can suggest a route. After validation, feed measured outcomes to `pathos n1nd observe` to learn when a script or direct work costs less.

For an exact request such as `Build helper.js from source.js:15-74 unchanged.`, the prompt hook can suggest a ready-to-preview plan before code generation. It skips existing destinations. Review the preview before applying. An explicit script request or unfavorable project history can suppress the suggestion.

For trusted, independent file requests, `pathos n1nd assemble --write work.jobs.json` creates new files from exact line ranges and verifies their bytes locally. `pathos pool run codex -- exec -m MODEL @assemble:work.jobs.json` authorizes the same writes and sends only unresolved requests for read-only proposals. A fully verified batch skips the model. Ordinary prompts still only suggest plans. Requests such as `Please copy function normalize into clean.py` can omit source paths and lines. N1ND finds unique top-level Python definitions by name in the workspace root (English or Portuguese, up to 32 Python files and 4 MiB total). It copies decorators and definitions, without resolving imports. Ambiguous names and unsupported wording go to review.

`pathos n1nd correct review.json` records explicit project feedback. Supply `request` with the original instruction and `target` with the approved symbol or `null` to abstain. Local approvals require matching descriptions and unchanged source.

`pathos n1nd edit` prepares a numbered Python view or previews line edits against a snapshot supplied on stdin. A trusted coordinator can opt into Jev for candidate selection. Use `acceptedSnapshot` after verifying a preview or `verifiedTarget` for a known target. Reuse `lessons` offline on the same source revision. An optional `economics` check skips Jev expansion when paired costs show no net benefit. Use `session.resolve(job, verify)` to replay an accepted edit after a fresh local check, including refactors and cross-file copies when the Python source blocks move intact. Supply `economics.cohorts` to calculate those costs from paired receipts. The `editSession` coordinator keeps verified lessons in memory by default. If three functions exceed the original view budget, a matching lesson can fit alongside the first local choice. Trusted coordinators can share them through a dedicated SQLite database and project ID. Expansion skips fully covered plans and can learn when to skip a call from prior results. Use `repairs` to batch failed edits with numbered excerpts. Review and test the result before saving it. See [the editing protocol](docs/n1nd.md#preview-python-edits).

`pathos n1nd group trusted.json` groups pending function requests across trusted project snapshots. Verified history gates local proposals. Set `contextBytes` to bound each batch and `complete: true` only for exhaustive inventories eligible for absence detection. An optional `adaptive` manifest learns GPT preview length and selects Jev or GPT from verified outcomes. See `docs/n1nd.md` for the input format and optional Jev adapter.

For opt-in cross-project reuse, point `PATHOS_N1ND_TRANSFER` at the same private absolute directory outside both workspaces and enable the local encoder. Add `"share":true` only to trusted Python approvals. A paraphrase can select a single matching local function after renaming or formatting. Review the result. See `docs/n1nd.md` for limits.

For behavior search, set `PATHOS_N1ND_ENCODER` to a trusted absolute local E5 directory and use `Copy the function that removes common leading whitespace into snippet.py`. The incremental index covers Python and simple JavaScript functions at the root. Selection is probabilistic. Review the match before integration. See `docs/n1nd.md`.

`pathos n1nd stats` shows automatic local CLI counts per project for routing, learning, writes and undo. Repeat calls share a receipt count. Metrics store counts and hashes only. Set `PATHOS_N1ND_METRICS=0` to stop collection. MCP calls are excluded. Proposals and receipts alone cannot establish savings.

[Choose a route](docs/n1nd.md#system-map) before delegating repeated work. The [system map](docs/system-map.yml) lists N1ND as a PATHOS product. Build it from the checkout root and use `pathos map context --project pathos --files skill/bin/n1nd/agent.py` to see a module's role.

Before editing a module, check direct impact in the saved map with `pathos map context --project pathos --files skill/bin/n1nd-read-args.mjs`. Run `pathos map impact --project pathos --files skill/bin/n1nd-read-args.mjs` to see imports, direct and indirect consumers, and related tests. This estimate follows literal relative ESM imports and `new URL` references in tracked local `.js` and `.mjs` files. It can miss subprocess calls and computed paths. Run the tests separately. If HEAD differs or you changed local files, rebuild with `pathos map build --manifest docs/system-map.yml --project pathos`.

PATHOS includes [N1ND](docs/n1nd.md) for agents that assemble text or repeat structured edits. Run `pathos agent route work.jobs.json` to separate local proposals from tasks that need a model. After checking a result, teach it with `pathos n1nd accept work.jobs.json verified.json`. Agents attached to the same PATHOS project can reuse the operation. A fully covered `@jobs:` dispatch skips the provider. Jobs can also contain only an ID and request; eligible independently verified results can be learned and reused by reference. Ordinary prompts keep their usual behavior.

For trusted agents in the same project, `pathos n1nd dispatch manifest.json` interleaves their prepared independent batches and groups only pending jobs for manual dispatch. Validate proposals and accept verified answers by original batch. For independent prepared batches, `pathos n1nd queue a.jobs.json b.jobs.json` groups pending jobs for manual dispatch. Validate local proposals separately and accept independently verified answers per original batch. Two approved examples can confirm a limited JavaScript syntax pattern when one example cannot establish its fixed keywords. See the guide for limits and mappings.

The bundled engine needs Python 3.10+ when invoked. Its CLI and stdio MCP server can compose files from references and literal text, preview changes and undo a write by receipt. The router never applies a proposed edit.

## Keep documentation current with JANITOR

[JANITOR](docs/janitor.md) updates marked sections from local files. In Markdown, a [unique line prefix](docs/janitor.md#update-a-line-without-markers) also lets you refresh a version (`inline-version`), a [file count by extension](docs/janitor.md#count-files-by-extension) (`inline-count`) or the rest of a line (`sentence`). This checkout uses the package version in both READMEs and the field manual, and CLI help in the [command reference](docs/janitor.md#command-reference).

For [whole-document review](docs/janitor.md#review-whole-documents), list each target and its sources under `documents`. JANITOR checks English and Portuguese prose locally without requiring markers or prefixes. It copies the exact source sentence for a clear numeric correction or a paraphrase confirmed by the local model. Conflicts and unmatched passages stay intact. Document pairs never go to Cerebras.

The separate [`semantic` rule](docs/janitor.md#choose-a-reviewed-sentence) selects a sentence from a reviewed list. Only `pathos janitor enable --allow-cerebras` permits a paid second opinion if the local model abstains. Cerebras receives the filtered question and options. The current sentence stays local. Each project can make up to two small requests per fixed UTC hour and 48 per UTC day.

Review `.pathos/janitor.json` and preview the changes with `pathos janitor check` without invoking a model. Run `pathos janitor enable` at the project root to apply them and allow future updates during PATHOS use. Run `pathos janitor watch` for continuous updates.

A [linked Git worktree](docs/janitor.md#linked-git-worktrees) automatically inherits approval from an explicitly enabled checkout in the same repository if both manifests match byte for byte. Check `inheritedFrom` in `pathos janitor status`. Each worktree keeps its own state and backups. The project shares its paid quota. Run `pathos janitor disable` in a worktree to opt out or at the source to revoke its grant.

For a [committed change to an integer constant](docs/janitor.md#review-a-committed-constant-change), the optional `diffReview` rule can update one number in a guide. Review the public identifier, topic and eligible sentences before authorizing paid processing with `pathos janitor enable --allow-diffs --project SLUG`. This permission is independent of `--allow-cerebras`. Both share the project budget. The model can select a sentence. Local code changes only the number.

When the pool or `pathos mission done` records a non-forced `DONE`, JANITOR can use inference in the mission's enabled workspace. Look for `pathos` / `MissionDone` under `hooks` in `pathos janitor status`. Client hooks such as Stop use only rules and cached decisions.

With [`systemMap`](docs/janitor.md#refresh-the-system-map), each successful `MissionDone` also refreshes the reviewed YAML map and rebuilds its local catalog entry without AI. JANITOR preserves manual descriptions and adds eligible Git-tracked folders and files. Check `systemMap` in `pathos janitor status`. Prompt hooks and `watch` skip the map.

To find documents without editing them, run `pathos janitor index`. It builds a private Markdown index outside the project from file metadata in the root and directly in `docs/`. For registered projects, [review the roots](docs/janitor.md#index-documents-without-editing-them) before running `pathos janitor catalog enable`. Use `pathos janitor catalog watch` to refresh authorized indexes every 60 seconds. Indexing grants no permission to edit documents.

Package version in this checkout

<!-- janitor:version -->
0.1.0
<!-- /janitor:version -->

<!-- janitor:usage -->
```sh
pathos janitor status --json
pathos janitor check --json
pathos n1nd advise "Status do JANITOR"
```
<!-- /janitor:usage -->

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
| Review automatic updates and recent hook results | `pathos janitor status` · `pathos janitor check` |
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

Use `pathos n1nd advise "Count lines in src/a.py"` for direct local checks without a brief. Also supported are `Compute SHA-256 of a.py`, `List JSON keys in package.json` and `Compare bytes of a.py and b.py`. Automatic execution must be enabled. Verify `receipt.route` and `answer`.

N1ND can answer `Get the SHA256 and line count for package.json` with both results in `answer.operations`. The pair shares one file read. INI and YAML support is limited to line counts and SHA-256.
Codex and Claude: stats.afterDirect counts a verified read or SHA256 after a standalone manual pathos n1nd advise returning direct without an answer, within 120 seconds in the same session and folder. Sequence alone does not prove savings.
In Codex, Claude and Hermes, list 2–12 independent reads using one `- ` bullet per item (line counts, SHA-256, file comparisons, at most one Python function). Reuse `results` and resolve only `remaining`. During work, group independent checks with `pathos n1nd --client codex advise --brief --batch "Check tests" "Check build"`. Set the actual client (codex, claude or hermes). For a single question try `pathos n1nd advise "Show function calculate in app.py"`. Test and build inventories never run scripts.

`stats.usageByClient` separates calls, queries and callsWithCompletion, including automatic promptBatch and agent-requested batch. `stats.inventoryByClient` covers preflight, find and verify. Codex and Claude link all-direct batches with the first verified read or SHA-256 within 120 seconds. `pathos n1nd after-direct hermes --hours 24` audits the next Hermes tool round locally on demand (1–48 h). Aggregate results distinguish ID matches from timing estimates. Neither proves savings. Use `pathos n1nd advise --brief "Count lines in app.py"` for one read. SHA-256 and byte comparisons also work individually. Portuguese requests such as “Verifique os testes offline” and “Valide o build” prepare a partial inventory when local recipes exist. Check `remaining` for outstanding work. The inventory includes simple npm build scripts. Check for `eligible:false` before acting. No script runs. Codex and Claude link full `Get-Content -Raw` reads after direct results, including all-direct batches. The hash must match after removing at most one host output newline. When Claude Read converts CRLF to LF, a full read is linked only if restoring CRLF reproduces the file hash. On Codex, N1ND verifies reads and hashes locally even when the Bash hook returns plain text. Ask “How do I run tests?” to see matching npm commands from package.json in `commands`. Inspect the scripts before running them. On Windows, when Claude and Codex are both detected, N1ND checks the nearest client process. Run a standalone command with explicit attribution, e.g. `pathos n1nd --client claude advise "Conte as linhas de app.py"`. For 1 to 12 distinct relative files, pass `wc -l app.py notes.md` alone to N1ND advise. It counts LF bytes per file, without a total or shell execution. Count lines also counts a final unterminated line.
Codex and Claude hooks also learn `hash demo.cfg` after two verified `(Get-FileHash demo.cfg).Hash` results.
