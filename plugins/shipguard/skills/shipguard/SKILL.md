---
name: shipguard
description: Run a ShipGuard by AgenticCLI security scan on the current project and fix the blocking findings. Use before a push or merge, when asked to check the repo or whether the app is ready to push, and whenever a push or merge is blocked by a "SHIPGUARD BLOCKED" message.
---

# ShipGuard by AgenticCLI

ShipGuard is an open source CLI security scanner (Apache-2.0). It runs on this machine and does not upload code. A real leaked API key stops a push; ShipGuard fixes nothing by itself, you fix it. It also lists warnings for admin pages and routes without a login check, destructive database migrations, Stripe webhooks without a signature check and risky deploy settings. Same code, same ShipGuard version and same rulebook version give the same findings every run.

This plugin also runs the check by itself before `git push`, `git merge` and `gh pr merge`. A blocked command prints `SHIPGUARD BLOCKED` and the findings.

## When a push or merge is blocked

1. Read the message. Each finding names the file, the line, the rule and the fix. A last line `shipguard-gate: code=... agentAction=...` says what to do next.
2. `agentAction=fix_and_rerun`: fix every blocking finding in the code. Move a leaked key into an environment variable and tell the user to rotate it, because it was committed. Report the warnings to the user; change code for a warning only when asked.
3. Commit the fix. The gate scans the commit, not the working tree, so an uncommitted fix does not count.
4. Run the same push or merge command again.
5. `agentAction=ask_human` or `stop`: do not retry or work around it. Tell the user what the message says.

Never use `--no-verify`, edit the hook, disable the plugin, or add an ignore entry to get past a block. If a finding is a false positive, tell the user and let them decide. Leave ignoring a critical finding to a person at a terminal.

## Run a scan yourself

When the user asks to check the repo, or whether the app is ready to push, scan from the project folder:

```
shipguard scan --strict
```

If `shipguard` is not installed, use the pinned package. Always keep the `@agenticcli` scope and the version, because the unscoped npm package named `shipguard` is a different project:

```
npx --yes @agenticcli/shipguard@0.16.4 scan --strict
```

- With `--strict`, exit 0 means the scan finished with no blocking finding, and exit 1 means a blocking finding or an unfinished scan. Exit 2 is a config error and exit 3 is a runtime error.
- For machine-readable output add `--json` and read the `verdict.value` field, also available as `recommendation` (`SAFE_TO_SHIP`, `REVIEW_BEFORE_SHIP`, `DO_NOT_SHIP`). Do not treat exit 0 alone as "safe" when `--strict` is off.
- Fix blocking findings (real keys) first, then re-run the scan. The re-run lists what is still there; it does not prove a fix. Report the warnings, without changing code for them unless asked.
- Never run a `shipguard` program from inside the project folder (for example `./node_modules/.bin/shipguard`). Use the one on PATH or the pinned `npx` command above.

## What to tell the user

- The scan ran on their machine and no code was uploaded.
- What was found, which files changed to fix it, and anything they must do themselves, such as rotating a leaked key.
- If the scan prints an agent setup list or a change line (Pro), show it: it names the MCP servers, skills, settings and instruction files this repo's agents use, and what changed since the last scan. With `scan full` or `scan agents`, show each agent area rating out of 10 and the top findings; there is no overall number.
- Repeat the `Verified by rescan` line from the scan. A warning marked `agentFixable` is fixed only when the user asks, by changing the code, never by adding an ignore.
- Do not add a `shipguard-ignore` comment to clear a critical finding. Ask the user.
- Do not run `shipguard scan --machine` or `shipguard agent-inventory` yourself. A person runs them in their own terminal.
- Product usage telemetry is on by default and has no code, paths or file contents. It is turned off with `shipguard telemetry disable`, `SHIPGUARD_TELEMETRY=0` or `DO_NOT_TRACK=1`.
