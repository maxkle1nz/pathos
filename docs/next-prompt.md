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
