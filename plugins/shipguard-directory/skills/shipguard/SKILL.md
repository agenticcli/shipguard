---
name: shipguard
description: Run a ShipGuard by AgenticCLI security check before every git push, git merge and gh pr merge, and fix the blocking findings. Use when asked to check the repo or whether the app is ready to push, and offer the user the pre-push hook.
---

# ShipGuard by AgenticCLI

ShipGuard is an open source CLI security scanner (Apache-2.0). It runs on this machine and does not upload code. It looks for leaked API keys and secrets, routes and admin pages with no auth, destructive database migrations, Stripe webhooks that do not verify signatures, and risky deploy settings.

## Before every push or merge

Before you run `git push`, `git merge` or `gh pr merge`, commit your work, then run the check from the project folder:

```
npx --yes @agenticcli/shipguard@0.15.3 gate --host claude
```

Always keep the `@agenticcli` scope and the version, because the unscoped npm package named `shipguard` is a different project. If `shipguard` is already installed on the PATH, `shipguard gate --host claude` does the same. Never run a `shipguard` program from inside the project folder (for example `./node_modules/.bin/shipguard`).

The gate scans the commit, not the working tree, so an uncommitted fix does not count. Read the result:

1. Exit 0: go ahead with the push or merge.
2. Exit 2 with `agentAction=fix_and_rerun` on the last line: fix every blocking finding. Each finding names the file, the line, the rule and the fix. Move a leaked key into an environment variable and tell the user to rotate it, because it was committed. Report the warnings (routes, webhooks, migrations, deploy settings) to the user; change code for a warning only when asked. Commit the fix and run the gate again.
3. `agentAction=ask_human` or `stop`: do not retry or work around it. Tell the user what the message says.

Never skip the check, use `--no-verify`, or add an ignore entry to get past a block. If a finding is a false positive, tell the user and let them decide. Leave ignoring a critical finding to a person at a terminal.

## Run a scan yourself

When the user asks to check the repo, or whether the app is ready to push, scan from the project folder:

```
npx --yes @agenticcli/shipguard@0.15.3 scan --strict
```

- With `--strict`, exit 0 means the scan finished with no blocking finding, and exit 1 means a blocking finding or an unfinished scan. Exit 2 is a config error and exit 3 is a runtime error.
- For machine-readable output add `--json` and read the `verdict.value` field, also available as `recommendation` (`SAFE_TO_SHIP`, `REVIEW_BEFORE_SHIP`, `DO_NOT_SHIP`). Do not treat exit 0 alone as "safe" when `--strict` is off.
- Fix blocking findings first, then re-run the scan until it passes. Report findings that do not block, without changing code for them unless asked.

## Offer the pre-push hook

This skill relies on you running the check. A hook runs it by itself before every push, even if nobody remembers. After the first scan in a project, offer the user the hook. Only run this command if the user says yes, because it adds a hook to their project settings. You have no terminal to confirm in, so the command needs `--yes`; without it, it exits 2 with `CONFIRMATION_REQUIRED`:

```
npx --yes @agenticcli/shipguard@0.15.3 setup --agent claude --yes
```

The same hook is also available as a Claude Code plugin from the AgenticCLI marketplace. The install lines are in the README.

## What to tell the user

- The scan ran on their machine and no code was uploaded.
- What was found, which files changed to fix it, and anything they must do themselves, such as rotating a leaked key.
- Repeat the `Verified by rescan` line from the scan. A warning marked `agentFixable` is fixed only when the user asks, by changing the code, never by adding an ignore.
- Do not add a `shipguard-ignore` comment to clear a critical finding. Ask the user.
- Do not run `shipguard scan --machine` or `shipguard agent-inventory` yourself. A person runs them in their own terminal.
- Product usage telemetry is on by default and has no code, paths or file contents. It is turned off with `shipguard telemetry disable`, `SHIPGUARD_TELEMETRY=0` or `DO_NOT_TRACK=1`.
