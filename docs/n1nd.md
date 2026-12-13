# N1ND in PATHOS

N1ND is the local text engine shipped with PATHOS. Develop the engine in `skill/bin/n1nd/`, the CLI bridge in `skill/bin/n1nd.mjs` and the agent workflow in PATHOS. The installers for Codex and Claude include the Python sources. The engine uses the Python 3.10+ standard library. Set `PATHOS_PYTHON` to a trusted interpreter if needed.

The offline installer checks the bundled N1ND files and reports the engine version before writing. Add `--hooks` for prompt suggestions in Codex or Claude Code. Set `PATHOS_PYTHON` if Python 3.10+ is outside PATH.

### Learning when to use N1ND

Run `pathos n1nd advise "Copy lines from two files"` for a local recommendation. Prompt hooks and inline mission plans can suggest a route. After validation, feed measured outcomes to `pathos n1nd observe` to learn when a script or direct work costs less.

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
