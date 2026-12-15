# JANITOR

JANITOR keeps selected parts of project documents in sync with local sources. In this checkout, the [manifest](../.pathos/janitor.json) connects the package version to two READMEs and the field manual. It also refreshes the command and script lists below. When a script disappears from the source, its entry disappears on the next refresh.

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
3. From the project root, run `pathos janitor check`. Inspect the proposed targets and read the sources. Run `pathos janitor enable` to apply the first update and authorize that exact root and manifest hash on this machine. Sharing the manifest does not share authorization.
4. Change the version in the source. Run `pathos janitor auto` from a subdirectory to exercise the automatic refresh path explicitly. Inspect the resulting diff and run `pathos janitor check` at the root again. Expect no further edits.

## When updates run

The automatic path looks for an enabled project in the current directory or its ancestors. It can run at these points.

- The Codex UserPromptSubmit hook or the PATHOS Stop hook in Codex, Claude Code or Antigravity, when installed and active.
- The Hermes integration on `pre_llm_call`, when enabled.
- Local `pathos map build`, `pathos session close` or `pathos memory checkpoint` invocations with an implicit project. Help, dry runs and explicit `--project` or `--root` arguments skip this trigger.
- A foreground `pathos janitor watch` process, which checks every five seconds while running. This option works independently of client hooks.

The command that triggered a refresh can succeed even when the document update was skipped. Check the documents and run `pathos janitor status` and `pathos janitor check` before relying on them.

## Choose a source

Use project-relative paths and a unique marker ID per target. A document can contain several independent blocks. Keep each input separate from the documents it generates. Targets must be existing UTF-8 `.md`, `.txt` or `.rst` files. Use lowercase letters, digits and internal hyphens for IDs, up to 64 characters. Keep each file within 1 MiB, each generated block within 256 KiB and the manifest within 64 blocks.

| Kind | Source | Content maintained |
| --- | --- | --- |
| `copy` | Local `.md`, `.txt` or `.rst` file | The source text, for example a canonical usage example |
| `version` | `package.json` | The `version` field |
| `scripts` | `package.json` | Names of the npm scripts |
| `commands` | `skill/bin/pathos.mjs` | PATHOS invocations in the CLI help text |
| `files` | Local directory | Eligible filenames directly inside the directory, sorted and filtered for hidden, sensitive or unsupported names |

JANITOR reads files locally. It does not execute scripts or instructions in them, call an AI service, rewrite unmarked prose or delete project files. Always review which data the target will expose. For example, a public README must never include private configuration or a listing of a sensitive folder. If the project ignores `.pathos/`, share only the reviewed manifest and keep other local files private.

## Operate and recover

| Command at the project root | Effect |
| --- | --- |
| `pathos janitor status` | Inspect local authorization. |
| `pathos janitor check` | Preview without changing documents. Exit 0 means current, 1 means stale and 2 indicates an error. |
| `pathos janitor enable` | Approve the current manifest locally and apply it. Review the plan again after changing the manifest or moving to another checkout. |
| `pathos janitor apply` | Refresh an authorized project immediately. |
| `pathos janitor auto` | Invoke the automatic refresh path on demand. No background daemon monitors the filesystem. |
| `pathos janitor watch` | Check for changes continuously in the foreground until stopped. |
| `pathos janitor restore` | Undo the last update that changed files when the destinations still match its output. This pauses automatic refresh. |
| `pathos janitor disable` | Revoke automatic updates for this root. |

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
- `pathos map <build|show|context> [--help]`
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
- `pathos janitor <check|enable|status|apply|auto|watch|restore|disable> [--json]`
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
