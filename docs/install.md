# Installing PATHOS

Use Node.js 24 and Git. Run the commands from the extracted source root. No npm packages or administrator privileges are required for the CLI. The installer copies local files. It never starts a client, changes PATH, enrolls a project or imports credentials.

The offline installer checks the bundled N1ND files and reports the engine version before writing. Add `--hooks` for prompt suggestions in Codex or Claude Code. For syntax checks, set PATHOS_PYTHON to a trusted absolute Python 3.10+ executable outside the project if automatic detection fails. Windows needs a base installation with one versioned DLL next to python.exe. The installer reports hook configuration, not a live session.

## Start with Specialist

Specialist is part of the standard CLI and the managed agent instructions. Choose the client below. The preview and the applied report identify the installed guide, first command and whether session hooks were requested. A request is not proof of execution. Keep any existing hook trust settings.

For example, on a new Codex profile run the preview first, then apply the same options.

    node bin/install.mjs codex --hooks --json
    node bin/install.mjs codex --hooks --apply

Use claude in place of codex for Claude Code. After installation, in a project already enrolled in PATHOS with a north star, try the following with a new authorized area, a real mission ID and a small nonsensitive UTF-8 file.

    pathos specialist status
    pathos specialist assign docs --mission m1 --proof package.json
    pathos specialist plan docs --mission m1 --dry-run
    pathos specialist dashboard --mission m1 --json

If docs exists, skip assign and use its actual mission. On the next normal session start at that root, the hook can suggest the preview when the proof is valid. With multiple candidates, check status and choose the relevant area. A stale proof needs review. Without hooks, the installed agent guide and the CLI remain available. This example creates a local checkpoint without making a model call or authorizing dispatch. See the [Specialist guide](../skill/PATHOS.md#pathos-specialist) for budgets, team credentials and exact checks.

## Choose one profile

| Client | Default skill folder | Profile override | Optional hooks |
| --- | --- | --- | --- |
| Codex | `~/.codex/skills/pathos` | `CODEX_HOME` | `hooks.json` |
| Claude Code | `~/.claude/skills/pathos` | `CLAUDE_CONFIG_DIR` | `settings.json` |

Use `node bin/install.mjs codex --json` to inspect the files. Substitute `claude` for Claude Code. Add `--apply` after reviewing the plan. The CLI runs directly with `node "<installed skill folder>/bin/pathos.mjs" --help`. To use the short command, pick an existing folder on PATH with `--bin-dir <folder>`. The default is `~/.local/bin`. Installing another client? Use `--no-shim` to keep the first client's launchers.

## Automatic handoff

Add `--hooks` to both preview and apply. Existing handlers are retained. The hook points at the installed copy. Close and reopen the client, follow its trust flow and check a new session in an enrolled project. Review [what the hooks do](guide.md#what-runs-on-its-own) first, especially if you already configured a Cerebras key or executable checks.

The advanced [hook installer](../skill/bin/memory-install.mjs) also supports Antigravity and the optional next-prompt integration. For Antigravity run `node skill/bin/memory-install.mjs antigravity --preview` and then `--apply` from a permanent checkout. That hook uses the checkout directly. See the [continuous memory reference](../skill/references/continuous-memory.md).

## Update and recover

1. Keep the original launcher location and profile overrides. Run `node bin/install.mjs codex --upgrade --json`. Include `--hooks` only if you want to install or update automatic handoff.
2. Inspect conflicting paths. The installer stops at links, junctions, unrelated skill directories and different launchers. It leaves extra files untouched. Run again with `--apply` once satisfied.
3. Backups of replaced files are under `<profile>/.pathos-backups/<id>/` with a `.bak` suffix. Keep them private. A configuration backup can contain credentials. The installer checks conflicts before applying and writes hook settings last. An interruption can leave a partial installation. Review the files and rerun with `--upgrade` or restore individual originals.
4. To uninstall, remove only the PATHOS hook entries and move its skill and launchers to a private folder outside client discovery. If settings have changed since installation, merge your edits instead of restoring a whole backup. Check other clients before retiring a shared launcher. The local project catalog is independent.

## Contributing

Use a clean checkout with Node.js 24, Python and Git. Frontend builds need npm dependencies. Run checks in a private environment with disposable profiles and loopback-only test services.

```sh
npm ci
npm run lint:docs
npm run test:cli
node --test skill/test/*.test.mjs
python -m unittest skill/agy/tests/test_offline.py
npm run build
node scripts/check-pr.mjs --base origin/main
```

Include OS, build, test totals and any skips in the pull request. Keep English and Brazilian Portuguese commands in sync. Use only the demonstration catalog for images. Preserve [PATHOS](../LICENSE) and [agy](../skill/agy/LICENSE) notices in redistributed copies.


The installer also manages skills/n1nd/SKILL.md and a marked PATHOS section in AGENTS.md or CLAUDE.md. Review the preview before applying. Other instructions are preserved. Existing files are backed up. Repeat for each independent profile. Hermes is managed separately.
