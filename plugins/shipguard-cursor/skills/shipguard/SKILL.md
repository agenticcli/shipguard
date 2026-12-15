---
name: shipguard
description: Run a ShipGuard by AgenticCLI security scan on the current project and fix the blocking findings. Use when asked to check the repo, to scan before a push, or whether the app is ready to push.
---

# ShipGuard by AgenticCLI

ShipGuard is an open source CLI security scanner (Apache-2.0). It runs on this machine and does not upload code. It looks for leaked API keys and secrets, routes and admin pages with no auth, destructive database migrations, Stripe webhooks that do not verify signatures, and risky deploy settings.

This skill does not block anything by itself. It tells you how to scan, so run the scan yourself before you push.

## Scan before a push

From the project folder:

```
shipguard scan --strict
```

If `shipguard` is not installed, use the pinned package. Always keep the `@agenticcli` scope and the version, because the unscoped npm package named `shipguard` is a different project:

```
npx --yes @agenticcli/shipguard@0.16.4 scan --strict
```

- With `--strict`, exit 0 means the scan finished with no blocking finding, and exit 1 means a blocking finding or an unfinished scan. Exit 2 is a config error and exit 3 is a runtime error.
- For machine-readable output add `--json` and read the `verdict.value` field, also available as `recommendation` (`SAFE_TO_SHIP`, `REVIEW_BEFORE_SHIP`, `DO_NOT_SHIP`). Do not treat exit 0 alone as "safe" when `--strict` is off.
- Never run a `shipguard` program from inside the project folder (for example `./node_modules/.bin/shipguard`). Use the one on PATH or the pinned `npx` command above.

## Fix blocking findings

1. Each finding names the file, the line, the rule and the fix.
2. Fix every blocking finding in the code. Move a leaked key into an environment variable and tell the user to rotate it, because it was committed. Report the warnings (routes, webhooks, migrations, deploy settings) to the user; change code for a warning only when asked.
3. Commit the fix. The scan reads committed code, so an uncommitted fix is not scanned the same way.
4. Run the scan again until it passes, then push.

Do not add an ignore entry to get past a finding. If a finding is a false positive, tell the user and let them decide.

## Optional: git hooks for the project

The user can run `npx @agenticcli/shipguard@0.16.4 setup --agent cursor`. It adds an instruction to AGENTS.md and installs git hooks (pre-push and pre-merge-commit) for this project. A git hook is skipped by `git push --no-verify` and does not cover `gh pr merge`, so it is a safety net and not a guarantee.

## What to tell the user

- The scan ran on their machine and no code was uploaded.
- What was found, which files changed to fix it, and anything they must do themselves, such as rotating a leaked key.
- Repeat the `Verified by rescan` line from the scan. A warning marked `agentFixable` is fixed only when the user asks, by changing the code, never by adding an ignore.
- Do not add a `shipguard-ignore` comment to clear a critical finding. Ask the user.
- Do not run `shipguard scan --machine` or `shipguard agent-inventory` yourself. A person runs them in their own terminal.
- Product usage telemetry is on by default and has no code, paths or file contents. It is turned off with `shipguard telemetry disable`, `SHIPGUARD_TELEMETRY=0` or `DO_NOT_TRACK=1`.
