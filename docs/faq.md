# FAQ

## What is ShipGuard?
ShipGuard by AgenticCLI is the security scanner your coding agent runs before every push and merge. With the hook set up (or `--strict`), a real leaked key or a committed `.env` file stops the push. A second check rates the agent setup, area by area, out of 10. It lists warnings for routes without a login check, destructive migrations, payment webhooks without a signature check and risky deploy settings. Same findings every run for the same code, ShipGuard version and rulebook version, and a real exit code your agent can read. It also runs in CI. It is not a code reviewer and not a full SAST tool.

## Does my code leave my machine?
No. ShipGuard checks your code on your machine. Rules come down; your code never goes up. No code, file paths or file contents are ever sent. The data it does send is small product usage telemetry, which helps us understand how people use ShipGuard and make the next release better. You can switch it off any time: `shipguard telemetry disable` or `DO_NOT_TRACK=1`. See [privacy](privacy.md).

## Do I need an account?
No. Local scans with the general rules need no account. Pro adds the full rulebook, 1,000 rulebook scans a month and six more agent areas. Each run that downloads the full rulebook uses one rulebook scan; a Free run never does.

## What does it cost?
Local scans are free and unlimited, and `--strict` needs no account. Pro adds the full rulebook and 1,000 rulebook scans a month. What Pro includes and what it costs is on the [pricing page](https://agenticcli.dev/l/gh-readme-pricing), and `shipguard status` shows your own usage as the server reports it. This repository does not list prices or counts, so it cannot go out of date. When a rulebook scan is not available, ShipGuard runs a local scan and says so.

## How do I set it up for my agent, and remove it again?
`npx @agenticcli/shipguard setup` is the one setup command. It finds Claude Code, Codex, Cursor, git and CI. Claude Code gets a hook; Codex and Cursor get an `AGENTS.md` note plus the git hook. Use `--agent claude|codex|cursor|ci` to set up one only. It writes after listing every file and asking you to confirm. Without a terminal (an agent or a CI job) add `--yes`, or it exits 2 with `CONFIRMATION_REQUIRED`. `shipguard setup --dry-run` lists and writes nothing. `shipguard uninstall` removes what setup wrote (only if you have not edited it) and prints what it kept. See [CI and agent setup](ci-setup.md#setup-and-uninstall).

## Does ShipGuard make network requests besides product usage telemetry?
Two more, and neither carries code: a signed-out scan in a terminal may fetch the public rule counts for your stack names once a week, and `shipguard status` reads your account and plan. Hooks, CI, `--quiet` and safe mode never make the weekly request. Every call is listed with its file in [REBUILD.md](../REBUILD.md).

## Why did my CI job pass when ShipGuard found problems?
Without `--strict`, the exit code is `0` whenever the scan completes. Add `--strict`, or read `verdict.value` in the JSON (also available as `recommendation`). See [exit codes](exit-codes.md).

## Should I use `--changed` in CI?
No. Use the full scan in CI. `--changed` compares to the last commit, so a clean CI checkout has nothing to scan. It suits local runs, pre-commit hooks and coding agents.

## Which AI coding tools does it work with?
It is a normal command, so it works with Claude Code, Codex and Cursor, and in any CI. See [CI and agent setup](ci-setup.md).

## What license is it under?
[Apache License 2.0](../LICENSE). It is an open source CLI: you may use it, change it and share it, including commercially. The ShipGuard and AgenticCLI names are not part of the license (see [TRADEMARKS.md](../TRADEMARKS.md)).

## How do I report a security problem or get help?
See [SECURITY.md](../SECURITY.md) for vulnerabilities, or the [contact page](https://agenticcli.dev/l/gh-readme-contact) for help.
