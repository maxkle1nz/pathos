# JANITOR

Current PATHOS version: 0.2.0

Editing policy: Review each source and destination before enabling edits. Keep personal notes outside managed text.

Recovery guidance: Keep the manual edit and review the conflict before resuming updates.

JANITOR can build a private index of project documents and keep selected text in sync with local sources. Each operation has its own authorization. In this checkout, the [manifest](../.pathos/janitor.json) connects the version above, both READMEs and the field manual to `package.json`. It also refreshes the command and script lists below.

## Index documents without editing them

Run `pathos janitor index` at the project root to update a private Markdown index outside the project. It lists names, sizes and dates for eligible `.md`, `.txt` and `.rst` documents directly in the root and directly in `docs/`. It skips deeper directories. By default the file lives at `~/.pathos/janitor/indexes/<root-hash>/INDEX.md`. Keep the index private because filenames can reveal project details.

For several projects, review the roots in `pathos projects list` before enabling catalog indexing.

| Command | Effect |
| --- | --- |
| `pathos janitor catalog enable` | Pin eligible roots from the current project registry. JANITOR skips overly broad and overlapping roots. |
| `pathos janitor catalog status` | Check which roots have permission for indexing. |
| `pathos janitor catalog refresh` | Update private indexes only for authorized roots that are still registered. |
| `pathos janitor catalog watch` | Repeat the index refresh every 60 seconds while running. |
| `pathos janitor catalog disable` | Revoke catalog indexing permission. |

Review new or moved projects before running `pathos janitor catalog enable` again. Indexing leaves the original documents untouched. To edit a document, review and enable its project manifest separately.

## Set up a project

1. Pick a source the project already maintains. For example, a Node project can read its version from `package.json`. Save this configuration as `.pathos/janitor.json` in that project.

   ```json
   {
     "version": 1,
     "blocks": [
       { "source": "package.json", "kind": "version", "target": "README.md", "id": "release" }
     ]
   }
   ```

2. In the existing target file, put <code>&lt;!-- janitor:release --&gt;</code> and <code>&lt;!-- /janitor:release --&gt;</code> on separate lines, each starting in the first column. Leave the space between them for the generated version. Put comments and historical versions outside the block.
3. From the project root, run `pathos janitor check`. Inspect the proposed targets and read the sources. Run `pathos janitor enable` to apply the first update and authorize that exact root and manifest hash on this machine. A copy of the manifest alone grants no permission.
4. Change the version in the source. Run `pathos janitor auto` from a subdirectory to exercise the automatic refresh path explicitly. Inspect the resulting diff and run `pathos janitor check` at the root again. Expect no further edits.

## Delivery receipts

A successful PATHOS mission runs the review once at `MissionDone`. Successful pool operations without a mission use `PoolDone`. Installed Codex and Claude `SubagentStop` hooks run local checks. Standalone Stop and SubagentStop hooks queue a hidden local worker for projects with a map. It rechecks the grant, refreshes the map without inference and only then records the hook receipt. A parent pool mission handles the full review on delivery. The private `~/.pathos/janitor/deliveries/YYYY-MM-DD.jsonl` log stores UTC pool receipts with hashed identifiers, changed file counts, map refresh and inheritance flags. The outcomes are `checked`, `updated`, `unauthorized` or `incomplete`. A receipt describes the review independently of the agent result.

## Linked Git worktrees

JANITOR automatically checks whether Git registered the worktree in the same local repository as an explicitly enabled checkout. The source can be the main checkout or a sibling worktree. Both copies of `.pathos/janitor.json` must match the approved manifest byte for byte. A separate clone, a copied directory, an unrelated folder or a different manifest requires its own review and approval.

Run `pathos janitor status` at the worktree root and check `inheritedFrom` for the source of the grant. JANITOR rechecks that authorization before writing. Run `pathos janitor disable` at the source to revoke its grant. To block automatic updates in just the receiving worktree, run the same command there. A local disable takes precedence over inheritance.

Each worktree keeps its own state, receipts and backups. Paid requests share the project quota. After a successful delivery, check the `MissionDone` receipt in the mission's worktree.

## When updates run

The automatic path looks for an enabled project in the current directory or its ancestors. It can run at these points.

- The Codex UserPromptSubmit hook or the PATHOS Stop hook in Codex, Claude Code or Antigravity, when installed and active.
- The Hermes integration on `pre_llm_call`, when enabled.
- Local `pathos map build`, `pathos session close` or `pathos memory checkpoint` invocations with an implicit project. Help, dry runs and explicit `--project` or `--root` arguments skip this trigger.
- A mission that reaches `DONE` through the pool or `pathos mission done` without a forced close. JANITOR uses the mission's enabled workspace and can invoke a model if needed. Look for client `pathos` and event `MissionDone` under `hooks` in `pathos janitor status`. Client hooks such as Stop use only rules and cached decisions.
- A foreground `pathos janitor watch` process, which checks every five seconds while running. This option works independently of client hooks.

The command that triggered a refresh can succeed even when the document update was skipped. Check the documents and run `pathos janitor status` and `pathos janitor check` before relying on them.

In an enabled root, `pathos janitor status` lists the most recent successful check for each client and event under `hooks`. Each entry stores the time, number of files changed and whether the caller set `PATHOS_N1ND_ORIGIN=lab`. A zero count means no files changed. The flag identifies marked tests. An unmarked call alone cannot establish that the client triggered it. Enabling again clears this history. The monitor and direct `pathos janitor` commands leave no hook receipt.

## Refresh the system map

Use `systemMap` to keep an existing, reviewed YAML map in sync with the checkout. This is a complete version 1 `.pathos/janitor.json` for a project that only maintains its map. You can also add `systemMap` alongside `blocks` or `documents`.

```json
{
  "version": 1,
  "systemMap": {
    "target": "docs/system-map.yml",
    "project": "pathos",
    "include": ["skill/bin"]
  }
}
```

Set `project` to the exact value of `projeto` in the target YAML. JANITOR inventories top-level folders from tracked files. The optional `include` list selects additional subtrees for individual file entries. A file must be in the Git index and present in the checkout. For example, an untracked file under `skill/bin` stays out of the map until you stage it. Git history still reflects commits.

1. Run `pathos janitor check` at the root. Review the proposed units and the existing descriptions before granting write access.
2. Run `pathos janitor enable` to authorize and apply the reviewed manifest. JANITOR protects the previous YAML with a backup and preserves handwritten entries. It manages entries between `# janitor:units` and `# /janitor:units` under `unidades`. Keep manual descriptions outside those markers.
3. Check `systemMap` in `pathos janitor status` and inspect the diff. For this example, use `pathos map context --project pathos --files skill/bin/janitor.mjs` to verify the role recorded in the local catalog.

In an authorized workspace, `pathos janitor apply`, explicit `pathos janitor auto` and a successful, non-forced `MissionDone` also refresh the map. On each such delivery JANITOR rebuilds the catalog map locally using Node and Git, without calling a model. Prompt hooks and `pathos janitor watch` skip this work. The separate private document index has its own authorization.

## Review whole documents

This guide is itself checked against [operational limits](janitor-facts.md).
The project watcher checks approved sources every 5 seconds.
The catalog watcher refreshes the private index every 60 seconds.

The hourly Cerebras limit is 2 requests per project.
The daily Cerebras limit is 48 requests per project.

Use `documents` when a guide repeats facts from a manual or policy throughout its prose. In a version 1 manifest, list up to eight Markdown or plain-text targets (`.md` or `.txt`) with one to four independent sources each. Keep sources separate from targets and avoid cycles. No markers or prefixes are required. You can omit `blocks` when you use only document review.

```json
{
  "version": 1,
  "documents": [
    { "target": "guide.md", "sources": ["manual.md", "policy.txt"] }
  ]
}
```

Suppose `guide.md` says “The catalog monitor refreshes every 30s.” and `manual.md` says “The catalog monitor refreshes every 60s.” With a single unambiguous match and no conflicting evidence, JANITOR copies the source sentence into the guide. It checks English and Portuguese prose across each target. Rules handle safe numeric changes. For possible paraphrases, local Qwen3 1.7B compares up to five pairs at a time. A confirmed correction always uses the exact source sentence. Document pairs stay local even when Cerebras is enabled for a separate `semantic` rule.

1. Review the targets and sources. Run `pathos janitor check` and inspect `documents`. This preview and client hooks use only rules and cached decisions.
2. With permission, run `pathos janitor enable` to apply the plan. Subsequent `pathos janitor apply`, explicit `pathos janitor auto`, `pathos janitor watch` and `MissionDone` can also start local review. Inspect `documents` in `pathos janitor status` and compare the diff with the sources.
3. Review unresolved text yourself. JANITOR preserves conflicting or unmatched claims, history, examples and code. A clean check cannot establish that every claim is accurate.

JANITOR protects manual edits made after enablement. If a target changes by hand, save the edit, inspect the new document and its sources, then run `pathos janitor enable` again only after approving that baseline. To undo the last batch, use `pathos janitor restore` while all affected files still match the saved output.

## Choose a source

Use project-relative paths and a unique block ID per target. A document can contain several independent blocks. Keep each input separate from the documents it generates. Marked blocks require existing UTF-8 `.md`, `.txt` or `.rst` targets. Rules that use a prefix require Markdown. Use lowercase letters, digits and internal hyphens for IDs, up to 64 characters. Keep each file within 1 MiB, each generated block within 256 KiB and the manifest within 64 blocks.

| Kind | Source | Content maintained |
| --- | --- | --- |
| `copy` | Local `.md`, `.txt` or `.rst` file | The source text, for example a canonical usage example |
| `version` | `package.json` | The `version` field |
| `scripts` | `package.json` | Names of the npm scripts |
| `commands` | `skill/bin/pathos.mjs` | PATHOS invocations in the CLI help text |
| `files` | Local directory | Eligible filenames directly inside the directory, sorted and filtered for hidden, sensitive or unsupported names |
| `inline-version` | `package.json` | Only the semantic version immediately after a literal prefix in Markdown |
| `inline-count` | Local directory and required `extension` | Only the integer after a literal prefix in Markdown |
| `sentence` | Single line in a local `.md` or `.txt` file | Everything after a literal prefix through the end of a Markdown prose line |
| `semantic` | List of 2 to 8 reviewed sentences in a local `.md` or `.txt` file | One sentence copied verbatim after a literal Markdown prefix |

### Update a line without markers

Choose a literal `prefix` that starts exactly one line of Markdown prose outside code fences, comments, generated blocks and front matter. Use at least six characters after trimming and at most 200 overall. Start in the first column and include the space before the value. Prefixes in the same file cannot overlap. JANITOR accepts no custom regular expressions.

The version line at the top of this guide uses the words before the version number, including the colon and space, as its prefix. For a project with two rules, consider a README with these lines.

```text
Current release: 0.1.0
Release notes: See the migration guide.
```

Save `See the installation guide.` as the only line in `docs/summary.txt`. Keep this source to 1,000 characters or fewer, with no leading or trailing spaces. Use these entries in the project's `.pathos/janitor.json`.

```json
{
  "version": 1,
  "blocks": [
    { "target": "README.md", "id": "release", "source": "package.json", "kind": "inline-version", "prefix": "Current release: " },
    { "target": "README.md", "id": "notes", "source": "docs/summary.txt", "kind": "sentence", "prefix": "Release notes: " }
  ]
}
```

With package version `0.2.0`, the first line becomes `Current release: 0.2.0`. The second becomes `Release notes: See the installation guide.` Keep handwritten commentary on a separate line because `sentence` replaces the entire remainder of the line. Preview with `pathos janitor check` and review both sources before authorizing the change.

### Count files by extension

Suppose a README says `The banner directory contains 13 SVG files.` Add this rule to `blocks` to keep the number current.

```json
{
  "target": "README.md",
  "id": "banner-count",
  "kind": "inline-count",
  "source": "assets/banners",
  "extension": ".svg",
  "prefix": "The banner directory contains "
}
```

If `assets/banners` contains 14 eligible SVG files, JANITOR changes only `13` to `14`. It preserves the suffix, including punctuation. The prefix must be followed by a nonnegative decimal integer. Only `inline-count` accepts `extension`, a dot followed by 1 to 12 ASCII letters or digits. Matching ignores case.

JANITOR counts regular files directly in the source directory. It skips dotfiles, links, sensitive names and subdirectories. The update stops if the directory contains more than 500 entries or has no eligible files. A count alone cannot establish whether a generator produced every expected file. Compare the filenames against the expected outputs separately.

### Choose a reviewed sentence

Use `sentence` when there is one correct replacement. Use `semantic` when a question determines which of several reviewed sentences belongs in a Markdown document. Each manifest can contain at most one `semantic` rule.

For example, suppose a README contains the line `Recovery guidance: Contact the support team.` Add this rule to `blocks`.

```json
{
  "target": "README.md",
  "id": "recovery",
  "kind": "semantic",
  "prefix": "Recovery guidance: ",
  "topic": "What should I do if someone manually changes a managed section?",
  "source": "docs/options.txt"
}
```

In `docs/options.txt`, put each approved option on its own line beginning with `- `.

```text
- Keep the manual edit and review the conflict before resuming updates.
- Review the project folders before enabling private indexing.
```

Use plain text. Keep the `topic` question within 160 characters and the current sentence and each of the 2 to 8 distinct options within 240 characters. Leave out private data, commands, links and markup.

JANITOR keeps the current sentence while it remains on the list, even if the order changes. Otherwise it checks for a cached decision. If a new decision is needed, the model selects an option by number or abstains. JANITOR copies only a listed sentence, preserving the prefix. If the choice remains uncertain or an error occurs, the original sentence stays in place.

On Windows the local selector uses Qwen3 1.7B Q8 on the CPU. The expected files are `D:/Tools/llama.cpp/llama-completion.exe` and `D:/Models/PATHOS-JANITOR/Qwen3-1.7B-Q8_0.gguf`. This integration pins the Windows runtime and model digests in `janitor-model.mjs`. Other builds require a reviewed runtime update. Each root can make up to 48 local `semantic` attempts per UTC day.

For `semantic`, Cerebras requires separate authorization and local abstention. Each project can make up to two small requests per fixed UTC hour and 48 per UTC day. The hourly window resets at the top of each hour. The `semantic` JSON containing `topic` and `candidates` is limited to 1,024 UTF-8 bytes. Responses are limited to 32 tokens. A failed request still consumes its reservation.

Registered roots and worktrees that inherit their authorization share the project budget. When explicitly enabling a worktree outside the registry, use `pathos janitor enable --allow-cerebras --project SLUG` to share the registered project's budget. Otherwise an independently enabled, unregistered root gets its own budget. Inspect `semantic.projectHourCalls` for this hour and `semantic.projectCalls` for the UTC day. Text filters catch known patterns only. Use public options and keep private information out of the list.

Use `pathos janitor check` for a preview without inference. Exit code 1 can indicate a pending choice. Client hooks can reuse cached choices. Inference can run on `pathos janitor enable`, `pathos janitor apply`, explicit `pathos janitor auto`, `pathos janitor watch` and `MissionDone`.

In an enabled project, inspect `semantic` in `pathos janitor status` for the last recorded attempt and daily usage. After correcting a model availability issue, use `pathos janitor apply` to retry within the daily limit. Review the resulting line against the question before relying on it.

## Review a committed constant change

Use the optional `diffReview` rule when a public guide describes a simple JavaScript or TypeScript integer constant. Add at most one rule at the top level of a version 1 `.pathos/janitor.json`. Choose a Markdown or plain-text target (`.md` or `.txt`) that no other rule targets.

```json
{
  "version": 1,
  "diffReview": {
    "target": "docs/guide.md",
    "source": "src/settings.mjs",
    "symbol": "uploadLimit",
    "topic": "Upload limit in megabytes",
    "anchor": "upload"
  }
}
```

Suppose the current commit defines `export const uploadLimit = 25;` and the guide says “The upload limit is 25 megabytes.” A later commit changes the value to `50`. If the matching sentence is confirmed, local code replaces only `25` with `50`. The model can select a sentence or abstain. It cannot supply replacement prose or a new value.

1. Run `pathos janitor check` for a local preview. Review the identifier, topic and every sentence containing the anchor. Use only public material approved for external processing.
2. With permission for paid requests, run `pathos janitor enable --allow-diffs --project SLUG`. Replace `SLUG` with the project ID. Enabling records the current Git `HEAD` and a target hash locally. It sends no history. This permission is independent of the `semantic` rule. If both are approved, use `pathos janitor enable --allow-diffs --allow-cerebras --project SLUG`.
3. After a descendant commit changes the constant, run `pathos janitor check` to preview again. An explicit `pathos janitor apply`, explicit `pathos janitor auto` or successful, non-forced `MissionDone` can process the change. Client hooks and `watch` skip it. Inspect `diffReview` in `pathos janitor status` and verify the resulting edit. Uncommitted changes alone cannot trigger the rule. Uncertainty and manual edits leave the protected text intact.

Only a change requiring interpretation can trigger a request. JANITOR sends Cerebras the public identifier, topic, old and new integers, and one to six filtered sentences containing the old integer and either the anchor or an approved alias. Use integers from 0 to 999,999, a topic of up to 120 characters and distinct sentences of up to 240 characters each. The JSON containing these fields is limited to 2,048 UTF-8 bytes. File paths, raw diffs and whole documents stay local.

For indirect references add up to four reviewed phrases in `aliases`, such as ["files per hour"]. Each candidate must contain the anchor or an alias. JANITOR records a local hash of the target to catch manual edits including heading changes. Review any change before re-enabling. A missing match, a protected section or an ambiguous answer cannot authorize an edit.

Inkling 2 Small is the primary model through January 13, 2027. When it is unavailable or the preview has ended, GPT-OSS 120B can suggest a line for review. Suggestions never trigger writes. A later delivery can retry in a new UTC hour. Each call allows up to 1,536 output tokens including reasoning. Both models share the project's Cerebras allowance with `semantic`. Failed calls and fallback attempts each count against that allowance.

## Review source privacy

For `semantic`, selection stays local by default. Only use `pathos janitor enable --allow-cerebras` with explicit permission for paid processing and after reviewing the question and every option for external sharing. If the local model abstains, JANITOR may then send the filtered question and options to Cerebras `qwen-3.8-27b`. The current sentence stays local. A missing local model or failed invocation does not authorize a remote call.

This permission also covers future updates under the enabled manifest. To resume local-only selection, review the plan again and run `pathos janitor enable` without the flag. This command also applies the plan.

JANITOR does not execute instructions in source documents or delete project files. Always review which data the target will expose. For example, a public README must never include private configuration or a listing of a sensitive folder. If the project ignores `.pathos/`, share only the reviewed manifest and keep other local files private.

## Operate and recover

| Command at the project root | Effect |
| --- | --- |
| `pathos janitor status` | Inspect local authorization, hook receipts, `systemMap`, `diffReview`, document review results, semantic decisions and usage. |
| `pathos janitor check` | Preview changes and inspect `documents` without changing files or invoking models. Exit 0 means current, 1 means stale or pending and 2 indicates an error. |
| `pathos janitor enable` | Approve the current manifest locally and apply it. Review the plan again after changing the manifest or moving to a checkout without inherited approval. |
| `pathos janitor apply` | Refresh an authorized project immediately. |
| `pathos janitor auto` | Invoke the automatic refresh path on demand. No background daemon monitors the filesystem. |
| `pathos janitor watch` | Check for changes continuously in the foreground until stopped. |
| `pathos janitor restore` | Undo the last update that changed files when the destinations still match its output. This pauses automatic refresh. |
| `pathos janitor disable` | Block local inheritance and revoke any grant from this root. |

The local state directory, `~/.pathos/janitor` by default or `PATHOS_JANITOR_HOME` when set, stores authorizations, receipts and backups. Keep it private. Backups can contain entire documents.

A manual edit inside a managed block stops the update. Save that work and inspect the source, markers and diff. Put durable changes in the source or outside the managed section. After review, use `pathos janitor disable` followed by `pathos janitor enable` to accept a new baseline. After restoring a document, correct any stale source before resuming updates. A clean preview checks synchronization only. Review the meaning of examples and any changes to permissions separately.

## Command reference

The following entries come from the help text in this checkout. For a particular installation, consult `pathos --help` and `pathos <group> --help`.

<!-- janitor:commands -->
- `pathos status`
- `pathos custodian scan --dry-run`
- `pathos status [--json]`
- `pathos handoff --write docs/PATHOS.md [--json]`
- `pathos session close [--project <slug>] [--next <action>] [--dry-run]`
- `pathos map <build|show|context|impact|since> [--help]`
- `pathos tell <project> "<text>" | tell list | tell read <id> | tell done <id>   (recado de um delegador para outro)`
- `pathos memory <init|decide|decisions|checks|idea|ideas|promise|promises|record|checkpoint|resume|show|status|resolve|export|import|propose|assist|headlight|sintonia|ficha|rotate>`
- `pathos panorama [serve [--port 4317]] [--json | --html --out <file>]`
- `pathos credentials status <provider>`
- `pathos credentials set <provider> --clipboard|--stdin`
- `pathos usage <sample|mark|quota|report|dashboard|models|rates|pace>`
- `pathos usage pace [--client claude|codex|antigravity] [--json]`
- `pathos usage models [--client claude|codex|antigravity] [--task <word>] [--all] [--json]`
- `pathos usage rates update [--dry-run] [--json] [--source <url|file>]`
- `pathos usage report [--daily|--weekly|--monthly|--session|--blocks] [--since AAAAMMDD] [--until AAAAMMDD] [--client claude|codex|antigravity] [--json]`
- `pathos next-prompt --file <json|-> [--mission <scope> --memory-ids <id,id>] [--send-reviewed <hash>]`
- `pathos next-prompt prepare --client claude|codex [--transcript <path>] [--mission <scope>] [--limit <n>]`
- `pathos n1nd <assemble|stats|advise|observe|route|queue|dispatch|accept|retire> | --root <dir> <action> [json]`
- `pathos agent <status|quota|models|new|send|show|tail|ledger|gc|doctor|route>`
- `pathos specialist <assign|create|edit|activate|sleep|disable|retire|checkpoint|close|plan|status|dashboard|budget|reserve|cancel|ledger|reconcile|recover|read|expect|verify-read|quarantine|finish-local|propose|draft|accept-draft|stage-draft|show-draft|undo-draft|seats|bind|send|inbox|ack|team|dismiss|prioritize|claim|renew|release|resolve-claim> [--help]`
- `pathos mission <start|status|wait|done|verify|handoff>`
- `pathos mission plan <brief-or-file> [--task code|review|summary] [--risk low|med|high] [--json]`
- `pathos pool <status|add|import|setup|login|env|run|doctor>`
- `pathos inbox <add|list|open|done|drop>`
- `pathos guard check "<command>" [--worktree <dir>] [--json] | guard paths [list|add|remove] <path|name> | guard report --log <file>`
- `pathos projects list [--json]`
- `pathos role <set|list|clear> [delegador] [--project <slug>] [--session <id>] [--client claude|codex|agy]`
- `pathos found "<text>" --severity baixa|media|alta [--project <slug>] [--file <path[:line]>] [--mission <id>] [--from <agent>]`
- `pathos found list [--project <slug>] [--mission <id>] [--open] | found triage <id> missao|issue|descartar|resolvido [--ref <commit|PR>]`
- `pathos statusline                (Claude Code statusLine: reads the session JSON on stdin)`
- `pathos janitor <check|enable [--allow-cerebras [--project SLUG]]|status|apply|auto|watch|restore|disable|index|catalog [enable|status|refresh|watch|disable]> [--json]`
- `pathos custodian scan --dry-run [--json]`
- `pathos custodian backup [--out .pathos/backups/name] [--json]`
- `pathos custodian clean --dry-run [--json]`
- `pathos custodian clean --apply --yes`
- `pathos agent route <batch.jobs.json>`
- `pathos agent status`
- `pathos agent quota [--raw]`
- `pathos agent models [--filter <text>] [--all] [--json]`
- `pathos agent new --yes --model <id> [--workspace <path>|--here] [--keep] [--max-invocations <n>] [--title <text>] [--mission <id>] [--report <arquivo>] [--plan <id>] [--json] <prompt>`
- `pathos agent send --yes <id> <content>`
- `pathos agent show <id> [--steps <n>] [--json]`
- `pathos agent tail <id> [-n <lines>] [-f] [--full]`
- `pathos agent ledger [reconcile|keep|unkeep] [--json]`
- `pathos agent gc [--older-than 3d] [--yes]`
- `pathos agent doctor [--json]`
<!-- /janitor:commands -->

## Package scripts

The script names below come from the root package manifest. Review each definition before running it.

<!-- janitor:scripts -->
- `dev`
- `build`
- `preview`
- `lint:docs`
- `pathos`
- `test:cli`
<!-- /janitor:scripts -->
