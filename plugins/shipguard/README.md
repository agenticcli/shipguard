# ShipGuard by AgenticCLI: Claude Code plugin

Claude Code plugin that checks the commit before `git push`, `git merge` and `gh pr merge`, stops it when a real key or a committed `.env` file is in the commit, and tells the agent what to fix. It runs [ShipGuard by AgenticCLI](https://github.com/agenticcli/shipguard), an open source CLI under Apache-2.0, on your machine. Your code is not uploaded.

## Install

```
claude plugin marketplace add agenticcli/shipguard
claude plugin install agenticcli-shipguard@agenticcli
```

Inside Claude Code the same two steps are `/plugin marketplace add agenticcli/shipguard` and `/plugin install agenticcli-shipguard@agenticcli`.

Needs Claude Code 2.1.295 or later and a POSIX shell (macOS, Linux, WSL).

Also install the CLI once. This is recommended, because it works offline and also catches a push hidden behind a git alias or written in a disguised way, such as `git pu""sh` or `x=push; git $x`:

```
npm install -g @agenticcli/shipguard
```

Without the CLI on your PATH, the plugin only checks commands that run `git push`, `git merge` or `gh pr merge`, and fetches the pinned `@agenticcli/shipguard@0.16.4` with `npx` for them. Plain commands such as `git status`, `git log`, `git commit -m "fix push bug"` or `grep` are never checked and never blocked. Limit: without the CLI, a push that does not contain the word push in plain text (a git alias, `git pu""sh`, `x=push; git $x`) is not seen. The plugin never runs a ShipGuard program from your project folder.

## What it blocks

Before a push or merge the plugin scans the commit that would go out. It blocks on:

- leaked API keys and secrets (a real key stops the push)

It lists these as warnings and does not block on them: routes and admin pages without a login check, destructive database migrations, Stripe webhooks that do not verify signatures, risky deploy settings.

A block exits with code 2 and a message that names each finding, the file and the fix. The agent fixes the code, commits, and runs the command again. The plugin does not block deploy commands. If the scan cannot run at all (no CLI and no network), a push or merge is blocked with a message that says so; this is not a finding.

## Already ran `shipguard setup --agent claude`?

That command installs its own hook in your project. With the plugin installed too, Claude Code runs both hooks and the scan runs twice. Keep one: either remove the project hook (`shipguard uninstall --agent claude`) or disable this plugin.

## Privacy

- The scan runs on your machine. Code, file paths and file contents are never sent.
- ShipGuard sends small pseudonymous product usage telemetry to agenticcli.dev. It has no code, paths, repo names or identity. Turn it off with `shipguard telemetry disable`, `SHIPGUARD_TELEMETRY=0` or `DO_NOT_TRACK=1`.
- Network hosts: agenticcli.dev, and the npm registry when the plugin fetches the pinned package.
- Details: [privacy policy](https://agenticcli.dev/privacy) and [terms](https://agenticcli.dev/terms).

## Links

- Product and docs: [agenticcli.dev/shipguard](https://agenticcli.dev/shipguard)
- Support: [agenticcli.dev/contact](https://agenticcli.dev/contact)
- Source and issues: [github.com/agenticcli/shipguard](https://github.com/agenticcli/shipguard)
- License: Apache-2.0, see `LICENSE`.

The plugin has its own version (1.0.0), separate from the CLI releases.
