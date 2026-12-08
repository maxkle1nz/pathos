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
- **Preview before send**: the exact payload (with local paths scrubbed via
  `portableValue` and up to three exact-scope mission records) and its SHA-256
  hash are shown before any Cerebras request.
- **Confirmation gate**: history leaves the machine for Cerebras only after you
  confirm, via `--send-reviewed <hash>`. Changing the input invalidates the hash.
- **Never auto-sent**: the draft enters the composer editable; if the model
  abstains (`draft: null`), the composer stays unchanged.

Prepare session input directly from a transcript or rollout with:

```sh
node bin/pathos.mjs next-prompt prepare --client claude --transcript <path> [--mission <scope>]
node bin/pathos.mjs next-prompt prepare --client codex [--mission <scope>]
```

### Claude Code (`/proximo` mod)

The plugin in `integrations/claude-code/pathos-proximo/` registers `/proximo [mission]`
using Claude Code's mods API (`$.command.register`).

1. Reads the current session transcript via `$.session.info()` and PATHOS's
   Claude reader (`next-prompt prepare --client claude`), plus up to three
   records in the exact mission scope.
2. Runs `pathos next-prompt --file -` to compute the preview and SHA-256 hash,
   logs the exact payload with `$.ui.log`, and asks for confirmation via
   `$.ui.ask`.
3. Only after confirmation (`Enviar`), runs `--send-reviewed <hash>`.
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
   Codex reader, shows the exact preview payload and SHA-256 hash in the
   terminal, and asks `[s/n]`.
3. Only after `s`, runs `--send-reviewed <hash>` and writes the draft to the
   temporary file.
4. On abstention (`draft: null`), cancellation, or any error, keeps the original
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
