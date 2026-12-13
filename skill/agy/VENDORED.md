# Vendored `wingman-agy`

- Source repository: `wingman-agy`
- Source revision: `1c64954369c98f75de1b5d04b34a3644dc79dae5` (`1c64954`)
- License: MIT (see `LICENSE` in this directory)

## Files
- `agy.py` (copied from `agy`)
- `LICENSE`
- `plugin/wingman/*` (`hook.py`, `hook.sh`, `hooks.json`, `plugin.json`)
- `skills/agy/SKILL.md` (retained for `agy.py` and `test_offline.py` self-containment)
- `tests/test_offline.py`

## Local changes
- `agy.py`:
  - Prevent a console window when running the Windows hook self-test.
  - Added `--json` structured stdout output (warnings stay on stderr) to `ls`, `show`, `ledger` (including `adopt`, `reconcile`, `keep`, `unkeep`), and `models` (catalog and `--api`).
  - Windows hook fix: `_wingman_hooks` generates `<python> <abs path>/hook.py <event>` on `win32` while keeping `./hook.sh <event>` on macOS/Linux; `_wingman_selftest` reads and executes the exact command written to `hooks.json` (and `_wingman_install_drift` passes `installed_dir`/`python_target` when hashing `hooks.json`).
  - `_doctor_m1nd`: skip POSIX `0o700` mode check on Windows (`os.name == "nt"`).
- `plugin/wingman/hook.py`:
  - Added Windows `msvcrt` `fcntl` shim (supporting `LOCK_NB`) and sidecar `.lock` file locking for `ledger.jsonl` matching `agy.py`.
  - Normalized Windows path separators in `_protected_regex` and `_is_protected_target`.
- `tests/test_offline.py`:
  - Load `agy.py` instead of `agy`.
  - Fixed Windows/Linux cross-platform assumptions (symlink privilege skip, POSIX `st_mode`/execute-bit guards, `agy.fcntl` shim, `IS_WINDOWS` patching in `darwin` tests, skipping unvendored standalone installers).
  - Added `JsonAndWindowsHookTests` covering `--json` output and Windows/installed `hooks.json` self-test execution.
