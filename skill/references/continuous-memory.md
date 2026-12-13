# Continuous memory

Requires Node.js 24. Run the existing PATHOS CLI as pathos or as node followed by the
absolute path to bin/pathos.mjs. The public repository also supports npm run pathos --. The project-local PATHOS.md remains the reference for
working agreements. When enrollment finds this file it adds an unverified reference.

- pathos memory init lighthouse-demo
- pathos memory init lighthouse-demo --attach (link a separate local clone explicitly)
- pathos memory decide "<text>" [--user] [--id <key>] [--supersedes <id>] [--closes <rotate:seq|id>] [--check "<cmd>" [--check-cwd <dir>]] [--project <slug>]
- pathos memory decisions [--user | --all] [--project <slug>] [--json]
- pathos memory checks [--project <slug>] [--id <slug>] [--timeout <s>] [--dry-run] [--json]
- pathos memory idea "<text>" [--id <slug>] [--project <slug>] | --from-decision <id> [--id <slug>] [--project <slug>]
- pathos memory ideas [--project <slug>|--all] [--json]
- pathos memory promise "<text>" [--id <id>] [--user] [--by user|agent] [--quote "<literal quote>"]
- pathos memory promise --done <id> [--proof "<proof>"] [--user]
- pathos memory promise --drop <id> [--reason "<reason>"] [--user]
- pathos memory promises [--user | --all]
- pathos memory sintonia set --file card.md [--source letter.md] [--user | --project <slug>]
- pathos memory sintonia show [--history] [--user | --project <slug>]
- pathos memory sintonia draft [--user] [--since-card] [--card card.md] [--moments headlights.json] [--json]
- pathos memory ficha add --project <slug> [--mission <m>] [--stage <id>] --title "<session>" --line "<text>" [--line ...] | --file ficha.md
- pathos memory ficha import <file.md> --project <slug>
- pathos memory ficha list [--project <slug>|--all] [--limit N] [--json]
- pathos memory headlight --transcript <path> --client claude|codex [--session <id>] [--dry-run] [--max-tokens N] [--out report.json]
- pathos memory headlight sweep [--dry-run] [--min-idle <min>] [--json]
- pathos memory headlight cost [--since <date>] [--json]
- pathos memory headlight budget --set <USD> [--at <date>] [--json]
- pathos memory resume --mission replay [--project <slug>]
- pathos memory record --file event.json (or --file - for stdin)
- pathos memory checkpoint --file checkpoint.json (or --file - for stdin)
- pathos memory resume --mission main --stage restart-check
- pathos memory status [--project <slug>]
- pathos memory show export-final
- pathos memory resolve export-final --keep REVISION --origin codex
- pathos memory export (review the sanitized preview)
- pathos memory export --out transfer.json --reviewed (fresh destination)
- pathos memory import --file transfer.json (enroll under the same ID on the other host first)

When the user decides something, run `pathos memory decide` in the same turn.
Use `--user` for cross-project user decisions (stored under the reserved `_user`
scope), `--supersedes <id>` to write a new revision of that decision ID,
`--closes rotate:<seq>` to dismiss a pending rotation request or `--closes <id>`
to close an open `pending`/`next` item, and `--project <slug>` on `decide`,
`decisions`, `status`, `resume`, or `rotate status|policy` when running outside
the project folder. `decisions --all` lists active decisions for the current
project and `--user` newest first. `SessionStart` and `PreCompact` inject active
decisions before `resume` and pending rotation notices. Use `memory idea` for
future ideas so they stay outside `decisions` and hook summaries, `memory ideas`
to list them (`--project <slug>` or `--all`), and `--from-decision <id>` to
convert an existing decision into an idea while marking the decision superseded.

Use `promise` for a commitment still owed and `--user` to carry it across
projects. `promises` lists open commitments oldest first, and `SessionStart`
and `PreCompact` surface up to three, prioritizing the current project, then human
decisions and age within each scope. Without a recognized project they label the
scope and show only user commitments. See `../PATHOS.md` for stage proof coverage.

## Fechamento Delegador (sintonia)

The sintonia card carries the attunement between the user and the agent, not
work state. It is built from headlights captured during the session.

Headlights. On `PreCompact`, `SessionEnd` (Claude Code), and `Stop` (every 45 minutes with >= 256 KB new bytes), Claude Code and Codex start `pathos memory
headlight` detached (the hook never waits; output goes to `headlights/hook.log`
in the PATHOS home), and `SessionStart` spawns `pathos memory headlight sweep` (locked via `sweep.lock`) for any Claude or Codex transcripts idle >= 30 minutes past their saved offset. Each Cerebras call (`headlight` and `sintonia draft`) appends its real `usage` tokens and frozen rates to `headlights/costs.jsonl`; `headlight cost` reports totals by day, trigger and client, plus an estimated balance when `headlight budget --set <USD>` is configured. It reads the transcript slice after the last stored offset
and builds a timeline per user message: `[asked]` (the tail of the assistant
message being answered, always with its "Decisão sua" line), `[user]` (the
user's words, the only quote source), `[changed]` (decisions and checkpoints
recorded in the store at that time, read-only) and `[reacted]` (the start of the
next reply). Tool output, system reminders, injected notices, compaction
summaries, skill bodies and pasted blocks are dropped. Cerebras `qwen-3.8-27b`
(no reasoning, strict schema) returns moments: quote, kind (style, correction,
approval, trust, mood, turning_point, energy), novelty against the current card
(new, confirms, changes_direction), observation and effect. Code keeps only
quotes found literally in the user's words, rejects secrets and dedupes. Each
run stores one `_user` reference `headlight-<session8>-<n>`; the full moments
stay in a JSON file named as its evidence. `--dry-run` calls the model but stores
nothing. Runs print tokens and cost (US$0.99/M in, US$1.49/M out) and refuse an
estimated input above 400k tokens unless `--max-tokens` allows it. Antigravity
is an executor: no headlights and no Sintonia block.

At session close the agent runs `pathos memory sintonia draft --user
--since-card`: it combines the current card with the headlights since it and
prints a draft (at most 1400 bytes, the card's language, literal examples, dated
state of mind, "Não imite a gíria") plus what changed. It never stores. From
that draft the agent prepares an updated user card and a project
mood card: how the user writes, how they treat the agent, a dated state of mind,
the trust level reached (what to do without asking, what to always ask), and
turning points with verbatim quotes. Use verbatim examples, not adjectives, and
never imitate the user's slang. The user approves or cuts, then the agent runs
`pathos memory sintonia set --file card.md --user` (or for the project). Each
card is at most 1400 bytes and passes the secret check; keep the full letter in a
file and pass it as `--source`. A new `set` supersedes the previous card (the
reference `sintonia`, kept as history: `show --history`). On `SessionStart`,
Claude and Codex receive a Sintonia block (user card, then the
current project's card) before the active decisions. Show it in 3 to 5 lines of
behavior, not by reciting it.

When closing a mission, record the agent ficha via `pathos memory ficha add`
(`--project <slug>`, optional `--mission <m>` and `--stage <id>`, `--title` plus
repeatable `--line`, or `--file ficha.md` with title on line 1 and `- ` bullets)
or import an existing markdown sheet with `pathos memory ficha import <file.md>
--project <slug>`. Aim for up to 3 verifiable lines (`afirmou X · certo/errado ·
como se viu`; 4–5 warns, 0 or >5 fails); each line detects `verdict`
(`right|wrong|""`) from `Certo`/`Errado`/`Right`/`Wrong` or an explicit prefix
(`right: ...` / `wrong: ...`). There is no accumulated score, and secrets or
transcripts are rejected. `pathos memory ficha list [--project <slug>|--all]
[--limit N] [--json]` returns newest-first records under `schema:
"pathos-ficha-v1"` (also read by Panorama's `ethos` section).

Use one line per text field. Kinds and states are decision (approved, proposed, superseded),
idea (open, closed), test (pass, fail, pending), pending/next (open, closed), reference (unverified).
The scope defaults to project. For test, use the branch or an explicit fixture
scope and give each environment its own slug. The same id, kind, scope and
environment form the revision chain. Supply the current revision in parents
to revise it. Two concurrent revisions of a shared parent remain in conflict
until explicitly resolved. Keep check IDs stable and separate unlike proof types.
If a result applies to a different build, record that build and keep the proof
scoped to it. A missing proof remains unavailable.
The record command accepts one event or an array of up to 200 events in a
single transaction.

## Stage checkpoints

Use the same `scope` for the mission and its test records. The checkpoint's
`id` is the stable stage ID within that scope. Give a new execution a new
`run` ID. Leave `next` as a concrete action and add the revision you read to
`parents` when updating a checkpoint. Keep independent stages on separate IDs.
Two writers can create competing revisions by updating the same parent.
`resume --mission <scope> --stage <id>` returns those revisions and withholds
the next action until the conflict is resolved.

Optional `proof` names a completed test revision within the same mission,
build and environment. Include `ifUnavailable` as the action when the file is
absent, the test has conflicting heads or the linked revision was superseded.
The test result remains historical. A file marked `present` still needs to be
opened and checked before applying the result. For replaying an identical
checkpoint, use the same `revision` UUID and UTC `at` timestamp. See the
[synthetic example](../../docs/examples/lighthouse-checkpoint.json).

Reviewed export uses version 2 when it includes checkpoints. Upgrade all CLI
copies sharing the database before writing checkpoints. The current CLI
imports version 1 and 2, and older versions refuse version 2 imports.

Example event (the relative evidence path is resolved against the current working directory):

    {
      "id": "export-final",
      "kind": "test",
      "state": "pass",
      "scope": "dev/hall",
      "environment": "fixture",
      "origin": "codex",
      "title": "Export do Hall of Frags",
      "build": "a1b2c3d",
      "detail": "Arquivo MP4 abriu e mostrou o clipe selecionado.",
      "evidence": {"label": "Resultado do smoke", "path": "build/test/export.log"}
    }

Use pathos usage sample opening (Codex session from CODEX_THREAD_ID), then
pathos usage sample milestone and pathos usage sample closing. For Claude and
Antigravity supply --client and --session explicitly. PATHOS samples native
session telemetry and registers an automatic sample on supported Stop hooks.
pathos usage mark LABEL --file snapshot.json imports an older snapshot.
pathos usage quota antigravity --file <json|-> caches Antigravity plan quota from JSON (e.g. `agy quota --raw`).
pathos usage report shows the local SQLite history when called bare. Pass a report mode flag (`--daily`, `--weekly`, `--monthly`, `--session`, or `--blocks`) with optional `--since AAAAMMDD`, `--until AAAAMMDD`, `--client claude|codex|antigravity`, `--timezone <IANA>` (default `America/Sao_Paulo`), `--id <session>`, `--last <n>`, `--active`, `--recent`, `--session-length <h>`, and `--json` (`schema: "pathos-usage-report-v1"`) to aggregate native session logs and API cost estimates across Claude Code (including subagents), Codex (`.jsonl` and `.jsonl.zst`), and Antigravity (SQLite `steps` DB and transcript sidecars). For a live local dashboard use pathos usage dashboard --serve, or --out usage.html for a portable snapshot. The default listener is 127.0.0.1:7815.

pathos usage models lists current models with line, standard price (USD per 1M input/output tokens) and `bestFor`, cheapest first. Filter with `--client claude|codex|antigravity` and `--task <word>` (matched in `bestFor`); `--all` adds legacy models; `--json` returns `schema: "pathos-usage-models-v1"`.

On Windows, launch **PATHOS PANNEL** from the repository's windows directory (calling `pathos usage report` directly). In Codex, select a session and a round. **Conferir compactações** is on by default. It compares the historical report and native counters from the same local snapshot and shows compactations linked by response ID. The existing session total remains the displayed total. Use the round selection to inspect a residual or tariff fallback.

Native occupancy and account quota are separate counters. Missing metrics stay empty. A reset in a native cumulative counter starts a new comparison baseline.
Multi-client pricing uses the bundled [multi-client usage rate catalog](usage-rates.json) for Claude (distinguishing 5m and 1h cache writes and Haiku >100k tiers) and Antigravity/Gemini (normalizing effort suffixes and billing visible + thinking output), alongside the [OpenAI API rate catalog](openai-rates.json) for Codex (request model, standard/fast service tier, >272k long-context models, and compaction events matched by response ID). Models outside the catalog are never silenced to zero — they appear explicitly as `"sem tarifa"` (`costStatus: "partial" | "unpriced"`). Set `PATHOS_USAGE_RATES` to a local JSON file keyed by client and model to override or add rates for `claude`, `antigravity`, or `codex`. Only compare USD deltas across readings using the same catalog and calculation method.

SQLite defaults to ~/.pathos/memory on POSIX and %LOCALAPPDATA%/.pathos/memory
on Windows. Set PATHOS_MEMORY_HOME to override the local storage directory.
Avoid registering a clone or a worktree under a different ID when it represents
the same working project. Linked worktrees are resolved by Git's common directory.
Standalone folders are registered individually. Projects with the same name on
another host use a reviewed export/import. Usage entries and absolute evidence
locations are not part of that export. Redaction checks catch common patterns;
review the entire preview to catch project-specific private information.
Use short facts and local evidence references. Avoid raw transcripts.

To configure a client, run node bin/memory-install.mjs CLIENT --preview and
then --apply after reviewing the exact additions. Run it from the installed
copy: the hook points to the memory-hook.mjs next to the installer that wrote it. CLIENT is codex, claude or
antigravity. An optional final config-file argument targets a test profile.
A previous file is backed up before edits. Roll back by removing only the
PATHOS hook entries or restoring that backup if there were no later changes.
Follow the client's hook trust flow. When automatic hooks are absent or
unsupported, the CLI and this skill are the supported fallback.

Optional excerpt extraction starts with pathos memory propose --file excerpt.txt.
This outputs the checked excerpt and its hash for review without sending it.
With a synthetic response fixture, use `--response proposals.json` to test the
validation pipeline offline. To perform an authorized Cerebras call, supply
`--send-reviewed SHA256 --model MODEL --input-usd-per-million RATE
--output-usd-per-million RATE --max-usd LIMIT`. Use current official rates for the
model. Set `CEREBRAS_API_KEY` in the process environment or use the local Windows
store described below. The conservative estimate includes the output limit set
by `--max-output`, which defaults to 8,000 tokens. The CLI checks the first 32
candidates and requires exact evidence quotes before returning pending proposals.
See the [field manual](../PATHOS.md#propose-memory-entries) for fixture formats
and retry guidance.

For a checkpoint that needs interpretation, `pathos memory assist --file notes.json`
checks the mission and stage first. A ready checkpoint, conflict or missing
recorded proof is handled locally. To check a particular legacy record as well,
include its ID in the optional `record` field. It must be in the same mission
scope.

```json
{
  "mission": "preview",
  "stage": "verify-release",
  "task": "Choose the first source to verify this release.",
  "notes": [{"id": "a", "note": "The release receipt names the build and its scope."}]
}
```

Review the preview and use `--send-reviewed <hash>` to send the task and short
notes to Cerebras GPT-OSS 120B. Keep actual file paths and sensitive data in
the local project. The output is a proposed source ID, pending review. Open
the original before recording the checkpoint. On abstention, a changed
revision or an unavailable provider, continue locally. Startup hooks run
locally and this command never saves a checkpoint.

## Session rotation (autoclear)

Rotation is opt-in, local and advisory. It never runs `/clear`, never
pushes and never counts as authorization for an external action; its events
carry `"externalAction": false`.

1. Bind the session to its stage: `pathos memory rotate watch --client
   claude|codex|antigravity --mission <scope> --stage <id> [--session <id>]`.
   Without `--session`, the command prints a bind token (`pathos-bind-<hex>`).
   The agent echoes it in its own reply, and the first Stop whose transcript
   contains the token claims the binding. A window that never saw the token
   stays unbound. When several open tokens exist, the newest wins and the
   others are deactivated. A claimed token cannot be reused by another window.
   Bindings and requests are looked up globally by session hash, so the hook
   works from any folder (for example Claude opened in `C:\`). Each binding
   records its worktree.
2. Optional project policy: `pathos memory rotate policy --threshold 0.6
   --hard 0.85 --ceiling <tokens> --max-age 30 --ttl 12`. When no ceiling is
   set, PATHOS uses the client's native window (Codex reports it) or 200000.
3. Signal a finished stage with `"stageClosed": true` in the checkpoint, or
   with `pathos memory rotate close --client <c> --mission <scope> --stage <id>`.
   The signal only applies while that revision is the stage head.

On Stop, the hook measures the context from the native transcript.
- It asks for a rotation when the stage is closed or the context reaches the
  threshold. The handoff must be complete and recent: the stage is `ready`,
  this client wrote it, it is within `--max-age` minutes, and no newer record
  exists in the mission. Nothing may be running either (Claude
  `background_tasks`, Antigravity `fullyIdle`/`continuationActive`; this is
  unknown on Codex).
  The head revision must also appear in this session's own transcript;
  otherwise the gate is `handoff-not-seen` (a checkpoint written by another
  window of the same client does not count).
- If the handoff is not ready, the agent is asked to write the checkpoint.

| Client | User message | Agent message |
|---|---|---|
| Claude | `systemMessage` | `additionalContext` once, never when `stop_hook_active` is set |
| Codex | `systemMessage` | `decision: "block"` + `reason` once per request |
| Antigravity | none (relayed by the agent) | `decision: "continue"` + `reason` once |

`rotate-requested` and `rotated` share one fixed format (version 2): `type,
version, project, client, role, session (hash), previousSession, mission,
stage, revision, worktree, reason, context{inputTokens, ceilingTokens, ratio},
gate, at, advisory, externalAction`.

Claude resume after `/clear`: the new transcript carries a `derived-from` line
naming the predecessor session (`via: "clear"`). The hook reads it on
SessionStart and, if it is not written yet, on the first UserPromptSubmit.
Only the direct successor of the session that owns the request receives the
lean resume (at most 12000 bytes). It passes the same gate as `resume
--stage`, plus `worktree-missing`. The next action appears only when the head
is still the requested revision, written by the same client, with its proof
present. A moved head, a conflict, another agent's stage, missing proof or
several pending requests give no next step; the text points to `memory resume
--mission --stage` or `--pick <seq>`. A failed gate or an ambiguity keeps the
requests pending. A pass consumes them and moves the binding to the successor.
Delivery is idempotent per successor: a repeated SessionStart gets the same
text, and the UserPromptSubmit fallback resends only if the first output was
never printed. A `/clear` with no matching request starts clean, without the
general checkpoint.

By hand, from any folder: `pathos memory rotate resume --client <c> --session <new>
--predecessor <session>` or `--pick <seq>` (shown by `rotate status`). To drop a
stale or unwanted pending request without rotating, run `pathos memory rotate
dismiss --client <c> --pick <seq> [--reason <text>]`.

Codex and Antigravity have no `derived-from` link yet. Their Stop hook still
asks for rotation, but the new session resumes only with `rotate resume --pick
<seq>`; on startup they receive the regular checkpoint.

Subagent protocol: SubagentStop requires `agent_id`; the hook uses
`agent:<agent_id>` as the session and role `subagent`, and its request stays out
of the main queue. The parent binds the child's stage with `--session
<agent_id>`. The child is told to end its report with `rotacionar <mission>
<stage> <revision>`. The parent does not continue the child. It reopens the
stage in a fresh agent with `pathos memory resume --mission <mission> --stage
<stage>` and checks that the returned revision matches.

A local probe log (`autoclear-probe.ndjson` in the memory home) records, per
hook call, the event, whether `derived-from` was visible and the gate, without
raw ids.

## Local credentials on Windows

Copy the Cerebras key into the clipboard, then run
`pathos credentials set cerebras --clipboard`. An existing credential for that
provider is replaced. Use `pathos credentials status cerebras` to check whether
it is configured. Automation with a trusted secret provider can pipe the value
using `--stdin`. Avoid putting secret values in shell arguments or chat.

The store uses per-user Windows DPAPI under `%LOCALAPPDATA%/.pathos/credentials`.
It can be used by the same Windows user in Codex or Claude Code and is outside
the memory database and export. Each provider needs its own integration to
consume a stored credential. On other platforms, configure the provider's
environment variable. PATHOS checks the environment before the local store.
