# Contributing

PATHOS contributions should improve continuity, safety, or proof.

Before opening a PR:

1. Keep the skill small and operational.
2. Do not add secret values to examples.
3. Preserve the distinction between proven state and narrative.
4. Expect CI to run on Node 24 and Python 3.11 across Ubuntu (`build`), Windows (`windows-latest`) and macOS on Apple Silicon (`macos-latest`), plus `pr-hygiene` on pull requests.
5. Run the full CI check suite:

```bash
npm ci
npm run lint:docs
npm run test:cli
node --test skill/test/*.test.mjs
python -m unittest skill/agy/tests/test_offline.py
cd skill/bin
python -B -m unittest discover -s ../test/n1nd
cd ../..
npm run build
```

6. Run the PR hygiene check locally against `origin/main`:

```bash
node scripts/check-pr.mjs --base origin/main
```

`check-pr` fails if:

- only one of `README.md` or `README.pt-BR.md` changed;
- any `skill/bin/*.mjs` file changed without a change under `skill/test/`;
- a new command was added to `skill/bin/pathos.mjs` without a mention in `skill/PATHOS.md`;
- `.agent/` files or hardcoded local user/project paths appear in the added diff.

PRs adding more than 800 lines receive a warning.

Fill out [the PR template](.github/pull_request_template.md) with real command counts (including any skipped tests and why), known limits, and the agent client/model used.

## Agent and merge rules

- Update the PR branch with `gh pr update-branch` before merging.
- Never force-push an open PR branch; if a rebase is needed, open a new branch and close the old PR pointing to its replacement.
- Merge one PR at a time and wait for `main` CI to finish before merging the next PR.
- Keep `.agent/` briefs and scratch diffs local and untracked.

Good changes:

- clearer handoff sections;
- better no-secret rules;
- better next-agent prompt structure;
- stronger known-problems capture;
- safer install docs;
- accessibility or responsive improvements to the landing page.

Avoid:

- mystical claims;
- vague "AI memory" language;
- hardcoded private paths in public examples;
- huge generated assets;
- noisy widgets in the main README.
