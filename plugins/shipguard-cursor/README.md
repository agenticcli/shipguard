# ShipGuard by AgenticCLI: Cursor and Grok Build plugin

Skill for Cursor and Grok Build that has your coding agent scan AI-written code with [ShipGuard by AgenticCLI](https://github.com/agenticcli/shipguard) before it pushes, then fix the blocking findings. ShipGuard is an open source CLI under Apache-2.0. It runs on your machine and your code is not uploaded.

This plugin is a skill only. It does not run a hook and it does not block pushes or merges by itself. For Claude Code there is a separate plugin with a hook, in `plugins/shipguard` of this repository.

## Use it

Ask your agent to check the repo, or whether the app is safe to ship. The skill runs a ShipGuard scan and fixes the blocking findings. It looks for:

- leaked API keys and secrets: a real key stops the push
- warnings, listed and not enforced: routes and admin pages without a login check, destructive database migrations, Stripe webhooks that do not verify signatures, risky deploy settings

The skill uses the `shipguard` command if it is installed, and otherwise the pinned package `npx --yes @agenticcli/shipguard@0.13.3`. To install the CLI once: `npm install -g @agenticcli/shipguard`.

## Optional: git hooks for your project

Run this in your project:

```
npx @agenticcli/shipguard@0.13.3 setup --agent cursor
```

It adds an instruction to AGENTS.md and installs git hooks (pre-push and pre-merge-commit). A git hook is skipped by `--no-verify` and does not cover `gh pr merge`, so treat it as a safety net.

## Privacy

- The scan runs on your machine. Code, file paths and file contents are never sent.
- ShipGuard sends small pseudonymous product usage telemetry to agenticcli.dev, with no code, paths or identity. Turn it off with `shipguard telemetry disable`, `SHIPGUARD_TELEMETRY=0` or `DO_NOT_TRACK=1`.
- Details: [privacy policy](https://agenticcli.dev/privacy) and [terms](https://agenticcli.dev/terms).

## Links

- Product and docs: [agenticcli.dev/shipguard](https://agenticcli.dev/shipguard)
- Support: [agenticcli.dev/contact](https://agenticcli.dev/contact)
- Source and issues: [github.com/agenticcli/shipguard](https://github.com/agenticcli/shipguard)
- License: Apache-2.0, see `LICENSE`.
