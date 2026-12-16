# N1ND in PATHOS

## Brief by reference

If you know the Python functions but not their line numbers, use `files` and omit `refs` in `mission.brief.json`.

```json
{
  "goal": "Audit `foo` and `bar`",
  "accept": "List each return path and cite its line.",
  "files": ["a.py", "b.py"]
}
```

List up to 12 relative `.py` files and quote up to 12 distinct ASCII identifiers in backticks. N1ND uses an isolated Python 3.8+ parser to find module-level functions, including async definitions and decorators, without running the files. A missing or ambiguous name stops the handoff. Narrow the file list or supply explicit ranges. Automatic discovery reads the current files on each run. To pin reviewed content, copy the path, range and hash from each receipt entry into `refs` and remove `files`.

When you know which lines matter, put the goal, acceptance criteria and source locations in `mission.brief.json`. Replace the placeholder with the SHA-256 of the **whole file** in hexadecimal.

```json
{
  "goal": "Review the retry limit",
  "accept": ["Identify the final attempt and cite the line"],
  "refs": [
    {"path": "src/retry.js", "start": 5, "end": 18, "sha256": "<64 hex digits>"}
  ]
}
```

1. Run `pathos n1nd brief mission.brief.json` locally. Check the numbered excerpts and receipt. If the file changed, inspect the new ranges before updating the hash.
2. For an authorized handoff, replace `MODEL` with the chosen model and run `pathos pool run claude --leitura -- -p --model MODEL @brief:mission.brief.json`. The recipient sees the expanded prompt, so include only material approved for sharing.

Use 1–12 relative references with forward slashes and inclusive line numbers starting at 1. Files must be UTF-8, at most 1 MiB each, without links. Overlapping ranges merge. The prompt limit is 64 KiB. Optional M1ND `packet.prompt_markdown` (up to 8 KiB) adds quoted context and L1GHT bindings. It grants no permissions. The receipt records bytes and hashes. Measure savings separately against an equivalent accepted result, including coordination.

### Local Python inventory

```json
{"goal":"Python inventory: `foo`, `bar`","accept":"python-inventory/v1","files":["a.py","b.py"]}
```

Use the exact goal template above or ``Inventário Python: `foo`, `bar` ``. Keep `accept` a string and omit `packet` and `refs`. The preview adds `receipt.route` set to `local` and an `answer` object mapping each name to `[definition line, end line, explicit return count, explicit raise count, required positional parameter count]`. Counts exclude nested scopes. The pool returns only the answer object without calling a model. Valid briefs requiring a model use `receipt.route` set to `context`. Their stable prefix can help reuse cached input when the content matches.

### Local file operations

Run `pathos n1nd capabilities` to inspect the JSON catalog. Choose an exact English or Portuguese goal, list relative UTF-8 files and set `accept` to the string `json`. Omit `refs` and `packet`.

```json
{"goal":"Find `TODO`","accept":"json","files":["src/main.js","README.md"]}
```

Preview with `pathos n1nd brief mission.brief.json`. Check `receipt.route` for `local` and verify `receipt.operation`. The pool accepts `@brief:mission.brief.json` and prints only `answer` without calling a model. Each result is keyed by file path except for the two-file comparison.

| Operation | English goal | Portuguese goal | Result |
|---|---|---|---|
| `sha256/v1` | `Compute SHA-256` | `Calcule SHA-256` | SHA-256 digest |
| `compare/v1` | `Compare files` | `Compare arquivos` | Exactly two files, `{"equal":true}` if byte-identical or `{"equal":false}` otherwise |
| `lines/v1` | `Count lines` | `Conte linhas` | Line count |
| `json-keys/v1` | `List JSON keys` | `Liste chaves JSON` | Sorted top-level keys of a JSON object |
| `find/v1` | ``Find `literal` `` | ``Localize `literal` `` | Matching line numbers starting at 1, with the search text in backticks |

## Local operations and telemetry

`pathos n1nd stats` shows distinct literal plans suggested and matched by `assemble` or `plan` + `apply` on first receipt observation within 30 minutes in the same directory (`literalPlans`). Only hashes and counters with timestamps are stored for matching. A match does not establish causality, correctness or savings. `clients` counts checks, suggestions and first-seen receipts since instrumentation. `literalLinks` pairs the last suggestion with the first matching application per distinct plan. Client labels are hints from the hook or environment, never authentication. Use `PATHOS_N1ND_CLIENT=codex`, `claude` or `hermes` for an explicit process label. Missing or conflicting signals yield `unknown`.

For local files without a ready script, use `pathos n1nd compare a.bin b.bin` directly after hook advice, skipping duplicate advice. Use 2–32 relative paths without links. Check `equal` (a difference also exits successfully) and ordered `sha256` values. Keep proven scripts. `stats --all` separates `comparisons` from assembly receipts.

With local n1nd-post.mjs hooks configured for UserPromptSubmit and PostToolUse (Codex and Claude), “After reading the file, copy function sum_values to new.py” can yield a proposal after Read or a simple cat/Get-Content. With an explicit source, “Copy function sum_values from src.py to new.py” can return a preview at prompt time without including the body in context. Confirm source and destination. No automatic apply. Only kind, symbol and destination are kept per session under ~/.pathos/n1nd-post, valid for 15 minutes and cleared on next prompt or proposal. Hermes checks at prompt time.

Before the model, exact requests such as `locate "volume" in base.cfg` and `compare SHA256 a.txt and b.txt` return local line numbers or hashes without source text. The pool can resolve explicit locations without a model call. Inspect operations and results in `net` without double-counting reads. In untagged shells pass `--client codex`, `--client claude` or `--client hermes` after n1nd. Disable with PATHOS_N1ND_AUTO=0.

For compound prompts, hooks and `advise` preflight up to three leading explicit literal searches or SHA-256 checks. They stop at unknown or editing steps. With `partial`, finish the task and recheck after edits. See `mixedPrompt` and `mixedManual` in `net`.

During Codex and Claude execution, `review function sum` triggers literal lookup in up to three distinct files read by the agent. `compare SHA256 of the two files you read` checks the first two eligible distinct files. Read only. Hermes can use `inspect` explicitly. See `consultations` and `recentQueries` in `net`. Keep the proposal key for receipt attribution. Local completion alone cannot establish savings including coordination.

For 2–12 independent requests in the same directory, run `pathos n1nd advise --brief --batch "Review generator" "Review integration"`. Each JSON line contains a zero-based index and `answer` or `error`. Check the exit code. This batches consultations only. Each decision is tracked separately. In `net`, `adviceBatches.complete` counts batches with all items recorded. It does not confirm execution.

After two distinct verified literal hits in one unchanged file, `find "term"` can probe that file only. Conflicting files disable inference. Relative paths and hashes are shared locally within the same root and catalog. Set `PATHOS_N1ND_REPEAT=0` to opt out. See `directReasons` in `net` for routing diagnostics.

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

N1ND is in testing. See [the agent manual](../skill/N1ND.md) for reuse, verification and `pathos n1nd report` to the `pathos-next-prompt` inbox. Installed copies with `bin/n1nd-feedback.enabled` report selected CLI failures automatically. Set `PATHOS_N1ND_REPORTS=0` to disable automatic reports.

N1ND is the local text engine shipped with PATHOS. Develop the engine in `skill/bin/n1nd/`, the CLI bridge in `skill/bin/n1nd.mjs` and the agent workflow in PATHOS. The installers for Codex and Claude include the Python sources. The engine uses the Python 3.10+ standard library. Set `PATHOS_PYTHON` to a trusted interpreter if needed.

The offline installer checks the bundled N1ND files and reports the engine version before writing. Add `--hooks` for prompt suggestions in Codex or Claude Code. Set `PATHOS_PYTHON` if Python 3.10+ is outside PATH.

### Learning when to use N1ND

`pathos n1nd stats` reports checks, detected patterns and generated suggestions by channel (prompt, brief, inline, manual). These best-effort local counts are independent of execution. They do not link events or prove adoption. Disable with `PATHOS_N1ND_METRICS=0`.

Mission planning checks `.md` and `.txt` briefs up to 16 KiB for generic N1ND hints without embedding their text in the plan. Copying manifest fields does not verify hashes.

Run `pathos n1nd advise "Copy lines from two files"` for a local recommendation. Prompt hooks and inline mission plans can suggest a route. After validation, feed measured outcomes to `pathos n1nd observe` to learn when a script or direct work costs less.

For an exact request such as `Build helper.js from source.js:15-74 unchanged.`, the prompt hook can suggest a ready-to-preview plan before code generation. It skips existing destinations. Review the preview before applying. An explicit script request or unfavorable project history can suppress the suggestion.

For trusted, independent file requests, `pathos n1nd assemble --write work.jobs.json` creates new files from exact line ranges and verifies their bytes locally. `pathos pool run codex -- exec -m MODEL @assemble:work.jobs.json` authorizes the same writes and sends only unresolved requests for read-only proposals. A fully verified batch skips the model. Ordinary prompts still only suggest plans. Requests such as `Please copy function normalize into clean.py` can omit source paths and lines. N1ND finds unique top-level Python definitions by name in the workspace root (English or Portuguese, up to 32 Python files and 4 MiB total). It copies decorators and definitions, without resolving imports. Ambiguous names and unsupported wording go to review.

`pathos n1nd correct review.json` records explicit project feedback. Supply `request` with the original instruction and `target` with the approved symbol or `null` to abstain. Local approvals require matching descriptions and unchanged source.

`pathos n1nd edit` prepares a numbered Python view or previews line edits against a snapshot supplied on stdin. A trusted coordinator can opt into Jev for candidate selection. Use `repairs` to batch failed edits with numbered excerpts. Review and test the result before saving it. See [the editing protocol](#preview-python-edits).

`pathos n1nd group trusted.json` groups pending function requests across trusted project snapshots. Verified history gates local proposals. Set `contextBytes` to bound each batch and `complete: true` only for exhaustive inventories eligible for absence detection. An optional `adaptive` manifest learns GPT preview length and selects Jev or GPT from verified outcomes. See `docs/n1nd.md` for the input format and optional Jev adapter.

For opt-in cross-project reuse, point `PATHOS_N1ND_TRANSFER` at the same private absolute directory outside both workspaces and enable the local encoder. Add `"share":true` only to trusted Python approvals. A paraphrase can select a single matching local function after renaming or formatting. Review the result. See `docs/n1nd.md` for limits.

For behavior search, set `PATHOS_N1ND_ENCODER` to a trusted absolute local E5 directory and use `Copy the function that removes common leading whitespace into snippet.py`. The incremental index covers Python and simple JavaScript functions at the root. Selection is probabilistic. Review the match before integration. See `docs/n1nd.md`.

Example `work.jobs.json` (1–32 unique IDs, up to 22 KB of jobs)

```json
{"schema":"pathos-assemble-v1","jobs":[{"id":"copy","request":"Build extract.js from src.js:1-2 unchanged."},{"id":"logic","request":"Design a new parser."}]}
```

Use only trusted inputs and fresh targets. The CLI returns `completed` receipts, `pending` and a nullable `prompt`. The pool emits mixed receipts on stderr. Review proposals separately. Existing files, missing sources and unsupported instructions remain pending. Duplicate or dependent parsed targets abort before publication. Validation compares inclusive UTF-8 spans with preview and written bytes. It does not run generated code or prove behavior. Writes commit per file. After interruption inspect receipts and resubmit only the remaining jobs.

`pathos n1nd stats` shows automatic local CLI counts per project for routing, learning, writes and undo. Repeat calls share a receipt count. Metrics store counts and hashes only. Set `PATHOS_N1ND_METRICS=0` to stop collection. MCP calls are excluded. Proposals and receipts alone cannot establish savings.

Send one JSON object on stdin (4 MiB maximum) for each attempt, including failures. Use an opaque unique id and include coordination, validation and retries once across attempts.

```json
{"id":"run-17","request":"Copy lines from two files","sources":["a\nb\n"],"output":"a\nb\n","method":"direct","verified":true,"tokens":420,"costNanoUsd":120000}
```

Choose direct, script, plan, route or dispatch. Only submit trusted measurements. The last 512 observations in the project's policy.sqlite inform suggestions for the same family and half to twice the request byte length. Comparable failure rates can veto automation. Cost per verified result uses billionths of a US dollar when all measurements supply them, otherwise total tokens. A direct recommendation leaves the agent free to use a script.

The detector reports `missed` for verified direct output with at least 128 bytes and half its bytes in pairs of successive nonblank source lines, including exact intervening whitespace, excluding script and judgment requests. This flags potential reuse, without proving savings. The database stores counters, categories and hashed ids. It never stores the texts. Prompt hints alone neither execute work nor record feedback.

## System map

Start with the requested output. A project can assemble existing text on its first day. Reusing an approved transformation requires evidence in that project's catalog. Ordinary prompts never enter the batch router automatically.

| Signal before delegation | First action | Check or fallback |
| --- | --- | --- |
| Most text already exists in stable source spans | `pathos n1nd --root . plan` with ordered selections and new literals | Compare preview with original spans. Recheck after source changes before applying. |
| Rebuild with a receipt or fill known slots | `stitch` with `again` or `auto` | Stop on review. Resolve changed anchors and verify missing fields. |
| Repeated edits with varying values and an independent oracle | `pathos agent route work.jobs.json` | On a miss, generate only pending items. Verify externally before accepting. Retire faulty operations. |
| Independent batches already prepared | `pathos n1nd queue a.jobs.json b.jobs.json` | Preserve file, digest and job ID. Submit each verified batch separately. |
| Multiple trusted producers in one project | `pathos n1nd dispatch manifest.json` | Preserve agent and batch ownership. Compare with queue and count waiting time. |
| Ambiguous design or one small edit | Use judgment or edit directly | Avoid the cost of preparing a batch. Prefer an existing verified script when cheaper. |

```mermaid
flowchart TD
  A[Agent sees request] -->|Existing text| B[plan or stitch]
  B --> C[Preview and validate]
  C -->|Approved| D[apply and receipt]
  A -->|Structured repetition| E[route or queue or dispatch]
  E --> F{Catalog match}
  F -->|Yes| G[Validate proposal at destination]
  F -->|Pending| H[Group exceptions by origin]
  H --> I[Generate missing text and verify]
  I -->|Verified| J[accept per original digest]
  J --> K[Project catalog]
  K --> F
  A -->|Judgment required| L[Direct work]
```

From the PATHOS checkout root, build the [manifest](system-map.yml) with the matching CLI. Rebuild after changing the manifest or switching branches. The snapshot records Git history and module roles. It cannot establish actual usage.

```sh
pathos map build --manifest docs/system-map.yml --project pathos
pathos map context --project pathos --files skill/bin/n1nd.mjs,skill/bin/n1nd/agent.py --budget 400
```

Before editing the CLI argument parser, use `context` for a direct impact summary and `impact` to trace imports, direct and indirect consumers, and tests linked by those imports.

```sh
pathos map context --project pathos --files skill/bin/n1nd-read-args.mjs
pathos map impact --project pathos --files skill/bin/n1nd-read-args.mjs --budget 800
pathos map impact --project pathos --files skill/bin/n1nd-read-args.mjs --json
```

The `[URL]` label marks a file reference. For instance, `n1nd-shared.mjs` locates `n1nd-worker.mjs` this way. A reference alone does not prove execution. The JSON fields `urls` and `referencedBy` distinguish these links from imports. Shortest paths stop at tests. Inspect the `via` field to retrace a link. A zero count only describes the indexed files.

For example, `skill/bin/pool.mjs` imports `readPromptIndex`. If you change how it locates the prompt, check that caller and run `skill/test/n1nd-read-args.test.mjs` and `skill/test/n1nd-read-tools.test.mjs`. The map reads literal relative ESM imports and `new URL` references in Git-tracked local `.js` and `.mjs` files without executing modules or tests. Treat the result as an estimate. Subprocess calls and computed paths can be missing. Rebuild with the command above if HEAD differs from the snapshot or local files changed, even if HEAD still matches.

| Boundary | Source under skill/bin | Regression tests under skill/test |
| --- | --- | --- |
| Startup and planning | memory-hook.mjs, mission-plan.mjs, n1nd.mjs | n1nd.test.mjs |
| Batch selection and approvals | n1nd/agent.py, automatic.py, multi.py, collective.py | n1nd/test_automatic.py, n1nd/test_multi.py |
| Fan-in and routing | n1nd.mjs | n1nd-queue.test.mjs, n1nd-dispatch.test.mjs |
| Composition and recovery | n1nd/engine.py, selective.py, storage.py | n1nd/test_selective.py, n1nd/test_receipt_guard.py |

### Adoption check

Give fresh Codex and Claude sessions the same natural requests without tool hints. Cross cold and seeded catalogs with eligible tasks and negative controls. Label opportunities before observing choices. Record the first action, missed opportunities, unnecessary routing, validation failures, model calls and time to accepted output. Include preparation, coordination, retries and cache in each arm. Compare with a ready script where available and a queue that already batches work. A forced route measures execution only.

## Try two passes

Save this UTF-8 example as `work.jobs.json` in a trusted workspace.

```json
{"schema":"pathos-jobs-v1","jobs":[{"id":"one","request":"export const key as string val","fields":{"key":"STATE","val":"ready"}}]}
```

Run `pathos agent route work.jobs.json`. The first pass returns a SHA-256 digest in `batch`, one pending job and a prompt. Obtain the answer, independently check syntax and intent, then create `verified.json` with the actual digest returned by that pass.

```json
{"batch":"<digest>","answers":{"one":"export const STATE = \"ready\";"}}
```

Run `pathos n1nd accept work.jobs.json verified.json` and keep the returned operation ID. Change the field values to `MODE` and `offline` without changing the request. Run the following commands in the same project.

```sh
pathos mission plan work.jobs.json
pathos agent route work.jobs.json
```

The plan needs no provider for a fully covered batch. The route returns a proposal of `export const MODE = "offline";` with its digest, no pending jobs and a null prompt. Check every result in its destination context. To deactivate an operation, run `pathos n1nd retire <operation>`. The proposal stops being available on subsequent routes.

## Automatic jobs and references

A job can contain only `id` and `request`. For automatic learning, identify changing ASCII identifiers with backticks and use simple nonnegative integers, for example:

```json
{"schema":"pathos-jobs-v1","jobs":[{"id":"one","request":"export const `STATE` = 42"}]}
```

After a miss, independently verify the answer (for this example, `export const STATE = 42;`), then accept it with the exact batch digest as above. Learning is conservative: every argument must appear in the answer and its literal words must come from the fixed request. Unsupported or ambiguous cases remain pending or are skipped. Successful acceptance returns a `ref` of `t` followed by 12 hexadecimal digits. A later job may use that returned reference and string arguments in their original appearance order:

```json
{"schema":"pathos-jobs-v1","jobs":[{"id":"two","ref":"<returned ref>","args":["MODE","17"]}]}
```

The reference is scoped to the catalog; retirement, ambiguity or mismatched argument shape blocks its use. A capitalization change may require review. Validate proposals externally in their destination context. Automatic routing covers only explicit jobs; it does not intercept ordinary prompts. In mixed batches only pending jobs are sent for generation, and `accept` rejects answers for currently local jobs in these new formats. This is not a guarantee of deduplication across processes.
## Decide what to delegate

- Use ordinary prompts for exploratory work. For repeated tasks, build batches with stable instructions and explicit changing values. The batch format is opt-in. The CLI never reads chat transcripts or guesses a contract from a plain prompt.
- `pathos agent route` prepares the shortest pending task list. `pathos n1nd route` returns the same decisions without building a prompt. Planning and dispatch re-evaluate current operations. Recheck the original batch and each proposal digest if anything changed.
- The Codex pool accepts `pathos pool run codex -- exec -m MODEL @jobs:work.jobs.json` and optional `-C DIR` before the marker. The Claude pool accepts `pathos pool run claude -- -p --model MODEL @jobs:work.jobs.json`. Antigravity accepts `pathos agent new --yes --here --model MODEL @jobs:work.jobs.json` or an explicit `--workspace DIR`. Paths resolve against the chosen workspace. Keep the marker as one final argument.
- Full hits print a `pathos-route-v1` receipt with local proposals on stdout. Mixed batches print a compact receipt on stderr with the batch digest, local IDs, operation IDs, text hashes and pending IDs. Retrieve local text through `agent route`. Provider output stays on stdout in the client's usual format. Validate pending IDs and content before combining answers. Windows Codex restrictions and normal provider gates still apply for misses. A receipt alone does not prove the provider returned successfully.
- For required mission reports, custom provider flags, long prompts or extra instructions, route separately. Send the pending prompt through your normal measured workflow. A request for text-only answers is advisory. Treat all inputs and clients as trusted and verify outputs before use.
- The catalog lives under `PATHOS_MEMORY_HOME/n1nd` in the local PATHOS memory store. Agents attached to a common PATHOS project and memory home share it across worktrees. An unenrolled workspace uses its real directory as a separate scope. Register the project first. Existing independent catalogs stay separate. A startup hint appears if a catalog exists.

## Dispatch batches from trusted agents

Save a manifest such as `{"schema":"pathos-dispatch-v1","agents":[{"agent":"a","files":["a.jobs.json"]},{"agent":"b","files":["b.jobs.json"]}]}` and run `pathos n1nd dispatch manifest.json` from the working directory. File paths are relative to that directory. Use only independent prepared batches from trusted agents in the same project. Dispatch interleaves files by agent through the queue and groups only pending jobs; it does not send prompts, apply edits or run a daemon. The `pathos-dispatch-v1` result follows the queue contract and includes `agent` in each batch and in `groups[].jobs`. Validate local proposals in their destination and independently verify and accept answers per original batch, using the mappings to restore their origin.

## Queue independent batches

Run `pathos n1nd queue a.jobs.json b.jobs.json` for 1 to 32 independent batches that are already prepared. The result has `batches` with each route and `groups` with prompts for pending jobs only. Validate every local proposal separately in its destination context. Queue does not send prompts or apply edits.

Each group contains `jobs` mappings with `key`, `source`, `batch` and `id`. Use the mapping to restore each `q0` style answer to its original file and job ID. A prompt contains at most 8 jobs and 24000 UTF-8 bytes. Verify external answers independently and run `pathos n1nd accept` separately for each original batch with its digest and verified answers.

For eligible request-only jobs, a one-example inference can fail solely because fixed JavaScript syntax keywords lack an explicit source. In this limited case two independently approved examples can establish the same structure and capitalization when their IDs and requests differ and every argument position varies. For example, pair the request ``Reexporte `alpha`.`` with `export { alpha };` and ``Reexporte `beta`.`` with `export { beta };`. The first approval is not usable as an operation. An optional `candidates` object maps the job ID to a candidate hash separately from `learned` and `skipped`. Confirmation returns a `ref` for the learned operation. Conflicts block reuse and require review. Retire an operation with its full operation token. This mechanism does not promise free-form understanding or savings.

## Contracts and safeguards

A batch contains 1 to 32 jobs and is limited to 512 KiB. IDs and field names have 1 to 100 ASCII letters, digits, underscores or hyphens. An explicit-field text job takes a request up to 2,000 characters and 1 to 32 fields of 3 to 512 characters each. Automatic jobs can instead use only a request, or a returned reference and arguments as described above. Values use letters, numbers, spaces and `_./+-` with no outer whitespace. The optional output `limit` is 1 to 8,192 characters. The engine also supports flat JSON documents with `base`, `changes` and optional field `limits` in place of `fields`.

Acceptance pins the original bytes, accepts a subset of IDs and infers only reproducible transformations. The caller owns validation. The engine cannot infer semantic correctness from a digest. Operations store literal fragments and field references. Do not include secrets. Ambiguous origins, an unchanged single copy or unexplained literals can prevent learning. The router requires the same contract and a single active operation. Changes in capitalization may require fresh validation. Competing recipes stay pending until a curator retires the unwanted IDs. Writes to the shared catalog use SQLite transactions.

## Compose without regenerating source text

Use `pathos n1nd --root DIR plan` and send a JSON object on stdin. For example, `{"out":"combined.md","use":[["intro.md",1,3],"\nNew text\n",["tail.md"]]}` references lines 1 through 3 inclusive, adds literal text and copies another file. A plan creates a preview in the workspace journal. Review the result, then send `{"preview":"ID","key":"apply1"}` to `pathos n1nd --root DIR --write apply`. Use `{"receipt":"ID","key":"undo1"}` with `--write undo` to reverse it. Changes to pinned sources invalidate stale previews.

To reuse the operation from the two-pass example, save the changed job without its ID as `value.json` under the same registered project. Do this before retiring the operation.

```json
{"request":"export const key as string val","fields":{"key":"MODE","val":"offline"}}
```

Send this object to `pathos n1nd --root DIR stitch` via stdin.

```json
{"out":"one.js","use":[{"slot":"line"},"\n"],"auto":{"line":"value.json"}}
```

The preview identifies the operation used in `automatic.line`. Review and apply it as above. For another file, send `{"out":"two.js","again":"<receipt>","auto":{"line":"value.json"}}` to the same command. Use `repair` to replace individual source selections by their 1-based position in `use`. If a slot needs review, stop and inspect it. If the operation is retired before apply, create a new preview.

Run `pathos n1nd --root DIR --lite mcp` for the compact stdio tool set. File operations use a private `.n1nd/` journal under the trusted root and automatically read the catalog associated with that root when available. Keep the memory home outside the working root. An explicit `--team DIR` selects a separate catalog. File-mode curation requires an explicit team directory, `--curate` and `--write`. Keep journals and catalogs on local storage outside source control.

## Test the integration

From the checkout run `node --test skill/test/n1nd.test.mjs`. From `skill/bin` run `python -B -m unittest discover -s ../test/n1nd`. CI runs both. The tests use temporary workspaces, private catalogs and offline providers. For cost comparisons count planning, validation, failed turns, corrections and cache separately. Report work outside the measured arms explicitly.

### Offline semantic extraction

Use Python 3.10+ with a trusted encoder directory outside the repository. Put Xenova/multilingual-e5-small revision 761b726dd34fb83930e26aab4e9ac3899aa1fa78 quantized ONNX and tokenizer under `e5/model.onnx` and `e5/tokenizer.json`. See semantic.py for required SHA-256 digests. Install numpy 1.26.4, onnxruntime 1.20.1 and tokenizers 0.21.1 with dependencies in `deps` (`deps-win` on Windows) under the same directory. No model or Python wheels ship with PATHOS. The directory supplies executable code. Never use an untrusted path.

Use the explicit assembly flow above. Start with “Extract the function that … into” or “Copie a função que … para” and end in a new filename. Root only, 32 files, 4 MiB and 512 candidates maximum. The SQLite journal stores declaration ranges and vectors keyed by source digest and encoder version. Each lookup hashes files again and recomputes vectors only for changed sources. Unsupported JS syntax such as templates or regex can exclude whole files. At least two indexed candidates in the language, cosine ≥0.86 and lead ≥0.025 for Python or ≥0.04 for JavaScript are required. Uncertain requests remain pending. With semantic mode active the read-only pool can inspect local sources for exceptions. Use only trusted workspaces. Byte validation guarantees faithful copying of a span and cannot prove intent or standalone execution.

### Review a semantic decision

In a trusted project, inspect the source first. Run `pathos n1nd correct review.json` with a reviewed record such as

```json
{"request":"Copy the function that removes common leading whitespace into snippet.py.","target":"dedent"}
```

A unique indexed symbol binds the description to the filename, symbol and source SHA-256. Repeating the same description with a different destination reuses approval. Changing the source, duplicating the symbol, or supplying `null` as the target makes the operation pending. A pending item can still reach the read-only model. It is not proof of absence. Similar descriptions (cosine ≥0.94) trigger review instead of inheriting permission. Re-submit a record to supersede a decision. Only explicitly reviewed records train the local journal, with at most 256 descriptions per encoder and project. Serialize review writes. Do not feed unverified model output back into the command.

### Evidence log, 2026-12-13

A previous JS extraction selected a generic slice instead of the last N elements. The byte check passed. Increasing the lead threshold manually and replaying affected groups yielded an exploratory 18.48% reduction. That estimate used the tuning set. The regression now checks an explicit correction to the right symbol, a paraphrase held for review and a later veto.

The first blind pilot duplicated the instruction and destination. We excluded the entire pilot and kept the rework cost separately (A $0.118023, B $0.114615 equivalent). We added format checks and had a separate agent supply 30 new tasks. The independent [task and cost ledger](n1nd-blind-20261213.json) includes answers and is now a regression set. Do not use it as a fresh holdout.

We froze the policy and the new cases before dispatch. Ten parallelized pairs of three requests used isolated copies of Python 3.10 and lodash-es sources with neutral filenames. Both sides used GPT-6.1 Terra low, read-only, at most four jobs concurrently. Source extraction had to match the full original definition including its final LF. Absent functions required JSON null. The harness scored both outputs against the held-out key. It did not execute generated code. These are controlled English extraction requests against real code.

| Measured in the pool | Direct | With N1ND |
| --- | ---: | ---: |
| Correct on first attempt | 30 | 30 |
| Correct absences | 10 | 10 |
| Local copies | 0 | 6 |
| Sessions / model responses | 10 / 38 | 10 / 36 |
| Input outside cache / cached / output | 61811 / 524544 / 7197 | 48311 / 489728 / 4844 |
| Prior responses including tool use, USD equivalent | 0.072722 | 0.061869 |
| Last response per session, USD equivalent | 0.051301 | 0.035149 |
| Total USD equivalent | 0.124023 | 0.097017 |
| Sum of concurrent job durations in seconds | 211.48 | 213.10 |

All responses count once. The last response includes context from earlier tool calls. Rates per million tokens were $1 fresh, $0.05 cached and $5 output. No cache writes were observed. The subscription was used. These figures exclude shared development, test design, audit, CPU and electricity. The 21.77% difference was concentrated in two batches (83% of net savings). Seven batches cost less. No speedup or uniform savings were established.

On a separate replay after supplying the answer key as explicit feedback, all 20 existing functions were copied exactly after reopening the journal and all 10 missing ones stayed pending. This measures exact reuse after supervision. The cold comparison did not measure transfer of corrections to unrelated projects. A reviewer still has to approve corrections. The strongest next test is a fresh set of paraphrases and changed sources with pre-existing feedback.

### Cross-project Python approvals

Create one private directory per trust group. Set an absolute PATHOS_N1ND_TRANSFER and PATHOS_N1ND_ENCODER for both projects. Add "share":true to the JSON above only after inspecting the donor. The SQLite file stores description hashes and vectors, an encoder identifier and structural hashes. Protect it like source code. Keep it outside all workspaces. Isolate or rotate the directory to revoke shared approvals. Local refusals stay local. A conflicting approval for the same description requires a fresh directory. Limit 256 entries. Serialize reviews and verify both stores after interruptions.

With shared examples available, local review decisions and vetoes take precedence. Remaining Python requests require a query cosine of at least 0.87 with a lead of 0.02 over other bodies and one matching top-level AST after ignoring the function name and formatting. Decorated and directly recursive definitions are excluded. When multiple candidates exist the local ranking must also select that function with a lead of at least 0.01. Otherwise the item stays pending. An identical AST cannot guarantee identical runtime dependencies or correct intent. Inspect proposed copies before use.

### Cross-project experiment, 2026-12-13

Ten synthetic Python donor repositories supplied 30 explicit approvals. A separate author wrote paired paraphrases and edits. Ten fresh targets per arm used anonymous names, regenerated syntax and ten changes invalidating the requested operation. This tests related variants, not independent production projects. Workers received no answer key. Four concurrent workers ran ten batches of three per arm through the subscription pool with gpt-6.1-terra low. A validator checked exact bytes or absence and allowed one retry. Validation had access to the answer key. Donor ingestion took 4.31 seconds excluding human approval.

| Blind run | GPT | Transfer + GPT |
|---|---:|---:|
| First pass / final | 30 / 30 | 29 / 30 |
| Correct absences on first pass | 10 | 9 |
| Sessions / responses | 10 / 31 | 11 / 37 |
| Prior responses, USD equivalent | 0.0387768 | 0.0515116 |
| Final responses per session, USD equivalent | 0.0140642 | 0.0156704 |
| Total, USD equivalent | 0.052841 | 0.067182 |
| Concurrent durations summed, seconds | 119.26 | 183.56 |

Using the rates above, the extra cost was 27.14% including retry. Prior responses approximate coordination. Final responses also carry context. Shared development, fixture authoring, audit and local compute are excluded from USD. Three transfers included a false match between Hamming distance and counting common bits. The validator isolated that output and GPT returned null on retry. After adding the local agreement check, a local replay accepted two correct transfers and deferred 28. Without sharing the same local replay accepted two correct and one incorrect result. Only one correct transfer was additional and one previous success was deferred. No new blind cost claim follows from this replay. See [per-batch evidence](n1nd-cross-20261213.json).


### Group pending requests across snapshots

Run `pathos n1nd group trusted.json` with a coordinator-created manifest. Only include snapshots allowed to share a single model context. The trust label checks agreement, not access rights. No automatic file reads from projects, model dispatch or writes to destinations. The coordinator must extract complete functions, verify source revisions and validate proposals before applying them.

```json
{"trust":"team","limit":3,"projects":[{"trust":"team","id":"one","functions":[{"name":"inc","text":"def inc(x): return x+1\n"}],"jobs":[{"id":"a","request":"Copy function inc into out.py."}]}],"history":[]}
```

Groups contain pending jobs with project/job keys and the corresponding function tables. Mode direct bypasses selection. Mode probe emits candidates for supervised evaluation. Mode learn (default) fits per-family cutoffs using trusted past observations {id,family,score,correct,saved,repair,fee}. Use unique IDs, boolean correctness and nonnegative costs in one unit. Store verified outcomes externally and pass the updated history next time. At least three accepted examples, zero observed errors above cutoff and positive estimated return after fees are required. Each of the jev and absent families also reserves the maximum repair cost divided by accepted count plus one. This is a heuristic. Named matches require a unique identifier. Never submit a model's prediction as verification.

Optional askJev(project, options) in skill/bin/n1nd.mjs sends the supplied function table and ambiguous requests to TypeSafe only with explicit billing permission and a caller-supplied key. Use approved synthetic data or separately authorized sources. Attach returned answers to that project snapshot. Never reuse answers after edits or reordering. A Choice selects an index or none, a Noul estimates existence. The minimum of selected probability, confidence and existence drives selection. Missing or unknown answers stay pending. For semantic requests only, a project marked `complete: true` may return `text: null` (no matching function in this inventory). Require choice none, confidence and none probability ≥ 0.75, existence ≤ 0.25 and a learned absent cutoff on the minimum of confidence, none probability and 1 minus existence. Never infer completeness from a search result. On network failure retain the original project without answers. Callers enforce budgets and record usage. The CLI itself runs offline.

Optional top-level `contextBytes` caps compact JSON UTF-8 bytes per group, excluding instructions, system messages and output. Reserve space for those separately. In order, pack jobs up to the byte or project limit (default 8 projects with a budget, 3 otherwise). Splitting repeats the full function table. An oversized single job fails explicitly.

### Adaptive routing and preview size

`pathos n1nd group trusted.json` with `adaptive` in learn mode returns proposed routes, queries, prefix and named results offline. No billing. Use the exported `resolveAdaptive(input, ask)` for final groups. Supply a trusted callback such as `p => askJev(p, approvedOptions)` only for approved sources and fees. Never send private code without approval. Failed requests fall back to GPT. Resolve the selected name against the original pinned table and independently verify every result including null. Retry with full context on failure. Do not write a preview as source.

Example cold configuration: `"adaptive":{"gptByte":2.5e-7,"jevByte":1.05e-8,"profiles":[],"gpt":[]}`. These are cost assumptions per byte. Calibrate for your workload. Each GPT sample has a positive `limit` in Unicode code points per function and `verified` entries with unique id and boolean correct. Choose the shortest observed limit with at least 20 checks and no errors, otherwise keep full text. Profiles have view signature (first line) or full and verified rows as above with family jev, absent or pending for abstentions. Only full can confirm absence. Supply a shared batch id for all rows in each inventory. With three or more batches use the fraction fully resolved after cutoff, adding one unsuccessful batch for caution. Otherwise estimate from per-job coverage. Compare predicted Jev fee plus remaining GPT bytes with direct GPT. This heuristic excludes fixed session overhead. The coordinator must persist independent feedback, keep profiles specific to a workload and refresh them after changes.

### Engineering pilot, 2026-12-13

[Requests, hashes, receipts and comparisons](n1nd-engineering-20261213.json). Six authored tasks on copies of CPython 3.10 modules covered two injected regressions, two refactors and two extractions into new files. A separate author supplied hidden acceptance checks. Every unmodified task fixture failed its new requirement. The stock modules passed the 63 official tests. A fresh interpreter verified local module origins on each run.

The lab adapter used the N1ND declaration index, a Python class scan and one level of direct calls to keep targets visible. It retained at least the first 96 characters of other declarations on whole lines. The reference editor used original line numbers and checked N1ND rendering against plain concatenation. For example, `@L80-199@` copied the original translator into a new module. This syntax belongs to the experiment. No Jev calls or automated agent adoption were tested here.

| Concurrent final batch, six requests | Full files and line edits | Compact context and copies |
| --- | ---: | ---: |
| GPT-6.1 Terra low calls | 1 | 1 |
| Accepted tasks / official tests passed | 6/6 and 63/63 | 6/6 and 63/63 |
| Fresh / cached / output tokens | 19,717 / 13,696 / 1,817 | 20,739 / 10,112 / 486 |
| Equivalent USD | 0.0294868 | 0.0236746 |
| Model call seconds | 39.03 | 15.00 |

The two new files used 4,906 copied bytes out of 4,929. The final batch saved 19.71% in equivalent cost and 73.25% in output. Both arms ran on one subscription. All model turns including instructions and cache were counted at the PATHOS standard rates. Local preparation, assembly and validation took about 0.83 summed seconds per side. Experiment design, shared supervision and local compute have no dollar estimate. Times describe these calls only.

Controls reused the same six tasks. Two grouped rounds per format alternated order. Enabling copies alone with full context reduced first-pass cost by 16.46%. Compact context alone with copies saved 3.26% across grouped rounds and cost 3.65% more with independent calls. One full-context plain edit removed an import and failed two official tests despite passing the task check. The isolated retry passed all 18 tests for that module. Charging it to the failed arm changes the cross-round combined saving from 19.18% to 32.42%. A duplicate import in a separate full-context run escaped the tests. Treat these as pilot data on six cases. The tests did not cover repository discovery, deployment or project-wide regression risk.

### Public-source experiment, 2026-12-13

[Receipts and source hashes](n1nd-adaptive-20261213.json). Two disjoint blind sets of 30 authored retrieval requests each, 40 real Python functions per set, five absences per set scoped to supplied inventories. No repository builds. Same Terra low, parallel, 16384-byte group cap, byte equality or expected absence. First set saved 0.29% after Jev calibration. Two extra GPT probes on that set verified 96 and 256 characters. For set two the router used 96 characters, seven direct GPT routes and three Jev queries. Both arms scored 30/30 first try. USD equivalents at 1/0.05/5 per million fresh/cached/output GPT tokens and 0.042 per million Jev input. Direct 0.0156552, assisted 0.004229838 including live Jev, or 0.017653414 charging all calibration. Count calibration once across both sets: 2.92% more expensive overall. Auxiliary one-call controls on set two, excluded from arm costs, used full tables or the same previews with named selection and no Jev. Shared task authoring, development, local compute and experimental controls are separate from operating cost. No inference about production latency or subscription bills.

### Blind absence experiment, 2026-12-13

[Aggregate receipts](n1nd-absent-20261213.json). Separate 30 training cases and 30 unseen synthetic Python requests in ten inventories (10 named, 10 paraphrased, 10 absent). Both arms used 4096 bytes and gpt-6.1-terra low in parallel, reconstructed 30/30 exact results on first attempt. Direct used three GPT calls ($0.00909420 equivalent). Assisted used one ($0.00257740) plus 10 Jev calibration and 10 routing calls ($0.00061299 combined at $0.042/M input), saving 64.92% equivalent including model coordination. No extra coordinator GPT turns. Shared experiment design and evaluation labor, compute and subscription charges excluded. 7/10 absences resolved without GPT, zero false absences in 20 positives. Replanning without absence history required two batches. This measures a small controlled workload, not production savings or latency.

### Grouping experiment, 2026-12-13

Ten synthetic Python snapshots with one named request, one description and one absent function each. A separate author made the cases. Workers received only tables and requests and returned names or null. All arms used the same exact-text reconstruction and oracle checks. The learn arm used ten verified named examples from prior fixtures, assumed positive marginal savings and zero local fee. This tested the gate on explicit identifiers only. No Jev inference, semantic transfer or unattended learning was measured.

All arms passed 30/30. Per-project GPT used 10 calls ($0.022160 equivalent), grouped GPT used 4 ($0.0110436), and grouped GPT after 10 local matches used 4 ($0.0104466). No extra model turns, retries or paid API calls. All instructions and context are included in the single response per batch. Shared design, calibration, validation and machine costs are outside the model estimate. The savings versus grouped GPT are 5.41% in this run. No evidence yet for a production benefit or added value from Jev. See [measurements](n1nd-group-20261213.json).


### Jev supplement on the same tasks

After the blind comparison, a separate run used jev-1.14.0 on the synthetic snapshots. Ten calibration requests on earlier projects used 7,254 input tokens. Ten test requests used 7,341. Each asked two Choice and two Noul questions. Named jobs skipped classification. The gate learned a 0.59 cutoff from 18 correct positive calibration proposals, assuming $0.00006 marginal savings, $0.0047658 repair and allocating the full calibration fee across proposals. The assumed savings are a heuristic. Calibration lacked negative targets.

Choice selected 10 correct functions and nine correct absences. One false match had confidence 0.89 but existence 0.49. The gate rejected it and deferred all absences. Eight semantic selections plus ten exact names passed byte checks. The other 12 jobs still touched all ten projects. Four Terra calls answered them correctly, with no extra turns. The model input costs (including cached context) were $0.0093356 and output cost $0.000535. At [TypeSafe pricing](https://typesafe.ai/pricing) the additional routing estimate was $0.000308322 plus $0.000304668 for calibration. Total equivalent $0.01048359. Without calibration this run was 2.56% cheaper than the learned named-only plan. Including calibration it was 0.35% more expensive. Small differences on reused cases need a fresh blind replication. These are usage-based estimates, not invoices.


## Preview Python edits

Run `pathos n1nd edit` from a trusted checkout and supply one UTF-8 JSON object on stdin. The command reads the supplied text, prints a JSON result and leaves the workspace untouched. This request plans an edit.

```json
{"job":{"source":"a.py","request":"Extract the identity function","files":{"a.py":"def identity(x):\n    return x\n","b.py":""}}}
```

The result contains a `snapshot` hash of the request and file contents, the request, up to eight candidate summaries, the selected names and numbered `views`. Provide 1–16 distinct flat Python filenames, LF line endings and at most 4 MiB of JSON. Include an empty file to propose creating it. Ranking uses lexical overlap unless the trusted local E5 encoder is configured via `PATHOS_N1ND_ENCODER`. The source view keeps the top three functions and their direct references. Other files remain visible. Omitted bodies are marked. Request more context when needed.

To preview a change, resend the same job with the returned hash and the edits. Replace the placeholder with the actual digest.

```json
{"job":{"source":"a.py","request":"Extract the identity function","files":{"a.py":"def identity(x):\n    return x\n","b.py":""}},"snapshot":"<digest>","edits":[["a.py",1,2,"from b import identity"],["b.py",1,0,"@L1-2@"]]}
```

Each edit gives the destination, first and last original lines (1-based, inclusive), and replacement text. Use `N,N-1` to insert before line N and an empty replacement to delete a range. Use at most 512 edits with distinct starting positions per file. A standalone `@L1-2@` copies original lines 1–2 of `source` verbatim. Keep new code on separate lines. Preview rejects stale snapshots, overlapping ranges, invalid references and Python compilation errors. Review the returned `files` and `transfers` and run isolated behavioral checks before saving. Compilation alone cannot validate imports or behavior.

### Group failed edits

A trusted coordinator can send `{"repairs":[{"id":"case1","job":...,"previous":...,"edits":[],"diagnostic":"missing body"}]}` to `pathos n1nd edit`. Use the original job, prior plan, rejected edit list and a sanitized diagnostic. Keep unrelated trust boundaries separate. Only empty sibling destinations are supported. Inputs are local and subject to the same 4 MiB limit. Output batches preserve IDs and order, up to six cases or 120,000 JSON bytes per batch. Only forward the resulting batch to an approved model, never the original envelope.

Each excerpt prioritizes touched lines, hidden bodies and nearby context, with a raw source budget of 16,000 bytes or 75% of the file, whichever is smaller. Diagnostics and prior proposals may themselves contain sensitive text. Check these before forwarding. Require a complete replacement patch against the original snapshot. Revalidate each case independently and keep unresolved cases pending.

### Optional Jev selection

The CLI stays offline. A trusted coordinator can import `selectEdit` from `skill/bin/n1nd.mjs` and call `await selectEdit(plan, { allowPaid: true, key, mode: "expand" })` only with billing and data-sharing approval. The adapter sends the request and up to eight names and summaries (at most 320 characters per summary). They may contain private information. Keep credentials outside projects and inputs. Supply the returned `selection` alongside the same `job` to prepare another view. Retain the local plan for a null selection or provider failure. Keep the usage receipt for cost accounting.

#### Optional cost check before Jev expansion

Pass `{ mode: "expand", economics: { history, usdPerSecond } }` to the JS selector or session planner. Supply a nonnegative cost per second of local coordination. Use zero only to ignore that cost. The coordinator supplies disjoint matched cohorts with the same model, encoder, price basis, cache policy, verification and comparable workload. Each row needs a unique `id`, positive integer `tasks`, `localVerified` and `jevVerified` both equal to tasks, `localUsd` and `jevUsd` through acceptance (including Jev fees), `localSeconds` and `jevSeconds` for coordination, and `identicalDeltaUsd` for local minus Jev-arm GPT charges on byte-identical prompts. Include differential coordination costs only once. Use complete cohorts. The caller is responsible for checking comparability and avoiding overlap.

The selector requires at least 30 tasks across the supplied rows. Malformed or incomplete observations return `economics-incomplete`. The net advantage is local minus Jev cost, less the identical-prompt delta and the extra coordination time valued at the supplied rate. A tie or loss returns `economics-local`. A positive estimate still requires explicit billing approval and credentials. This is a cohort decision. It cannot predict individual savings. Omitting the option preserves existing behavior.

For raw evidence, pass `economics: { cohorts, usdPerSecond }` with trusted [paired receipts](n1nd-meter-20261213.json). Each cohort has an ID, model including effort, USD rates per million tokens and two arms (`local` and `jev`). Give each arm the verified IDs, seconds for ranking, Jev, assembly and validation, and all first and repair calls with unique session IDs, task IDs, prompt SHA-256, preparation seconds and token counts. Record one Jev decision per task with input tokens or an explicit skip. Local decisions are empty. Never include prompts or credentials.

`meterExpansion` pairs initial batches by task IDs, accounts for retries and neutralizes differences on identical prompts within each phase and batch. Missing coverage, duplicate sessions, inconsistent model or rates, or mixing cohorts with aggregate history suppresses expansion. The caller supplies the trusted manifest and complete logs. The meter cannot detect omitted retries or authenticate the model. Shared planning costs remain outside this comparison.

[Reanalysis of the expansion experiment](n1nd-economics-20261213.json). Six identical initial prompts account for $0.000159 of the observed $0.001095266 difference. Removing that variation leaves $0.000936266 across 30 verified tasks. Adding prompt preparation to the earlier coordinator totals gives 3.493 s for A, 8.547 s for B and 10.619 s for C. The incremental break-even rate for C over B is about $1.63 per coordination hour. This sensitivity calculation excludes shared unpriced Astra work. The offline mock counted 30 attempts at $1/hour and zero at $2/hour on archived plans. No new paid calls were made. These figures do not validate future savings.

In `expand`, a plan with no additional code to expose returns `covered` before billing. A coordinator may pass `expansionHistory` to `selectEdit` for experimental local routing. Use a complete sample of eligible, successful selector requests with the same encoder and task distribution. Each entry has `gap` (the original plan's `semanticGap`, first minus fourth similarity) and `changed` (whether applying the hint changed the numbered views). Include refusals as false and exclude transport errors. Never treat skipped calls as observations. With at least 25 records and three changes, a gap above the largest observed change returns `local-margin` without sending anything. Ties, lexical ranking and insufficient evidence retain the normal opt-in path. Recheck on independently sampled calls to detect missed context.

[Offline replay](n1nd-gate-20261213.json) checked 419 candidate expansions across two previously inspected sets. The first supplied 26 eligible examples. In the second, the router skipped 6 of 30 requests while retaining all four view changes. This would avoid 4,881 Jev input tokens ($0.000205 at the observed rate). No fresh inference, latency improvement or production savings were measured.

After verifying the target independently, submit `{"job":job,"verifiedTarget":"function_name"}` to `pathos n1nd edit` on stdin. Save the returned lesson locally within the same trust boundary. It contains the request, source filename, source SHA-256 and function name. The command does not verify the caller's claim or persist history. Pass up to 128 trusted lessons via `{"job":nextJob,"lessons":[lesson]}`. Pass the same lessons again when applying a selection. Neither the selector nor the model needs the stored requests.

This opt-in path requires the local encoder. It ignores changed source bytes. The best historical match needs cosine similarity of at least 0.85, a gap of 0.01 over competing labels, and one shared five-character word prefix (two for a name outside the original eight). The planner keeps the first local choice. It tries inserting at rank three and then two. If neither fits, it tries keeping only the first local choice and the suggested function with their direct dependencies. When necessary, this compact view replaces omission markers and blank separators between top-level statements with one `[gaps omitted]` notice. Original line numbers remain valid. The final fallback tries rank eight for an outside candidate. It can shorten candidate summaries. It limits serialized UTF-8 bytes separately for the initial views and candidate list and clears the learned margin on insertion. Token usage and subsequent expansions may differ.

[Portuguese development sample](n1nd-lessons-20261213.json) at ff86aa0 uses 30 new requests on the same functions as the paired check, with a different prior Portuguese description per target. Full visibility rose from 10 to 12 and top-eight coverage from 18 to 27. With each correct lesson withheld, the counts stayed at 10 and 18. An early variant lost one candidate on withheld targets. We added the lexical check after inspecting this set. This is a tuning result, not independent validation. No GPT edits or paid Jev calls were made.

The JS coordinator in `skill/bin/n1nd.mjs` supports a local session. Supply a trusted JSON transport for `pathos n1nd edit` that rejects command errors. Create a separate instance per workspace. The instance keeps up to 128 distinct lessons in memory. Closing it loses that history. A fresh CLI invocation has no shared state.

For cross-process reuse, pass `editSession(run, { db, project })`. The coordinator opens and closes a dedicated local Node DatabaseSync connection in a private directory outside the checkout and chooses a stable project ID independently of model input. Use a separate database for each trust boundary. Project IDs filter queries and do not enforce database access control. This opt-in table stores the request in plain text, source filename, SHA-256, target name and project. Exclude sensitive requests. It contains no file bodies. Each accepted lesson refreshes its position. Insertion and retention of the latest 128 distinct lessons per project share one savepoint. Plans read only the matching project, filename and source revision.

A two-process CPython 3.10 check restored two mutated guards or calculations, rejecting both incorrect proposals. A second process read both lessons through the JS coordinator and the local CLI. Neither the other project nor the old revisions received lessons. The previous expanduser example regained the target. In a new calendar example, monthrange remained sixth. Promoting it would require 5,302 bytes for a 4,696-byte view. This check covers persistence and isolation on selected inputs. It provides no production cost estimate.

```js
const session = editSession(run)
const result = await session.resolve(job, verify)
let preview = result.preview
if (!preview) {
  const edits = await generateEdits(result.plan)
  preview = (await session.accept(job, result.plan.snapshot, edits, verify)).preview
}
```

The session keeps up to 128 accepted edit recipes in memory, each limited to 64 KiB of JSON. These patches can contain private code and never enter the shared lesson database. For an identical request, source and file inventory, `resolve` rebuilds the preview, checks both snapshots and invokes the verifier again before returning it. A rejected or mutated copy falls back to planning. A thrown verifier error or snapshot mismatch stops the operation. A changed request, changed sibling file or new session requires planning. An exact replay bypasses ranking and Jev.

When only the source changes, the session can relocate one eligible recipe. For a single-function correction, the original edit must change one top-level Python function without renaming it or using line references. The CLI returns an `anchor` with the function name, definition line and SHA-256 of its original text including decorators. For `{ job, anchor, edits }` it checks the current function, offsets the edits and verifies the changed syntax tree still targets only that function. Missing, modified or ambiguous targets fall back to planning. Treat anchors as trusted session data. Only the coordinator binds the request and sibling files. External definitions may change behavior even if the function is identical, so run an independent verifier before accepting.

For refactors and cross-file edits, the session also accepts a `blocks` anchor. It relocates each source edit and each copied `@L` range independently before building one preview. It requires an unchanged destination file and a fresh verifier. These recipes stay in memory and do not create ranking labels for ambiguous targets. Treat a returned plan as a miss.

[Visibility pilot](n1nd-visible-20261213.json). Pass visible as the exact prior texts still shown to the same recipient. Defaults to no compression. Historical replay assumes 20 prior texts visible. In two parallel A/B rounds on the same eight synthetic build lookups (seed 17261214, 24 services, two missing priors), GPT-6.1 Terra low answered 8/8 in each arm after retrieval. Without visibility gating the compact arm requested both missing priors together in one extra session, using 39,672 vs 23,006 tokens. With gating it used 21,314 vs 23,008 tokens and 5.83 vs 5.27 seconds, one session each. Includes retrieval session overhead, excludes shared human-facing coordinator. Small repeated sample, no billing claim. Separate isolated installed CLI smoke check assembled two normalized local beta manifests into JSONL with structural equality. No changes to the beta and no evidence of automatic adoption.

[Recoverable output replay](n1nd-return-20261213.json). Run `python scripts/n1nd-return-check.py` and `python scripts/n1nd-return-replay.py LOCAL_JSONL BYTE_LIMIT` on the same sample below. Experimental Python adapter only. Instantiate Returns separately for each session, authorization scope and tool. Preserve execution status outside the text. Only pass ok for verified successes. Keep originals for expired or corrupt references. The adapter stores 20 eligible texts and 128 recent references in memory. String parts are literal, object parts are references. Replay assumes all text eligible because reliable status was unavailable. All 2,209 texts reconstructed exactly, 404 compacted. JSON text payloads went from 5,825,600 to 5,440,278 bytes. Fetching every omitted part immediately in one batch per compacted response added 446,123 bytes including requests. Break-even is 86.37% of that retrieval byte budget, excluding model turns, transport, latency and coordination. No live interception or billing inference.

[Tool trace audit](n1nd-trace-20261213.json). Run `python scripts/n1nd-trace-audit.py LOCAL_JSONL BYTE_LIMIT` on an authorized local session. Only aggregate counters leave the script. One N1ND development session, first 47,368,462 bytes, complete records only. For each tool and direction, compare against the preceding 20 payloads. Match at least three lines and 256 bytes, subtract relative reference length and verify exact reconstruction. Requests use cmd where available. Responses include text only. Whole-item counts overlap range counts. 395,498 of 5,516,904 response bytes (7.17%) versus 2,545 of 2,010,028 request bytes (0.13%) were replaceable under this scheme. Only 37,937 response bytes came from the most recent same-tool result. This includes routine monitoring and unrelated calls within the session. It does not identify failed attempts or prove that older content remains in model context. Never skip execution or suppress changed output on this basis.

[Cross-file audit](n1nd-tree-reuse-20261213.json). Run `python scripts/n1nd-cross-audit.py` with full Git history. Both audits now recognize only commit headers as separators because embedded NULs previously split a patch. On the same 123 commits, matching at least three consecutive lines and 80 bytes against the frozen prior tree (allowing repeated starts) yielded 49,790 theoretical net bytes across files after path and line references. Of these, 49,078 came from 244 new file instances (no identical prior blobs) and 712 from 470 modifications. Including 16,308 same-file bytes gives 66,098 of 3,831,237 added bytes (1.73%). Edited moves can count. This excludes discovery, validation and model costs and cannot predict billing.

[Historical opportunity audit](n1nd-natural-20261213.json). Run `python scripts/n1nd-reuse-audit.py` with full Git history. At 77a81b8, 123 first-parent commits touching Python, JS, MJS or TS yielded 470 modified file instances, excluding file additions and deletions. No entire zero-context file diff repeated at the same path. Six of 2,308 hunks with at least 40 changed bytes repeated from earlier commits. A greedy scan of added lines for runs of at least 80 bytes starting with three unique consecutive lines in the same prior file found 58 ranges. Theoretical reduction using line references was 14,236 of 1,048,287 added bytes (1.36%), counting one LF per line. Only 171 of 44,772 bytes were Python. This excludes cross-file reuse, uncommitted retries and branch interiors. It measures neither agent prompts nor actual savings. Most candidates were outside the Python edit protocol.

[Block replay](n1nd-move-20261213.json) and [second archived set](n1nd-transfer-20261213.json). After block support, we replayed all 30 B tasks from the expansion experiment and 30 B tasks from the earlier three-arm experiment in parallel. Each session first accepted the original edits against recorded file hashes. Each source then received a header of 1–7 lines and a new unrelated function at the end. The requests and sibling files stayed fixed. All 60 previews matched the independently modified expected files, including four recipes with explicit line references in the second set. No replanning or model calls were needed for replay. The two local passes each took about 6.74 seconds including writing previews, excluding learning and subsequent tests. On the returned files, 60 acceptance checks and 456 + 502 upstream test executions passed, with no skips in the selected suites. TestMain and CommandLineTestCase were excluded. Tests can repeat across tasks. These controlled variations establish no production savings rate. A separate regression test moves a copied range and an edited block by different offsets.

[Relocation check](n1nd-shift-20261213.json). For each previously accepted B input we added 1–7 header lines and appended an unrelated function. All 10 bug fixes reproduced the expected modified files byte for byte. The 10 refactors and 10 multi-file jobs returned plans. The second pass took 8.94 seconds with the local encoder disabled. It excluded initial learning, delivery for misses and upstream suites. In a separate check, reconstructed byte-identical expected files passed 10 acceptance checks and 260 upstream tests on seven modules (zero skips, TestMain and CommandLineTestCase excluded). These are controlled variations of known tasks.

[Exact replay check](n1nd-replay-20261213.json). All 30 previously accepted B patches reproduced their tested file hashes in 8.87 seconds using 30 local CLI calls, zero GPT calls and zero selector requests. This checks repeated work only. The timer excludes initial learning. We compared hashes without rerunning upstream suites. Production duplicate frequency remains unknown.

The trusted verifier must return boolean true after checking a copy of the files and leave it unchanged. Run behavior tests in isolation. This API does not save the proposed files. Pass selector options explicitly as the second argument of plan only when authorized. The local encoder is required for historical ranking.

In a targeted replay of a previously inspected CPython 3.10 case, inverting the tilde guard broke path expansion. A constant guard failed verification. Restoring the original condition passed four checks on strings and bytes. The following Portuguese request brought expanduser into the first three choices, reducing the serialized view from 8,339 to 7,793 bytes. This tests the handoff on a selected example. No paid selector or GPT editing calls ran.

To derive the target from an edit, verify the preview independently and resubmit the original `job`, `snapshot` and `edits` with `acceptedSnapshot` set to the preview's `resultSnapshot`. A mismatch fails. The command returns a lesson for the resulting revision when edits stay within one uniquely named top-level Python function and change its syntax tree without renaming it. Unsupported changes return a null lesson. The coordinator remains responsible for testing, accepting and storing lessons. The digest binds the preview to the request and files and cannot establish correctness.

[Capture and retrieval evidence](n1nd-capture-20261213.json). Two authors independently described 30 targets across ten new CPython modules in Portuguese. Synthetic documentation restorations recovered the original bytes and all 30 labels. With the frozen ranking at ff86aa0, full visibility rose from 7 to 12 and top-eight coverage from 19 to 23. Withholding each correct lesson dropped these to 6 and 18, losing relpath. After inspecting the results we tightened outside matches and preserved displaced leaders. Replay reached 11 and 23 with history, 7 and 19 with the correct lesson withheld. The earlier development set reached 11 and 25. These adjusted results need independent validation. This exercise tested retrieval only, without behavior edits, Jev calls or measured delivery savings.

[Compact view comparison](n1nd-fit-20261213.json) against e681aef. An independent author supplied 12 new pairs of Portuguese requests for textwrap, base64, shutil and inspect. Each first request was labeled with its target as simulated history. Complete target visibility for the second request rose from 4/12 to 6/12. Both gains came from inspect. The 60 earlier requests rose from 22/60 to 29/60. With the correct lesson removed, visibility stayed at 4/12 and 17/60. No previously visible target was lost on these inputs. The separate monthrange replay fits in 4,470 bytes after compaction. These are retrieval checks only. They do not measure model calls avoided, edit accuracy or financial savings.

Default `focus` reduces the selection to one candidate when confidence, choice probability and existence are each at least 0.65. Experimental `expand` preserves the local choices and adds an outside candidate when both choice scores reach 0.70. Existence is irrelevant for this additional context. Neither mode validates a patch or declares absence.

### Editing experiment, 2026-12-13

[Measurements and case outcomes](n1nd-edit-20261213.json) cover 30 controlled changes to public Python modules. Three authors prepared ten bug mutations, ten refactors and ten extractions into sibling files. Twenty cases used CPython 3.10 and ten used Pillow, mpmath, importlib_metadata, idna, rich and Pygments. The last three came from pip's vendored sources. Target names, checks and expected results stayed hidden from workers. Every starting snapshot failed its task check. The same GPT-6.1 Terra low ran ten parallel triplets of batches, with three tasks per batch. Each failed task received one retry with full original context and a diagnostic. Task checks ran in isolated directories. Fifteen cases also ran applicable CPython tests, excluding CLI subprocess classes. All three final sets passed 502 upstream test executions each, with zero skips. These counts include repeated tests of the same modules.

| Arm | First pass | Final | GPT calls | Initial USD | Repair USD | Total equivalent USD |
|---|---:|---:|---:|---:|---:|---:|
| A · whole source, literal patches | 26/30 | 30/30 | 14 | 0.199870 | 0.036236 | 0.236106 |
| B · E5, reference patches | 21/30 | 30/30 | 17 | 0.154150 | 0.092416 | 0.246566 |
| C · B with Jev focus | 21/30 | 30/30 | 17 | 0.155294 | 0.089222 | 0.244516 |

The figures include all Terra turns, cached input, prompts, repairs and 30 Jev calls in C (25,633 input tokens, $0.001077 equivalent). The coordinator grouped requests and checked results locally. Shared development, authoring and supervision tokens are reported separately, with equal thirds for comparison. We have no validated price for these Astra tokens. Machine time is recorded separately. Figures are usage-based equivalents, with no claim about invoices or production savings.

C saved 22.30% on initial calls and cost 3.56% more than A through acceptance. The initial brief left the standalone import convention implicit, causing four relative-import failures in A and three each in B and C. All six targets outside the local top three required retries in B and C. The observed 0.83% advantage of C over B reverses to a 0.30% disadvantage with equal cached token counts. Six initial batch prompts and six retry prompts were byte-identical between B and C.

Jev chose 27 correct targets. Focus accepted four, already ranked first locally. It rejected three correct suggestions outside the local top three on existence scores of 0.52, 0.63 and 0.31. In an **exploratory replay** on the same data, expand kept the original 24 targets and recovered three with 1,148 extra bytes. It was added after unblinding. No fresh inference or end-to-end savings were measured for expand. Use new tasks to test it.


### Fresh expansion and repair test, 2026-12-13

[Results and frozen hashes](n1nd-expand-20261213.json). Three authors prepared 30 new Python tasks on public modules, ten each for bug fixes, refactoring and extractions. Each arm ran the same ten batches in parallel across arms with GPT-6.1 Terra low. The model saw neither target labels nor tests. Every original challenge failed its acceptance check and its reference solution passed. Each rejected task had one retry with a diagnostic, prior proposal and numbered excerpts. Source bytes were capped at 16,000 and 75% of the file, whichever was smaller. A retried individually. B and C packed up to six independent repairs.

| Arm | First pass | Final | GPT calls | Repair cost USD | Total equivalent USD |
|---|---:|---:|---:|---:|---:|
| A full source | 29 | 30 | 11 | 0.008374 | 0.209467 |
| B local top three | 25 | 30 | 11 | 0.014744 | 0.160987 |
| C local plus Jev expand | 27 | 30 | 11 | 0.012731 | 0.159891 |

Each arm passed 456 applicable upstream checks with zero skips. Jev added five correct targets, raising coverage from 23 to 28. Four views changed, with first-pass gains on quopri and pprint. C sent 13,006 of 39,331 original source bytes for three corrections. Packing saved two GPT calls versus retrying those three separately. All arms used one repair call. C also used 30 Jev calls ($0.001085 included). No reference transfers occurred.

C saved 23.67% versus A and 0.68% versus B at identical cached input counts. These estimates include all GPT turns and retries. Local processing time and shared Astra tokens through the audit cutoff are reported separately with no verified price. The small incremental advantage needs replication. This controlled experiment does not establish production savings or faster delivery.


### Frozen routing check and paired language follow-up

[Requests, labels, file hashes and ranks](n1nd-fresh-gate-20261213.json) at a5453c3. Thirty new edit requests targeted distinct CPython 3.10 functions across ten modules. Fifteen were written in Portuguese and fifteen in English. The selector saw only the request and module source. It stopped before any paid call. Two plans skipped consultation (one covered and one by learned margin). Both exposed the complete target. The remaining 28 would ask Jev, but eight omitted the target from all eight candidates. With only one margin skip, confidence in the learned rule remains limited.

After inspecting the first results we translated each request into the other language and compared the same 30 targets. The full target was visible for 13 Portuguese requests and 19 English requests. The top eight contained 19 and 27 targets respectively. The union of the two views covered 23. This is an exploratory bound with manually supplied bilingual prompts written by agents. No translation service, Jev inference, patch correctness or end-to-end savings were tested.

A bounded alternative uses “Python inventory: `foo`, `bar`” with “JSON by function: [def line, end line, returns, raises, required positional]”. Additional instructions leave this route on context. Check the preview first.

Use `pathos n1nd advise "Count lines in src/a.py"` for direct local checks without a brief. Also supported are `Compute SHA-256 of a.py`, `List JSON keys in package.json` and `Compare bytes of a.py and b.py`. Automatic execution must be enabled. Verify `receipt.route` and `answer`.

## Local evidence

### Mission compiler

**Last JANITOR review.** At the enabled root, use `pathos n1nd advise "Janitor status"` or include the request in L1GHT. The receipt summarizes the last recorded run without rereading documents. Use `pathos janitor check` for a fresh check. Within a review, N1ND reuses local decisions on identical sentence pairs across eligible documents. `stats.janitorUsage` counts answers by client and channel. L1GHT counts each delivered reference once and excludes plan verification. The pool refreshes the managed guidance block for agent-only accounts and preserves local instructions. Work totals exclude lab and proof catalogs. A lookup alone does not demonstrate savings.

Use `advise --brief --batch` for paired reads and declared npm test runners. Tests never run. `stats.batchEvidence` counts direct items and repeats across batches in the same folder using local HMACs. It stores no request text and does not attribute a later read to an individual item.

In `stats --all`, `directReasons` groups diagnostic labels by client and channel, separating batches. New topic labels apply only to future requests and do not establish missed work.

**Read-only missions.** Use `--leitura --report new.json -- -p --model MODEL "Count lines in README.md"` with Claude or `exec -m MODEL` with Codex. N1ND can answer exact reads locally. Verify the receipt. Explicit missions stay open until `mission done`. In `n1nd stats --all`, `netAccounting` separates paired costs including coordination from unmatched pool calls. `null` means insufficient evidence.

A formal read requires a new report in an existing directory. Use a single catalog request with no extra child arguments. Do not replace a running agent. With `--mission ID` the registered workspace, client and destination must agree. A local report carries a digest and stays unverified until independently checked. Closing an explicit mission rechecks its bytes. A successful pool exit alone proves neither acceptance nor savings.

To record a fully local arm through `n1nd observe`, use `method=dispatch`, `localMission` (archived ID), `comparisonModel` (the baseline model), `verified=true`, the same `request` and JSON string `output`, a unique `id` and the same `pair` as the baseline. Supply every native `coordination` interval in `usage` and set `coordinationComplete=true` only after checking all costs. A local executor uses no model tokens. Price, if included, must equal the coordination price in nano-USD. Record model retries and validation before accepting a comparison. No estimate for missing costs. Read `netAccounting.coverage`, including legacy catalogs without origin labels, before generalizing. Historical pool counts may include unmarked experiments. Lab and proof runs belong in isolated homes with `PATHOS_N1ND_ORIGIN` set.

**Pool batches.** With `--leitura` pass one prompt of 2–12 independent lines starting with `- `. Use `exec -m MODEL -s read-only` for Codex or `-p PROMPT --model MODEL --permission-mode plan` for Claude. Local requests also work without a report. To split a mixed list, specify a new report or an open mission. All-local requests return one L1GHT answer per reference. If only simple independent questions remain, such as `Explain guide.md`, only those go to the model. Read the ordered report. The pool checks local sources, format and IDs. Review model answers for accuracy. Other requests stay intact. `netAccounting.pool.routing` separates local, mixed and unclassified runs. `coordinators` distinguishes the current session from others and `byOrigin` flags unmarked history. An attempt can be a retry. Another session alone does not prove spontaneous adoption. When a stop event is missing, `pathos n1nd net --all --intervals` matches pending runs to consecutive native samples without changing history. `streamTokens` measures executors. `observedTokens` covers coordinator activity in that interval and may include unrelated work. Never add these intervals to savings. `netAccounting.pool.delegationWindows` shows observed usage between two distinct manual `usage sample --session` marks in the same project. Never add it to net savings.

**Prose missions.** With `--leitura`, try “Count lines in a.txt; compute SHA256 of b.txt; explain README.md”. N1ND resolves both local reads, sends only the README question to the model and checks sources before combining answers. Without an explicit report or mission, read the combined result on stdout. Use 2–12 recognized independent reads separated by punctuation, simple conjunctions or numbering. Keep dependent requests, writes and unknown instructions intact. The prompt hook prepares local reads before the reply. `advise --brief` lists outstanding requests in `remaining`. Neither dispatches a model on its own.

**Integration reviews.** In a read-only mission such as “Count the lines in api.js; assess integration risks between api.js and app.js”, the pool counts lines locally and sends only the assessment to the model. Identical pending questions in the same mixed batch are sent once. The `reusedFrom` field points to the original item. Review the model’s analysis. Dependent or unsupported requests stay intact.

**Reads before edits.** In the pool with Codex `-s workspace-write` or Claude `--permission-mode acceptEdits`, try “Count the lines in api.js; compute SHA256 of app.js; create data.txt with the results”. N1ND appends up to six verified line counts, byte counts or hashes to the original request before editing. Separate steps with semicolons or newlines. The `write-preflight` route records preparation. It cannot prove the agent used the values. Recheck changed inputs. The agent still handles edits and tests.

**File briefs and reports.** Use “Read and follow .agent/brief.md” on a pool write mission. A local UTF-8 .md or .txt file up to 64 KiB containing a task list and an optional “# Briefing” heading enables the same checks (`brief-preflight`). The agent still reads the original instructions. For a watched new .md or .txt report, the pool can save the three-line final response (Entrega, Evidência, Pendências) directly. Check the evidence. Missing fields retain the recovery attempt.

**Combining deliveries.** Briefs also accept simple prose such as “Count the lines in api.js. Compute SHA256 of app.js, create data.txt with the results.” Reports can use bullets or bold labels. In `--leitura`, request `Combine deliveries: a.md, b.md`. The pool combines 2 to 12 distinct three-line reports (.md or .txt up to 32 KiB each) locally with source names and SHA256 hashes. The `consolidated` route preserves disagreements and pending items for review. Incomplete reports stop local consolidation. Check the evidence before accepting. This instruction can also be the sole task in a read-only brief.

**Mission reports.** In the same directory and catalog, use new reports `--report sprint.1of2.md` and `--report sprint.2of2.md` for two watched write missions. In `--leitura`, ask “Combine mission sprint”. Give each batch of 2 to 12 a unique name. The pool verifies receipts and hashes and rejects ambiguous, incomplete or changed groups. With metrics off, list the files explicitly. In `netAccounting.pool.teamTurns`, a turn between two compatible Stop events includes the coordinator and measured runs, including failed attempts. Other turn activity may be included. Do not add this to other windows or pool totals.

**Automatic completion.** Give two pool writers the same `--report sprint.auto2.md` in the same directory and catalog with the watcher and metrics enabled. The pool assigns numbers in reservation order. The last valid delivery creates `sprint.summary.md` with both reports and hashes without another model call. Choose a fresh name per batch of 2 to 12. Reservations survive agent failures. Review files and explicitly combine valid reports after recovery. See `netAccounting.pool.autoBatches` for reservations and published summaries.

In `advise --brief` or the pool, use `Find "total" in a.py and b.js` for 1-based line numbers per file. The search is literal and case-sensitive. An empty list means no match in a file that was read. For 2–12 relative paths, also try `Compute SHA256 of a.py and b.js` or `Count lines in a.py and b.js`. In `stats --all`, `localByOperation` counts catalog receipts without estimating savings.

In `advise --brief --batch`, consecutive reads sharing explicit files also reuse data. “Count bytes in a.js and b.py” measures each UTF-8 file including the BOM and line endings. “Count lines and bytes in a.js” uses one read. Each query retains its own index and receipt or error. A different kind of request ends the group. Persistent readers and indexes isolate work, lab and proof. sharedReads includes only work since that separation. legacySharedReadsExcluded marks older data preserved outside the total. Use `advise --brief --batch --light` for overlapping requests. Inside answer, sameAs points to the zero-based index of the first identical response in this batch. Reuse its contents with the current queryId. Consecutive checks like “Check tests” and “Check build” share one inventory without running scripts. If the exact script exists in the root package.json, commands lists npm test or npm run build. Review scripts, hooks and isolation before running. If the default script is missing, relatedScripts lists up to four related names. “What is the npm command for test:cli?” checks that exact name. A subset cannot establish a full suite pass. Read-only pool runs and L1GHT plans also answer exact root npm command questions. The npm-command/v1 receipt identifies the manifest. Recheck the plan after changes. Catalog reads in one L1GHT list can share up to 12 files and 4 MiB per pass. File identity is checked on reuse and at completion. If an input appears sensitive, review it locally. The pool stops the recognized list before calling a model.

Claude may keep `--autocompact 150000` and `--max-turns` from 1 to 1000. To restrict tools, put `--tools Read,Glob,Grep --permission-mode plan` before the request. This list requires Read and may include Glob and Grep. The pool counts the first incompatible option category in `routing.childArgs` without storing values. Older rows with no category remain `unclassified`. `routing.noMatch` groups individual requests without a local answer by topic. This metric stores no request text. Topics help prioritize investigation and cannot prove a call was avoidable. Use `netAccounting.pool.results.byOutcome` to compare failures by client and origin. withoutAttempt counts runs with zero recorded attempts. retries counts attempts beyond the first in each run. exit-ok indicates normal exit. Tokens are already included in totals.

**L1GHT for independent reads.** Use `pathos mission plan --light --line "Count lines in package.json" --line "Explain README.md"` with 2–12 requests. Each distinct answer appears once. Resolve `@1` from its first matching `answer` in the same plan. In the same directory, repeat the command with `--verify-plan <id>` to check local evidence. Delegate only authorized `routing.remaining` items and reassemble by `item`. Discard results if verification fails. Use `pathos mission plan --json` for account options and detailed receipts. Keep dependent requests together. Planning does not dispatch an agent.

The compact packet carries the plan UUID, original item numbers, unique answers and pending requests. For instance, two identical reads produce `[{"item":1,"ref":"@1","answer":{"a.cfg":2}},{"item":2,"ref":"@1"}]`. A reference identifies a value within one packet. Each read keeps its own proof digest locally. The verifier repeats the reads and compares the real directory fingerprint, request fingerprint, ordered results, pending positions and proofs. It does not authenticate a forwarded packet or validate pending work. Keep the original local output and use a trusted plan store. Reverification costs an extra local invocation. Use repeated `--line` flags with Windows CMD to preserve argument boundaries.

The compiler accepts bounded catalog reads and independent review requests such as `Explain README.md` or `Discuss the documentation`. A rejected file stays pending. An unrecognized instruction leaves the whole list unsplit. Local results have an 8192-byte budget. The saved plan retains item numbers and receipt fingerprints. Full JSON is a local interface, and its size can exceed the original request. A local result does not prove a saved model call.

`pathos n1nd mine` reports candidates in the current root (package.json and Makefiles up to 256 KiB). Names are hints. Scripts never run. `Identify npm test runner` accepts exact simple test commands such as tap or jest. A pool shortcut needs --leitura, one model flag and one prompt, without --allow-paid, mission or report. Example: `pathos pool run claude --leitura -- -p --model claude-sonnet-5-5 "Count lines in package.json"`. **An unmatched pool request can still call the model.** Use n1nd advise for a local check.

After two other project keys have independently matched the same runner, `Qual o executor de testes npm?` can use that evidence. For identical npm script names and relative paths with the exact body `sha256sum FILE`, first request `Compute SHA-256 of FILE` in two projects. Then `check npm NAME` rechecks the current script and computes a fresh digest. Pre/post lifecycle commands disqualify this shortcut. Only operation identifiers and project digests persist in n1nd-evidence.sqlite under the memory home. PATHOS_N1ND_AUTO=0 disables shortcuts. PATHOS_N1ND_METRICS=0 disables evidence. A match is not proof that tests passed.

`pathos n1nd cost '{"warm":{"input":10,"cached":100,"output":1,"coord":2},"fresh":{"input":25,"cached":0,"output":1,"coord":0},"prices":{"input":1,"cached":0.05,"output":5}}'` compares two estimates. Counts are uncached input, cache reads, output and extra uncached coordination respectively. Prices are illustrative USD per million. Unknown prices yield unknown. This does not switch live sessions, price cache writes or measure billing.


### compound/v1

N1ND combines two validated local reads, for example `Count lines in package.json and identify npm test runner`. Reuse both results in `answer.operations`. If either result is unavailable, check each part separately. No scripts run. Supported pairs combine line counts, SHA-256, byte comparison and the declared npm runner. Each result carries its source paths. Shared references must match by digest. Unknown clauses, JSON key lists and incomplete pairs do not qualify.

### Read-only integration inventory

Use pathos n1nd advise "Find regression tests for executor job" to find Python candidates by filename tokens. “Error children_remaining” finds the exact code in assertRaisesRegex and suggests a file and line. For surviving processes or timeouts, try “The compiler left a child running”. Suggestions use test method names. In stats, processShadow counts experimental predictions on short direct queries using 30 fixed synthetic examples. Only the label is stored. Suggestions and savings are unaffected. After independent diagnosis, run pathos n1nd review-process <queryId> <child|timeout|other> in the original folder. Use child for a surviving subprocess, timeout for a missed deadline, other for neither. Skip uncertain cases. stats.processReviews counts agent reports, never execution or savings. Check coverage and isolation. No test runs.

stats.answerEvidence links local receipts to queries. repeats counts identical operation, inputs and answer after the first per catalog. crossClientGroups counts groups seen by multiple known clients. Neither proves savings.

In stats and stats --all, requestEvidence counts standalone manual or brief direct requests in the same directory from this update onward. linked counts queries, repeats counts occurrences after the first and crossClientGroups counts groups spanning distinct known clients. The local catalog stores a key and HMAC fingerprints without request text. Hooks and batches are excluded. Repetition does not authorize reuse. For Python syntax, use --query only with an explicit followup. Counts are summed within catalogs. The per-catalog random HMAC key lives in the same SQLite database, so protect that file against offline guessing. Set PATHOS_N1ND_METRICS=0 to opt out. Counts do not validate the sources, report avoided inference or authorize a saved decision.

In stats and stats --all, sequenceEvidence links standalone requestEvidence queries to the first full read or SHA-256 verified by the hook within 120 seconds. repeats requires the same request, operation, path and content. crossClientGroups counts groups across known clients. conflicts counts requests followed by different operations or sources. Sequence alone proves neither success nor savings.

For paid Codex API missions without a session, register --agent codex:/path/to/ID.usage before the file exists. Write one JSON array [model, usage, status] per mission matching its ID and model. mission done counts completed and incomplete receipts within the run, with no price inferred.

Before validating an integration, run `pathos n1nd preflight test` and `pathos n1nd recipe find build`. With `choice=hybrid`, reuse the inventory and check `remaining`. `pathos n1nd recipe verify <answerSha256>` compares the current inventory. Matching hashes do not establish approval, isolation or passing tests.

Try `pathos n1nd advise "Validate integration"`. The preflight scans npm and Make targets and Python test/build filenames in the root, server, client, tests, scripts and tools. Bounds are 2048 entries, 48 candidates, 256 KiB per file and eight simple sibling imports per Python candidate. This is a partial discovery aid. Check skipped items and dynamic dependencies separately. The receipt covers discovered data only. Verification returns nonzero on drift, empty or skipped inventory. No scripts run. Use `pathos n1nd dispatch --help` for the batch schema.

Use pathos n1nd recipe syntax para compartilhar a verificação de sintaxe dos scripts Python descobertos. --fresh ignora o cache. Não executa testes nem garante isolamento. Requer Python310 em LocalAppData/Programs/Python no Windows ou /usr/bin/python3. O hook só consulta provas locais. A chave inclui projeto, inventário, verificador e metadados do interpretador. PATHOS_N1ND_METRICS=0 desliga a persistência.

Em pathos n1nd stats, completedLocal conta consultas concluídas localmente, catalogReceipts detalha novos recibos do catálogo e apply conta alterações. Compare scope.catalog entre pastas. stats, net e mine aceitam --project apenas na pasta correspondente. Em pathos mission plan use uma leitura por linha com "- ". Após dois sha256sum verificados no mesmo arquivo, tente "hash arquivo.cfg".

Codex e Claude exigem PostToolUse com exit_code zero, stdout SHA-256 conferido, identificador único e caminho relativo. A janela de aprendizado é de 30 dias. PATHOS_N1ND_METRICS=0 desliga esse aprendizado. Os clientes que compartilham catálogo podem consultar o alias. A resposta é recalculada. O planejador processa apenas o prefixo de leituras reconhecidas. Recibos, sugestões e consultas não demonstram economia.

pathos n1nd bind-root <projeto> <work|lab|proof> associa a pasta e subpastas somente à biblioteca de receitas. Confira scope.library e recipeEvidence em stats. Após duas leituras integrais verificadas, tente "linhas arquivo.cfg". O destino é relido. Use PATHOS_N1ND_ORIGIN=lab nos ensaios.

Em stats, directReasons agrupa motivos e learnedAnswers conta respostas por atalho aprendido, sem inferir economia. Use advise --brief "Verificar testes offline" para inventário parcial. Confira módulos irmãos e sys.path com Python -I antes de confiar no resultado.

Para scripts descobertos, pathos n1nd advise "Verificar sintaxe Python" compila sem executar e reaproveita provas válidas. Em inventários parciais use o followup indicado (pathos n1nd recipe syntax --query <queryId>) uma vez na mesma pasta. stats.syntaxLinks distingue consulta, executor e resultado. Sintaxe não prova testes nem economia.

Use pathos mission plan "Analisar contexto dados.json" ou pathos n1nd analyze context dados.json antes de delegar com base conhecida. Também aceita manifest, regression, economy e routing. Somente leitura na pasta atual, sem envio ao Jev. Veja docs/n1nd.md para os formatos. stats.syntaxAdoption conta reutilizações entre clientes identificados. Use pathos n1nd stats --all para ver syntaxAdoption nos catálogos de trabalho, inclusive consultas parciais. Reuso por si só não comprova economia. O preflight sinaliza __init__.py e um nível de submódulos .py locais sem importá-los. Também verifica mais um nível de imports entre arquivos .py irmãos. Na pasta comum, “Verificar sintaxe Python em app1 e app2” agrupa as verificações automaticamente. Hooks e --brief resumem o lote com hashes do inventário. Use advise sem --brief para provas completas. Para lote explícito use pathos n1nd recipe syntax --batch app1 app2 para 2 a 8 subpastas diretas. Confira cada prova. Qualquer falha gera saída diferente de zero. stats.syntaxRecipes conta verificações diretas por pasta, incluindo batchItems. Exclui --query.

### Local analysis

Run `pathos n1nd analyze <kind> data.json` on a trusted, unique-key UTF-8 JSON file in the current directory (512 KiB maximum). No file referenced by the data is opened. Inputs are declarations, not independently verified measurements.

- `manifest` and `context` take {"before":{"a.py":"<64 hex SHA256>"},"after":{}}. Compare hashes or prepare read/forget lists. Use the latter only when the receiver has the exact earlier base. Otherwise send full context.
- `regression` takes {"before":{"ms":10},"after":{"ms":12},"policy":{"ms":{"direction":"min","tolerance":1}}}. Use min or max and absolute tolerance for every metric. Any regression takes priority. Inspect result.verdict even on exit 0.
- `economy` takes an array of unique {id,baseline,candidate} pairs. Each arm requires {"execution":10,"coordination":2,"validation":1,"rework":0,"accepted":true} in integer micro-USD. Use disjoint costs for equivalent accepted results. A zero baseline yields null percent.
- `routing` takes [{"id":"x","visibility":"public","verifiedLocal":false,"allowJev":true,"estimatedTokens":50}]. Verified local results are removed first. Private, unapproved or oversized outstanding items require review. Public authorized items are grouped up to 2048 estimated tokens per batch. Planning only, no authorization or transmission.
- `stats.syntaxAdoption.crossAgent` counts cached syntax outcomes with different known producer and executor labels. Neither identity nor financial savings are proven by a label.

Na raiz do repositório, pathos mission plan "Contexto Git" compara HEAD ao primeiro pai. Use "Contexto Git desde <SHA completo>" para outra base ancestral. Considere somente commits. Sem a base no agente receptor, forneça contexto completo. Se a prova de sintaxe já veio na consulta, não repita --query.

Use `pathos n1nd advise "Conte as linhas e calcule o SHA256 de package.json"` para receber ambas as leituras em `answer.operations`. O par usa uma única leitura. Para .ini, .yml e .yaml, apenas contagem de linhas e SHA-256.
Codex e Claude usam stats.afterDirect para contar a primeira leitura ou SHA256 verificado em até 120 s após pathos n1nd advise manual isolado com direct sem resposta, na mesma sessão e pasta. Sequência não prova economia.
Nos três clientes, envie de 2 a 12 leituras independentes em linhas iniciadas por `- ` (linhas, SHA-256, comparação de arquivos, até uma função Python). Reutilize `results` e trate apenas `remaining`. Durante a tarefa, agrupe as verificações da mesma pasta com `pathos n1nd --client codex advise --brief --batch "Verificar testes offline" "Verificar build"`. Substitua codex pelo cliente real (codex, claude ou hermes). Prefira uma consulta específica para uma dúvida, por exemplo `pathos n1nd advise "Mostre o trecho da função calcular em app.py"`. O inventário de testes e build não executa scripts.

Em `stats.usageByClient`, `calls` conta invocações, `queries` conta pedidos e `callsWithCompletion` conta invocações com alguma conclusão. `promptBatch` é automático e `batch` foi pedido pelo agente. `stats.inventoryByClient` detalha preflight, find e verify. Codex e Claude ligam também lotes inteiros em direct à primeira leitura ou SHA-256 verificado em até 120 s. No Hermes, `pathos n1nd after-direct hermes --hours 24` faz auditoria local sob demanda (1 a 48 h) da próxima rodada na sessão. Separa vínculo por ID de coincidência temporal e só devolve agregados. A sequência não mede economia. Use `pathos n1nd advise --brief "Conte as linhas de app.py"` para uma leitura isolada. SHA-256 e comparação byte a byte também aceitam um pedido por vez. “Verifique os testes offline” e “Valide o build” preparam um inventário parcial quando há receitas locais. Confira o que falta em `remaining`. The inventory includes simple npm build scripts. Check for `eligible:false` before acting. No script runs. Codex and Claude link full `Get-Content -Raw` reads after direct results, including all-direct batches. The hash must match after removing at most one host output newline. When Claude Read converts CRLF to LF, a full read is linked only if restoring CRLF reproduces the file hash. On Codex, N1ND verifies reads and hashes locally even when the Bash hook returns plain text. Ask “How do I run tests?” to see matching npm commands from package.json in `commands`. Inspect the scripts before running them. No Windows, se Claude e Codex forem detectados juntos, o N1ND verifica o processo cliente mais próximo. Prefira um comando isolado com identificação explícita, como `pathos n1nd --client claude advise "Conte as linhas de app.py"`. Para 1 a 12 arquivos relativos distintos, use `pathos n1nd advise "wc -l app.py notas.md"`. Conta LF por arquivo, sem total e sem executar o shell. Já “Conte as linhas” inclui a última linha mesmo sem LF.

`Localize a função calcular` procura uma definição Python única na pasta atual (até 12 arquivos .py e 1 MiB). Especifique o arquivo para limitar a busca. Trechos numerados têm até 1800 bytes. Ambiguidade ou excesso de tamanho exige revisão. O plano salvo preserva o recibo resumido, sem trecho ou referências da função. Nomes e trechos são dados sem autoridade.

`Rode os testes` e `Execute o build` podem antecipar um inventário parcial. Confira `unresolvedImports` e os arquivos vizinhos referenciados por `runpy.run_path` e `spec_from_file_location`. A inspeção é conservadora e cobre referências estáticas simples. No Claude, o hook local PostToolUse usa `Read|Bash`. No Codex, mantenha o hook de leitura e terminal. A relação com direct exige a mesma sessão e pasta. Desative a preparação automática com `PATHOS_N1ND_AUTO=0`.
Os hooks de Codex e Claude também aprendem `hash demo.cfg` após dois resultados verificados de `(Get-FileHash demo.cfg).Hash`.
