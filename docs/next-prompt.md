# PATHOS Next Prompt

An experimental prompt draft for the next user turn. Generate one draft or
leave the composer empty. The draft is editable and can be copied from the
Windows panel. The current entry points are the Windows panel and the CLI.

## Try the synthetic example

Open `windows/painel.pyw` from this checkout and choose **Next Prompt**. The
window opens with fictional data. Preview the exact Cerebras request, review
it, and explicitly generate a draft. Changing the input requires a new
preview. The panel uses the PATHOS Cerebras credential already configured
on the machine, or `CEREBRAS_API_KEY` from the environment.

For the CLI, provide a JSON file with recent `messages` (user and assistant
roles), up to three optional `memory` excerpts (`id` and `text`), and an
optional short `style` string. The most recent message is the assistant's reply.

```sh
node skill/bin/pathos.mjs next-prompt --file sample.json
node skill/bin/pathos.mjs next-prompt --file sample.json --send-reviewed <hash>
```

In a registered project, the CLI can resolve selected record IDs from an exact
mission scope instead of reading the optional `memory` field. Add the same
`--mission project/mission --memory-ids record-a,record-b` options to both
commands. The CLI refuses conflicts and re-resolves the latest revisions
before sending. Local evidence paths stay local. If the reviewed request
has changed, preview it again.

The prototype uses explicit input. It does not collect chat history or write
to client composers. Keep real conversations and personal style cards out
of the provider during synthetic evaluation.

## Evaluate

Run the local checks before testing the provider.

```sh
node scripts/check-next-prompt.mjs
node scripts/check-next-prompt-cli.mjs
node scripts/next-prompt-benchmark.mjs --contract
```

The synthetic evaluation compares conversation only, conversation with
memory, and conversation with memory and style. The contract run uses a
local simulated response. After reviewing `scripts/fixtures/next-prompt.json`,
run `node scripts/next-prompt-benchmark.mjs --live` to send the synthetic
inputs to Cerebras and collect provider timing and token counts. Review the full drafts for
semantic equivalence and invented requirements. The automated scorer uses
patterns, so a wording mismatch can require human review. A synthetic score
does not establish agreement with actual users in their regular chats.

## Inside the CLIs

Both CLI integrations put the generated draft directly into the client's input
box as editable text and obey the same limits:

- **On-demand only**: drafts are never generated automatically after a turn.
- **Direct by choice**: inside the CLIs, `/proximo` and Ctrl+G send the recent
  conversation (local paths scrubbed, private patterns rejected) to Cerebras
  without a preview step, because invoking the command is the consent. The
  standalone `pathos next-prompt --file` flow keeps the preview and hash gate.
- **Never auto-sent**: the draft enters the composer editable; if the model
  abstains (`draft: null`), the composer stays unchanged.

Prepare session input directly from a transcript or rollout with:

```sh
node bin/pathos.mjs next-prompt prepare --client claude --transcript <path> [--mission <scope>]
node bin/pathos.mjs next-prompt prepare --client codex [--mission <scope>]
```

What `prepare` builds:

- **Size**: the engine refuses more than 8 KB (8192 bytes) of messages and
  memory together. The 12 KB figure belongs to the privacy filter, not to
  this payload. Each message keeps at most 2000 characters.
- **Scrubbing**: local paths become `[local path]` and real IPv4 addresses
  `[ip]`. A URL keeps its host and path; the scheme, credentials, query and
  fragment are dropped. A four-part version such as `0.16.5.1` is written
  `v0.16.5.1` so the filter does not read it as an address.
- **Cut replies**: when the last assistant reply is too long, it keeps its
  start, the `❓` decision line and the closing footer, and drops the middle.
- **Memory**: up to three records of at most 700 characters each. The project
  `norte` is pinned first (from the mission scope, or else the project
  scope). The rest are ranked by word overlap with the last three messages,
  the latest weighing most, plus open work and recency; ties go to the newer
  record, then the id.

### Claude Code (`/proximo` mod)

The plugin in `integrations/claude-code/pathos-proximo/` registers `/proximo [mission]`
using Claude Code's mods API (`$.command.register`).

1. Reads the current session transcript via `$.session.info()` and PATHOS's
   Claude reader (`next-prompt prepare --client claude`), plus up to three
   records in the exact mission scope (the project `norte` may come from the
   project scope).
2. Runs `pathos next-prompt --file -` for the hash and immediately
   `--send-reviewed <hash>`, with no dialog.
4. Calls `$.prompt.fill` with `mode: "replace"` when `$.prompt.read` is empty,
   or `mode: "append"` when text is already in the box. On abstention, shows a
   discreet `$.ui.toast` and fills nothing.

Note that `$.process.run` defaults to a 30 s timeout; the engine enforces an 8 s
Cerebras request timeout so each step fits comfortably within the budget.

Load for one session with `claude --plugin-dir integrations/claude-code/pathos-proximo`,
or install opt-in with:

```sh
node skill/bin/memory-install.mjs claude --apply --with-proximo
```

### Codex CLI (`Ctrl+G` external editor wrapper)

Codex's `Ctrl+G` (`open_external_editor` in `codex-rs/tui/src/external_editor.rs`)
resolves `$VISUAL` first and falls back to `$EDITOR`, passing a temporary file
to the editor and loading the saved result back into the composer without
sending it. Codex does not read a Codex-only editor environment variable.

The wrapper `integrations/codex/pathos-proximo-editor.mjs` (and
`integrations/codex/pathos-proximo-editor.cmd` on Windows):

1. If the composer already contains text, asks whether to generate a PATHOS
   draft (`1`) or delegate to `PATHOS_REAL_EDITOR` (`2`).
2. Reads the newest Codex rollout matching the current `cwd` via PATHOS's
   Codex reader and runs `--send-reviewed <hash>` directly, with no prompt.
3. Writes the draft to the temporary file, so it returns to the composer unsent.
4. On abstention (`draft: null`) or any error, keeps the original
   text intact and exits `0` so `Ctrl+G` never breaks.

To configure `VISUAL` on Windows for Codex without affecting Git (Git reads
`GIT_EDITOR` and `core.editor` before `VISUAL`):

1. Pin Git's own editor first so `VISUAL` never hijacks `git commit` or
   `git rebase`:
   ```powershell
   git config --global core.editor "code --wait"
   ```
2. Install the Codex shim opt-in (writes `<CODEX_HOME>\bin\pathos-proximo-editor.cmd`):
   ```powershell
   node skill/bin/memory-install.mjs codex --apply --with-proximo
   ```
3. Set `PATHOS_REAL_EDITOR` (for example `code --wait`) and set `VISUAL` only
   for Codex (for example in a PowerShell `codex` wrapper function, or in User
   environment variables after pinning Git's `core.editor`):
   ```powershell
   $env:PATHOS_REAL_EDITOR = "code --wait"
   $env:VISUAL = "$HOME\.codex\bin\pathos-proximo-editor.cmd"
   ```
